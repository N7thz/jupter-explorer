//! Operações que alteram arquivos: renomear, mandar para a Lixeira, copiar e mover.
//! Nada é apagado de vez: apagar vai para a Lixeira, e cada operação devolve o que é preciso para desfazê-la.

use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, State};

#[derive(Default)]
pub struct OpsState {
    jobs: Mutex<HashMap<u32, Arc<AtomicBool>>>,
}

#[derive(Serialize, Clone)]
pub struct Moved {
    pub from: String,
    pub to: String,
}

#[derive(Serialize, Clone)]
pub struct OpError {
    pub path: String,
    pub message: String,
}

#[derive(Serialize)]
pub struct OpSummary {
    pub done: Vec<Moved>,
    pub errors: Vec<OpError>,
    pub cancelled: bool,
}

#[derive(Serialize, Clone)]
struct Progress {
    job: u32,
    done: usize,
    total: usize,
    current: String,
}

/// Nome de arquivo válido no Windows (sem pasta, sem caracteres proibidos, sem nome reservado).
pub fn check_name(name: &str) -> Result<(), String> {
    let n = name.trim_end_matches([' ', '.']);
    if n.is_empty() {
        return Err("O nome não pode ficar vazio.".into());
    }
    if n.len() != name.len() {
        return Err("O nome não pode terminar com espaço ou ponto.".into());
    }
    if let Some(c) = name.chars().find(|c| r#"\/:*?"<>|"#.contains(*c) || (*c as u32) < 32) {
        return Err(format!("O nome não pode ter o caractere {c}"));
    }
    let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str())
        || ((stem.starts_with("COM") || stem.starts_with("LPT")) && stem.len() == 4 && stem.as_bytes()[3].is_ascii_digit());
    if reserved {
        return Err(format!("O Windows reserva o nome {stem}."));
    }
    Ok(())
}

/// `dir\nome`, ou `dir\nome (2).ext`, `(3)`… se já existir.
fn free_name(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let p = Path::new(name);
    let (stem, ext) = match (p.file_stem(), p.extension()) {
        (Some(s), Some(e)) if !s.is_empty() => (s.to_string_lossy().into_owned(), format!(".{}", e.to_string_lossy())),
        _ => (name.to_string(), String::new()),
    };
    (2..)
        .map(|i| dir.join(format!("{stem} ({i}){ext}")))
        .find(|c| !c.exists())
        .unwrap()
}

fn same_path(a: &Path, b: &Path) -> bool {
    a.to_string_lossy().eq_ignore_ascii_case(&b.to_string_lossy())
}

/// `dentro` é `pasta` ou está dentro dela.
fn is_inside(dentro: &Path, pasta: &Path) -> bool {
    let (d, p) = (dentro.to_string_lossy().to_lowercase(), pasta.to_string_lossy().to_lowercase());
    let p = p.trim_end_matches('\\');
    d == p || d.starts_with(&format!("{p}\\"))
}

fn io_msg(e: &std::io::Error) -> String {
    match e.kind() {
        std::io::ErrorKind::PermissionDenied => "Sem permissão (ou o arquivo está aberto em outro programa).".into(),
        std::io::ErrorKind::NotFound => "O item não existe mais.".into(),
        _ => e.to_string(),
    }
}

/// Renomeia e devolve o caminho novo. Recusa se já existe outro item com esse nome.
#[tauri::command]
pub fn rename_item(path: String, name: String) -> Result<String, String> {
    check_name(&name)?;
    let from = PathBuf::from(&path);
    let dir = from.parent().ok_or("Não dá para renomear a raiz de um disco.")?;
    let to = dir.join(&name);
    // mudar só maiúsculas/minúsculas é o mesmo item no Windows: pode
    if to.exists() && !same_path(&from, &to) {
        return Err(format!("Já existe “{name}” nesta pasta."));
    }
    std::fs::rename(&from, &to).map_err(|e| io_msg(&e))?;
    Ok(to.to_string_lossy().into_owned())
}

