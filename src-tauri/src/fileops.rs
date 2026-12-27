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

impl OpsState {
    pub fn register(&self, job: u32, stop: Arc<AtomicBool>) {
        self.jobs.lock().unwrap().insert(job, stop);
    }
    pub fn unregister(&self, job: u32) {
        self.jobs.lock().unwrap().remove(&job);
    }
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
pub(crate) fn free_name(dir: &Path, name: &str) -> PathBuf {
    dir.join(numbered(name, |n| dir.join(n).exists()))
}

/// `name`, ou "nome (2).ext"… até um que não esteja `taken`.
pub(crate) fn numbered(name: &str, taken: impl Fn(&str) -> bool) -> String {
    if !taken(name) {
        return name.into();
    }
    let p = Path::new(name);
    let (stem, ext) = match (p.file_stem(), p.extension()) {
        (Some(s), Some(e)) if !s.is_empty() => (s.to_string_lossy().into_owned(), format!(".{}", e.to_string_lossy())),
        _ => (name.to_string(), String::new()),
    };
    (2..)
        .map(|i| format!("{stem} ({i}){ext}"))
        .find(|c| !taken(c))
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
    crate::recycle::blocking(move || {
        let mut s = OpSummary { done: vec![], errors: vec![], cancelled: false };
        for p in paths {
            match trash::delete(&p) {
                Ok(()) => s.done.push(Moved { from: p.clone(), to: String::new() }),
                Err(e) => s.errors.push(OpError { path: p, message: format!("Não foi para a Lixeira: {e}") }),
            }
        }
        Ok(s)
    })
    .await
}

/// Tira da Lixeira o que estava nesses caminhos (o mais recente de cada um).
#[tauri::command]
pub async fn restore_items(paths: Vec<String>) -> Result<(), String> {
    crate::recycle::blocking(move || {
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

/// Cria "Nova pasta" (ou "Nova pasta (2)"…) em `dir` e devolve o caminho.
#[tauri::command]
pub fn create_folder(dir: String) -> Result<String, String> {
    let dir = PathBuf::from(&dir);
    if !dir.is_dir() {
        return Err("A pasta não existe mais.".into());
    }
    let to = free_name(&dir, "Nova pasta");
    std::fs::create_dir(&to).map_err(|e| io_msg(&e))?;
    Ok(to.to_string_lossy().into_owned())
}

/// Registra um trabalho cancelável (mesmo `cancel_transfer`) e o tira da lista ao terminar.
pub(crate) async fn job<T: Send + 'static>(ops: &OpsState, job: u32, f: impl FnOnce(Arc<AtomicBool>) -> Result<T, String> + Send + 'static) -> Result<T, String> {
    let stop = Arc::new(AtomicBool::new(false));
    ops.jobs.lock().unwrap().insert(job, stop.clone());
    let r = tauri::async_runtime::spawn_blocking(move || f(stop)).await.map_err(|e| e.to_string());
    ops.jobs.lock().unwrap().remove(&job);
    r?
}

const CANCELLED: &str = "Cancelado.";
/// O front reconhece estes dois textos e pergunta a senha.
const NEED_PASSWORD: &str = "Senha necessária.";
const BAD_PASSWORD: &str = "Senha incorreta.";

/// Extrai ZIP, 7z, tar e tar.gz para uma pasta nova ao lado ("fotos.zip" → "fotos", ou "fotos (2)").
/// Entradas que tentam sair da pasta ("..\", caminho absoluto) são ignoradas. Falhou ou cancelou: a pasta sai.
#[tauri::command]
pub async fn extract(app: AppHandle, ops: State<'_, OpsState>, job: u32, path: String, password: Option<String>) -> Result<String, String> {
    self::job(&ops, job, move |stop| {
        let src = PathBuf::from(&path);
        let dir = src.parent().ok_or("Arquivo sem pasta.")?;
        let lower = path.to_lowercase();
        let ext = ["tar.gz", "tgz", "tar", "zip", "7z"]
            .into_iter()
            .find(|e| lower.ends_with(&format!(".{e}")))
            .ok_or("Ainda não sei extrair este formato (ZIP, 7z, tar e tar.gz).")?;
        let name = src.file_name().ok_or("Arquivo sem nome.")?.to_string_lossy().into_owned();
        let stem = &name[..name.len() - ext.len() - 1];
        let stem = if stem.is_empty() { "Extraído" } else { stem };
        let out = free_name(dir, stem);
        std::fs::create_dir(&out).map_err(|e| io_msg(&e))?;
        let tick = |done: usize, total: usize, current: &str| {
            let _ = app.emit("ops-progress", Progress { job, done, total, current: current.to_string() });
        };
        let r = unpack(&src, &lower, &out, password.as_deref(), &stop, tick);
        if r.is_err() {
            let _ = std::fs::remove_dir_all(&out);
        }
        r.map(|()| out.to_string_lossy().into_owned())
    })
    .await
}

fn unpack(src: &Path, lower: &str, out: &Path, password: Option<&str>, stop: &AtomicBool, tick: impl Fn(usize, usize, &str)) -> Result<(), String> {
    use std::io::Read;
    let open = || std::fs::File::open(src).map(std::io::BufReader::new).map_err(|e| io_msg(&e));
    let broken = |e: &dyn std::fmt::Display| format!("Não deu para extrair: arquivo corrompido ({e}).");
    let cancelled = || stop.load(Ordering::Relaxed);
    if lower.ends_with(".zip") {
        let mut zip = zip::ZipArchive::new(open()?).map_err(|e| broken(&e))?;
        let total = zip.len();
        for i in 0..total {
            if cancelled() {
                return Err(CANCELLED.into());
            }
            let locked = zip.by_index_raw(i).map_err(|e| broken(&e))?.encrypted();
            // senha errada nem sempre é recusada ao abrir: às vezes só aparece como conteúdo inválido
            let fail = |e: &dyn std::fmt::Display| if locked { BAD_PASSWORD.to_string() } else { broken(e) };
            let mut f = match (locked, password) {
                (true, None) => return Err(NEED_PASSWORD.into()),
                (true, Some(p)) => zip.by_index_decrypt(i, p.as_bytes()),
                (false, _) => zip.by_index(i),
            }
            .map_err(|e| fail(&e))?;
            let Some(rel) = f.enclosed_name() else { continue };
            tick(i, total, &rel.to_string_lossy());
            let to = out.join(rel);
            if f.is_dir() {
                std::fs::create_dir_all(&to).map_err(|e| io_msg(&e))?;
            } else {
                if let Some(p) = to.parent() {
                    std::fs::create_dir_all(p).map_err(|e| io_msg(&e))?;
                }
                let mut w = std::fs::File::create(&to).map_err(|e| io_msg(&e))?;
                std::io::copy(&mut f, &mut w).map_err(|e| if e.raw_os_error().is_some() { io_msg(&e) } else { fail(&e) })?;
            }
        }
        return Ok(());
    }
    if lower.ends_with(".7z") {
        let key = password.map_or_else(sevenz_rust2::Password::empty, Into::into);
        let fail = |e: sevenz_rust2::Error| match (e, password) {
            (sevenz_rust2::Error::PasswordRequired | sevenz_rust2::Error::MaybeBadPassword(_), None) => NEED_PASSWORD.into(),
            (sevenz_rust2::Error::PasswordRequired | sevenz_rust2::Error::MaybeBadPassword(_) | sevenz_rust2::Error::ChecksumVerificationFailed, Some(_)) => BAD_PASSWORD.into(),
            (e, _) => broken(&e),
        };
        let total = sevenz_rust2::Archive::open_with_password(src, &key).map(|a| a.files.len()).map_err(fail)?;
        let mut done = 0;
        let r = sevenz_rust2::decompress_with_extract_fn_and_password(open()?, out, key, |entry, reader, dest| {
            if cancelled() {
                return Ok(false); // false para a leitura
            }
            tick(done, total, &entry.name);
            done += 1;
            // a biblioteca recusa "..", mas não caminho absoluto: confere que fica dentro de `out`
            if !is_inside(dest, out) {
                return Ok(true);
            }
            sevenz_rust2::default_entry_extract_fn(entry, reader, dest)
        });
        return if cancelled() { Err(CANCELLED.into()) } else { r.map_err(fail) };
    }
    let reader: Box<dyn Read> = if lower.ends_with(".tar") { Box::new(open()?) } else { Box::new(flate2::read::GzDecoder::new(open()?)) };
    let mut tar = tar::Archive::new(reader);
    for (i, entry) in tar.entries().map_err(|e| broken(&e))?.enumerate() {
        if cancelled() {
            return Err(CANCELLED.into());
        }
        let mut entry = entry.map_err(|e| broken(&e))?;
        // tar não diz o total sem ler tudo: a barra mostra só a contagem
        tick(i, i + 1, &String::from_utf8_lossy(&entry.path_bytes()));
        // unpack_in recusa o que sairia da pasta
        entry.unpack_in(out).map_err(|e| broken(&e))?;
    }
    Ok(())
}

/// Compacta os itens num ZIP ao lado do primeiro: "item.zip" para um só, "pasta.zip" para vários.
#[tauri::command]
pub async fn compress(app: AppHandle, ops: State<'_, OpsState>, job: u32, paths: Vec<String>) -> Result<String, String> {
    self::job(&ops, job, move |stop| {
        let first = PathBuf::from(paths.first().ok_or("Nada para compactar.")?);
        let dir = first.parent().ok_or("Não dá para compactar a raiz de um disco.")?.to_path_buf();
        let base = if paths.len() == 1 { first.file_name() } else { dir.file_name() };
        let base = base.map_or("Arquivos".into(), |n| n.to_string_lossy().into_owned());
        // lista primeiro: dá o total da barra e evita compactar o próprio zip
        let mut files: Vec<(PathBuf, String)> = Vec::new();
        for p in &paths {
            let p = PathBuf::from(p);
            let name = p.file_name().ok_or("Não dá para compactar a raiz de um disco.")?.to_string_lossy().into_owned();
            walk(&p, &name, &mut files, &stop)?;
        }
        let out = free_name(&dir, &format!("{base}.zip"));
        let r = write_zip(&out, &files, &stop, |done, current| {
            let _ = app.emit("ops-progress", Progress { job, done, total: files.len(), current: current.to_string() });
        });
        if r.is_err() {
            let _ = std::fs::remove_file(&out);
        }
        r.map(|()| out.to_string_lossy().into_owned())
    })
    .await
}

/// (caminho no disco, nome dentro do zip com "/"); pasta vazia entra como "nome/".
fn walk(p: &Path, rel: &str, out: &mut Vec<(PathBuf, String)>, stop: &AtomicBool) -> Result<(), String> {
    if stop.load(Ordering::Relaxed) {
        return Err(CANCELLED.into());
    }
    let meta = std::fs::symlink_metadata(p).map_err(|e| format!("{}: {}", p.display(), io_msg(&e)))?;
    if meta.is_dir() {
        let mut any = false;
        for e in std::fs::read_dir(p).map_err(|e| format!("{}: {}", p.display(), io_msg(&e)))? {
            let e = e.map_err(|e| io_msg(&e))?;
            any = true;
            walk(&e.path(), &format!("{rel}/{}", e.file_name().to_string_lossy()), out, stop)?;
        }
        if !any {
            out.push((p.to_path_buf(), format!("{rel}/")));
        }
    } else if meta.is_file() {
        out.push((p.to_path_buf(), rel.to_string()));
    }
    Ok(())
}

fn write_zip(out: &Path, files: &[(PathBuf, String)], stop: &AtomicBool, tick: impl Fn(usize, &str)) -> Result<(), String> {
    let f = std::fs::File::options().write(true).create_new(true).open(out).map_err(|e| io_msg(&e))?;
    let mut zip = zip::ZipWriter::new(std::io::BufWriter::new(f));
    let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated).large_file(true);
    let fail = |e: &dyn std::fmt::Display| format!("Falha ao compactar: {e}");
    for (i, (path, name)) in files.iter().enumerate() {
        if stop.load(Ordering::Relaxed) {
            return Err(CANCELLED.into());
        }
        tick(i, name);
        if let Some(dir) = name.strip_suffix('/') {
            zip.add_directory(dir, opts).map_err(|e| fail(&e))?;
            continue;
        }
        zip.start_file(name.as_str(), opts).map_err(|e| fail(&e))?;
        let mut src = std::fs::File::open(path).map_err(|e| format!("{}: {}", path.display(), io_msg(&e)))?;
        std::io::copy(&mut src, &mut zip).map_err(|e| fail(&e))?;
    }
    zip.finish().map_err(|e| fail(&e))?;
    Ok(())
}

#[derive(Serialize, Default)]
pub struct DirSize {
    bytes: u64,
    files: u64,
    dirs: u64,
    /// subpastas sem permissão (o total fica menor que o real)
    denied: u64,
}

/// Soma o tamanho da pasta e de tudo dentro dela. Não segue junções nem links.
#[tauri::command]
pub async fn dir_size(ops: State<'_, OpsState>, job: u32, path: String) -> Result<DirSize, String> {
    self::job(&ops, job, move |stop| {
        let mut s = DirSize::default();
        let mut stack = vec![PathBuf::from(path)];
        while let Some(d) = stack.pop() {
            if stop.load(Ordering::Relaxed) {
                return Err(CANCELLED.into());
            }
            let Ok(rd) = std::fs::read_dir(&d) else {
                s.denied += 1;
                continue;
            };
            for e in rd.flatten() {
                let Ok(m) = std::fs::symlink_metadata(e.path()) else { continue };
                if m.is_dir() {
                    s.dirs += 1;
                    stack.push(e.path());
                } else if m.is_file() {
                    s.files += 1;
                    s.bytes += m.len();
                }
            }
        }
        Ok(s)
    })
    .await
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
    fn compacta_e_extrai() {
        let base = std::env::temp_dir().join(format!("jupter-zip-{}", std::process::id()));
        let src = base.join("fotos");
        std::fs::create_dir_all(src.join("vazia")).unwrap();
        std::fs::write(src.join("a.txt"), "oi").unwrap();
        let stop = AtomicBool::new(false);
        let mut files = vec![];
        walk(&src, "fotos", &mut files, &stop).unwrap();
        assert_eq!(files.len(), 2);
        let zip = base.join("fotos.zip");
        write_zip(&zip, &files, &stop, |_, _| {}).unwrap();
        let out = base.join("saida");
        std::fs::create_dir(&out).unwrap();
        unpack(&zip, "fotos.zip", &out, None, &stop, |_, _, _| {}).unwrap();
        assert_eq!(std::fs::read_to_string(out.join("fotos").join("a.txt")).unwrap(), "oi");
        assert!(out.join("fotos").join("vazia").is_dir());
        // zip com "..": a entrada é ignorada, nada sai da pasta
        let evil = base.join("evil.zip");
        let mut w = zip::ZipWriter::new(std::fs::File::create(&evil).unwrap());
        w.start_file("../fora.txt", zip::write::SimpleFileOptions::default()).unwrap();
        std::io::Write::write_all(&mut w, b"x").unwrap();
        w.finish().unwrap();
        unpack(&evil, "evil.zip", &out, None, &stop, |_, _, _| {}).unwrap();
        assert!(!base.join("fora.txt").exists());
        std::fs::remove_dir_all(&base).unwrap();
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

    #[test]
    fn extrai_com_senha() {
        use std::io::Write;
        let base = std::env::temp_dir().join(format!("jupter-senha-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(base.join("src")).unwrap();
        let text = "conteúdo secreto ".repeat(50);
        std::fs::write(base.join("src").join("a.txt"), &text).unwrap();
        let zip = base.join("x.zip");
        let mut w = zip::ZipWriter::new(std::fs::File::create(&zip).unwrap());
        w.start_file("a.txt", zip::write::SimpleFileOptions::default().with_aes_encryption(zip::AesMode::Aes256, "certa")).unwrap();
        w.write_all(text.as_bytes()).unwrap();
        w.finish().unwrap();
        let seven = base.join("x.7z");
        sevenz_rust2::compress_to_path_encrypted(base.join("src"), &seven, "certa".into()).unwrap();
        for (file, name) in [(&zip, "x.zip"), (&seven, "x.7z")] {
            let go = |pw: Option<&str>| {
                let out = free_name(&base, "out");
                std::fs::create_dir(&out).unwrap();
                unpack(file, name, &out, pw, &AtomicBool::new(false), |_, _, _| {}).map(|()| std::fs::read_to_string(out.join("a.txt")).unwrap())
            };
            assert_eq!(go(None).unwrap_err(), NEED_PASSWORD, "{name}");
            assert_eq!(go(Some("errada")).unwrap_err(), BAD_PASSWORD, "{name}");
            assert_eq!(go(Some("certa")).unwrap(), text, "{name}");
        }
        std::fs::remove_dir_all(&base).unwrap();
    }
}