/// Manda para a Lixeira do Windows. Devolve os caminhos que foram (para Desfazer).
#[tauri::command]
pub async fn trash_items(paths: Vec<String>) -> Result<OpSummary, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut s = OpSummary { done: vec![], errors: vec![], cancelled: false };
        for p in paths {
            match trash::delete(&p) {
                Ok(()) => s.done.push(Moved { from: p.clone(), to: String::new() }),
                Err(e) => s.errors.push(OpError { path: p, message: format!("Não foi para a Lixeira: {e}") }),
            }
        }
        s
    })
    .await
    .map_err(|e| e.to_string())
}

/// Tira da Lixeira o que estava nesses caminhos (o mais recente de cada um).
#[tauri::command]
pub async fn restore_items(paths: Vec<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let all = trash::os_limited::list().map_err(|e| e.to_string())?;
        let mut pick = Vec::new();
        for p in &paths {
            let found = all
                .iter()
                .filter(|it| same_path(&it.original_path(), Path::new(p)))
                .max_by_key(|it| it.time_deleted);
            match found {
                Some(_) if Path::new(p).exists() => return Err(format!("Já existe outro item em {p}; restaure pela Lixeira.")),
                Some(it) => pick.push(it.clone()),
                None => return Err(format!("Não achei {p} na Lixeira.")),
            }
        }
        trash::os_limited::restore_all(pick).map_err(|e| format!("Não deu para restaurar: {e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn copy_tree(from: &Path, to: &Path, stop: &AtomicBool) -> std::io::Result<()> {
    if stop.load(Ordering::Relaxed) {
        return Err(std::io::Error::other("cancelado"));
    }
    if from.is_dir() {
        std::fs::create_dir(to)?;
        for e in std::fs::read_dir(from)? {
            let e = e?;
            copy_tree(&e.path(), &to.join(e.file_name()), stop)?;
        }
        Ok(())
    } else {
        std::fs::copy(from, to).map(|_| ())
    }
}

/// Copia ou move os itens para `dest`. Nome repetido vira "nome (2)". Mover no mesmo disco é renomear;
/// entre discos, copia e só então apaga a origem (de vez: a cópia já está no destino).
#[tauri::command]
pub async fn transfer(app: AppHandle, ops: State<'_, OpsState>, job: u32, paths: Vec<String>, dest: String, mode: String) -> Result<OpSummary, String> {
    let moving = match mode.as_str() {
        "move" => true,
        "copy" => false,
        _ => return Err("Modo inválido.".into()),
    };
    let dest = PathBuf::from(&dest);
    if !dest.is_dir() {
        return Err("A pasta de destino não existe mais.".into());
    }
    let stop = Arc::new(AtomicBool::new(false));
    ops.jobs.lock().unwrap().insert(job, stop.clone());
    let total = paths.len();
    let summary = tauri::async_runtime::spawn_blocking(move || {
        let mut s = OpSummary { done: vec![], errors: vec![], cancelled: false };
        for (i, p) in paths.into_iter().enumerate() {
            if stop.load(Ordering::Relaxed) {
                s.cancelled = true;
                break;
            }
            let _ = app.emit("ops-progress", Progress { job, done: i, total, current: p.clone() });
            let from = PathBuf::from(&p);
            let err = |m: String| OpError { path: p.clone(), message: m };
            let Some(name) = from.file_name() else {
                s.errors.push(err("Não dá para copiar a raiz de um disco.".into()));
                continue;
            };
            if !from.exists() {
                s.errors.push(err("O item não existe mais.".into()));
                continue;
            }
            if from.is_dir() && is_inside(&dest, &from) {
                s.errors.push(err("Não dá para pôr uma pasta dentro dela mesma.".into()));
                continue;
            }
            if moving && from.parent().is_some_and(|d| same_path(d, &dest)) {
                continue; // já está aqui
            }
            let to = free_name(&dest, &name.to_string_lossy());
            let renamed = moving && std::fs::rename(&from, &to).is_ok();
            if !renamed {
                if let Err(e) = copy_tree(&from, &to, &stop) {
                    // cópia pela metade não fica para trás (a origem está intacta)
                    let _ = if to.is_dir() { std::fs::remove_dir_all(&to) } else { std::fs::remove_file(&to) };
                    if stop.load(Ordering::Relaxed) {
                        s.cancelled = true;
                        break;
                    }
                    s.errors.push(err(io_msg(&e)));
                    continue;
                }
                // mover entre discos: a cópia já está completa no destino, agora sai a origem
                if moving {
                    let r = if from.is_dir() { std::fs::remove_dir_all(&from) } else { std::fs::remove_file(&from) };
                    if let Err(e) = r {
                        s.errors.push(err(format!("Copiado, mas a origem não pôde ser apagada: {}", io_msg(&e))));
                    }
                }
            }
            s.done.push(Moved { from: p, to: to.to_string_lossy().into_owned() });
        }
        s
    })
    .await
    .map_err(|e| e.to_string());
    ops.jobs.lock().unwrap().remove(&job);
    summary
}

#[tauri::command]
pub fn cancel_transfer(ops: State<'_, OpsState>, job: u32) {
    if let Some(s) = ops.jobs.lock().unwrap().get(&job) {
        s.store(true, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nomes() {
        assert!(check_name("foto.jpg").is_ok());
        assert!(check_name("a/b").is_err());
        assert!(check_name("x?").is_err());
        assert!(check_name("CON").is_err());
        assert!(check_name("com1.txt").is_err());
        assert!(check_name("console.txt").is_ok());
        assert!(check_name("fim.").is_err());
        assert!(check_name("").is_err());
    }

    /// mexe na Lixeira de verdade: `cargo test -p jupter-explorer lixeira -- --ignored`
    #[test]
    #[ignore]
    fn lixeira_e_volta() {
        let f = std::env::temp_dir().join(format!("jupter-lixeira-{}.txt", std::process::id()));
        std::fs::write(&f, "oi").unwrap();
        let p = f.to_string_lossy().into_owned();
        let rt = tauri::async_runtime::block_on(async {
            let s = trash_items(vec![p.clone()]).await.unwrap();
            assert_eq!(s.done.len(), 1);
            assert!(!f.exists());
            restore_items(vec![p.clone()]).await
        });
        rt.unwrap();
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "oi");
        std::fs::remove_file(&f).unwrap();
    }

    #[test]
    fn dentro() {
        assert!(is_inside(Path::new(r"C:\a\b"), Path::new(r"C:\a")));
        assert!(is_inside(Path::new(r"C:\A"), Path::new(r"c:\a")));
        assert!(!is_inside(Path::new(r"C:\ab"), Path::new(r"C:\a")));
    }

    #[test]
    fn copia_move_renomeia() {
        let base = std::env::temp_dir().join(format!("jupter-ops-{}", std::process::id()));
        let (a, b) = (base.join("a"), base.join("b"));
        std::fs::create_dir_all(a.join("sub")).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        std::fs::write(a.join("f.txt"), "oi").unwrap();
        std::fs::write(a.join("sub").join("g.txt"), "x").unwrap();
        std::fs::write(b.join("f.txt"), "já").unwrap();
        let stop = AtomicBool::new(false);
        // cópia com nome livre e pasta recursiva
        let to = free_name(&b, "f.txt");
        assert_eq!(to.file_name().unwrap(), "f (2).txt");
        copy_tree(&a.join("f.txt"), &to, &stop).unwrap();
        copy_tree(&a.join("sub"), &b.join("sub"), &stop).unwrap();
        assert_eq!(std::fs::read_to_string(b.join("sub").join("g.txt")).unwrap(), "x");
        // renomear recusa nome ocupado, aceita só mudar maiúsculas
        let f = a.join("f.txt").to_string_lossy().into_owned();
        std::fs::write(a.join("h.txt"), "").unwrap();
        assert!(rename_item(f.clone(), "h.txt".into()).is_err());
        let novo = rename_item(f, "F.txt".into()).unwrap();
        assert!(novo.ends_with("F.txt"));
        std::fs::remove_dir_all(&base).unwrap();
    }
}
