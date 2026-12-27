//! Analisar espaço (mapa de retângulos) e encontrar duplicados. O índice de busca só guarda nomes,
//! então os tamanhos vêm de uma varredura em segundo plano (cancela com `cancel_transfer`).
//! Nada aqui apaga: o que sair vai para a Lixeira pelo front, com Ctrl+Z.

use crate::fileops::{OpsState, job};
use serde::Serialize;
use sha2::Digest;
use std::collections::HashMap;
use std::io::Read;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State};

const CANCELLED: &str = "Cancelado.";
/// filhos guardados por pasta (o resto vira "outros"), para o resultado caber num disco inteiro
const KEEP: usize = 80;
/// quantos arquivos na lista dos maiores
const BIGGEST: usize = 100;
/// quanto do começo do arquivo entra no hash parcial
const PARTIAL: usize = 64 << 10;

fn ms(m: &std::fs::Metadata) -> i64 {
    m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as i64)
}

/// Percorre `root` sem seguir junções nem links; `file` recebe cada arquivo. Pasta sem permissão é pulada.
/// Devolve a árvore de tamanhos (podada a `KEEP` filhos por pasta).
fn walk(dir: &Path, name: String, stop: &AtomicBool, file: &mut dyn FnMut(&Path, &std::fs::Metadata)) -> Result<Node, String> {
    if stop.load(Ordering::Relaxed) {
        return Err(CANCELLED.into());
    }
    let mut n = Node { name, size: 0, dir: true, files: 0, kids: vec![], rest: 0, rest_n: 0 };
    let Ok(rd) = std::fs::read_dir(dir) else { return Ok(n) };
    for e in rd.flatten() {
        let Ok(m) = std::fs::symlink_metadata(e.path()) else { continue };
        let name = e.file_name().to_string_lossy().into_owned();
        let k = if m.is_dir() {
            walk(&e.path(), name, stop, file)?
        } else if m.is_file() {
            file(&e.path(), &m);
            Node { name, size: m.len(), dir: false, files: 1, kids: vec![], rest: 0, rest_n: 0 }
        } else {
            continue;
        };
        n.size += k.size;
        n.files += k.files;
        n.kids.push(k);
    }
    n.kids.sort_by(|a, b| b.size.cmp(&a.size));
    for k in n.kids.drain(KEEP.min(n.kids.len())..) {
        n.rest += k.size;
        n.rest_n += k.files.max(1);
    }
    Ok(n)
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Node {
    name: String,
    size: u64,
    dir: bool,
    /// arquivos dentro (1 para arquivo)
    files: u64,
    kids: Vec<Node>,
    /// bytes e arquivos dos filhos menores que ficaram de fora
    rest: u64,
    rest_n: u64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Big {
    path: String,
    size: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Space {
    root: Node,
    biggest: Vec<Big>,
}

/// Avisa o front no máximo a cada 150 ms.
struct Ticker<'a> {
    app: Option<&'a AppHandle>,
    event: &'static str,
    job: u32,
    last: Instant,
}

impl Ticker<'_> {
    fn tick(&mut self, v: serde_json::Value) {
        if self.last.elapsed() < Duration::from_millis(150) {
            return;
        }
        self.last = Instant::now();
        if let Some(app) = self.app {
            let mut v = v;
            v["job"] = self.job.into();
            let _ = app.emit(self.event, v);
        }
    }
}

fn scan(root: &Path, stop: &AtomicBool, mut t: Ticker) -> Result<Space, String> {
    if !root.is_dir() {
        return Err("A pasta não existe mais.".into());
    }
    let (mut files, mut bytes) = (0u64, 0u64);
    let mut big: Vec<Big> = vec![];
    let name = root.to_string_lossy().into_owned();
    let tree = walk(root, name, stop, &mut |p, m| {
        files += 1;
        bytes += m.len();
        if big.len() < BIGGEST || m.len() > big[big.len() - 1].size {
            let at = big.partition_point(|b| b.size >= m.len());
            big.insert(at, Big { path: p.to_string_lossy().into_owned(), size: m.len() });
            big.truncate(BIGGEST);
        }
        t.tick(serde_json::json!({ "files": files, "bytes": bytes, "current": p.parent().map(|d| d.to_string_lossy()).unwrap_or_default() }));
    })?;
    Ok(Space { root: tree, biggest: big })
}

/// Tamanhos de tudo dentro da pasta (árvore podada) e os maiores arquivos.
/// Progresso em "space-progress" ({job, files, bytes, current}).
#[tauri::command]
pub async fn space_scan(app: AppHandle, ops: State<'_, OpsState>, job: u32, path: String) -> Result<Space, String> {
    self::job(&ops, job, move |stop| scan(Path::new(&path), &stop, Ticker { app: Some(&app), event: "space-progress", job, last: Instant::now() })).await
}

// ---------- duplicados ----------

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Copy {
    path: String,
    modified: i64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    size: u64,
    files: Vec<Copy>,
}

fn partial_hash(p: &Path) -> Option<[u8; 32]> {
    let mut f = std::fs::File::open(p).ok()?;
    let mut buf = vec![0; PARTIAL];
    let mut n = 0;
    while n < PARTIAL {
        match f.read(&mut buf[n..]) {
            Ok(0) => break,
            Ok(k) => n += k,
            Err(_) => return None,
        }
    }
    Some(sha2::Sha256::digest(&buf[..n]).into())
}

/// Separa `items` pelo valor de `key` (falha de leitura sai), guardando só grupos com 2 ou mais.
fn split<K: std::hash::Hash + Eq>(groups: Vec<Vec<Copy>>, stop: &AtomicBool, mut key: impl FnMut(&Copy) -> Result<Option<K>, String>) -> Result<Vec<Vec<Copy>>, String> {
    let mut out = vec![];
    for g in groups {
        let mut by: HashMap<K, Vec<Copy>> = HashMap::new();
        for c in g {
            if stop.load(Ordering::Relaxed) {
                return Err(CANCELLED.into());
            }
            if let Some(k) = key(&c)? {
                by.entry(k).or_default().push(c);
            }
        }
        out.extend(by.into_values().filter(|v| v.len() > 1));
    }
    Ok(out)
}

/// Tamanho → hash do começo → hash completo (o mesmo SHA-256 do "Calcular hash").
fn duplicates(root: &Path, stop: &AtomicBool, mut t: Ticker) -> Result<Vec<Group>, String> {
    if !root.is_dir() {
        return Err("A pasta não existe mais.".into());
    }
    let mut by_size: HashMap<u64, Vec<Copy>> = HashMap::new();
    let mut seen = 0u64;
    walk(root, String::new(), stop, &mut |p, m| {
        seen += 1;
        // vazios são todos "iguais" e não ocupam espaço
        if m.len() > 0 {
            by_size.entry(m.len()).or_default().push(Copy { path: p.to_string_lossy().into_owned(), modified: ms(m) });
        }
        t.tick(serde_json::json!({ "phase": "scan", "done": seen, "total": 0 }));
    })?;
    let groups: Vec<Vec<Copy>> = by_size.into_values().filter(|v| v.len() > 1).collect();
    let total: usize = groups.iter().map(Vec::len).sum();
    let mut done = 0;
    let groups = split(groups, stop, |c| {
        done += 1;
        t.tick(serde_json::json!({ "phase": "partial", "done": done, "total": total }));
        Ok(partial_hash(Path::new(&c.path)))
    })?;
    let total: usize = groups.iter().map(Vec::len).sum();
    let mut done = 0;
    let groups = split(groups, stop, |c| {
        done += 1;
        t.tick(serde_json::json!({ "phase": "full", "done": done, "total": total }));
        match crate::quick::hash_file(Path::new(&c.path), stop, &|_| {}) {
            Ok(h) => Ok(Some(h.sha256)),
            Err(e) if e == CANCELLED => Err(e),
            Err(_) => Ok(None),
        }
    })?;
    let mut out: Vec<Group> = groups
        .into_iter()
        .map(|mut files| {
            files.sort_by(|a, b| a.path.cmp(&b.path));
            Group { size: std::fs::metadata(&files[0].path).map_or(0, |m| m.len()), files }
        })
        .collect();
    // o que mais libera espaço primeiro
    out.sort_by_key(|g| std::cmp::Reverse(g.size * (g.files.len() as u64 - 1)));
    Ok(out)
}

/// Grupos de arquivos idênticos dentro da pasta (recursivo).
/// Progresso em "dup-progress" ({job, phase: scan|partial|full, done, total}).
#[tauri::command]
pub async fn find_duplicates(app: AppHandle, ops: State<'_, OpsState>, job: u32, path: String) -> Result<Vec<Group>, String> {
    self::job(&ops, job, move |stop| duplicates(Path::new(&path), &stop, Ticker { app: Some(&app), event: "dup-progress", job, last: Instant::now() })).await
}

// ---------- pastas vazias ----------

/// Pastas que programas esperam encontrar mesmo vazias: contam como conteúdo.
const KEEP_EMPTY: [&str; 5] = ["node_modules", "windows", "program files", "program files (x86)", "programdata"];

/// Acrescenta em `out` as pastas de cima sem nenhum arquivo dentro (só outras vazias). Devolve se `dir` é uma delas.
/// Na dúvida não é vazia: oculta, de sistema, começando com ".", link, junção ou sem permissão.
fn empties(dir: &Path, stop: &AtomicBool, seen: &mut dyn FnMut(&Path), out: &mut Vec<String>) -> Result<bool, String> {
    use std::os::windows::fs::MetadataExt;
    if stop.load(Ordering::Relaxed) {
        return Err(CANCELLED.into());
    }
    seen(dir);
    let Ok(rd) = std::fs::read_dir(dir) else { return Ok(false) };
    let from = out.len();
    let mut empty = true;
    for e in rd {
        let Ok(e) = e else { empty = false; continue };
        let name = e.file_name().to_string_lossy().to_lowercase();
        // 0x2 oculto, 0x4 sistema, 0x400 link ou junção
        let plain = e.metadata().is_ok_and(|m| m.is_dir() && m.file_attributes() & 0x406 == 0) && !name.starts_with('.') && !KEEP_EMPTY.contains(&name.as_str());
        if !plain || !empties(&e.path(), stop, seen, out)? {
            empty = false;
        }
    }
    if empty {
        out.truncate(from); // as de dentro vão junto com esta
        out.push(dir.to_string_lossy().into_owned());
    }
    Ok(empty)
}

/// Pastas vazias dentro de `path` (sem contar ela mesma). Progresso em "empty-progress" ({job, dirs, current}).
#[tauri::command]
pub async fn find_empty(app: AppHandle, ops: State<'_, OpsState>, job: u32, path: String) -> Result<Vec<String>, String> {
    self::job(&ops, job, move |stop| {
        let root = Path::new(&path);
        if !root.is_dir() {
            return Err("A pasta não existe mais.".into());
        }
        let mut t = Ticker { app: Some(&app), event: "empty-progress", job, last: Instant::now() };
        let (mut out, mut dirs) = (vec![], 0u64);
        if empties(root, &stop, &mut |d| { dirs += 1; t.tick(serde_json::json!({ "dirs": dirs, "current": d.to_string_lossy() })) }, &mut out)? {
            // tudo aqui é vazio: a pasta pedida fica, saem as de dentro
            out = std::fs::read_dir(root).map_err(|e| e.to_string())?.flatten().map(|e| e.path().to_string_lossy().into_owned()).collect();
        }
        Ok(out)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn tmp(n: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("jupter-space-{n}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("sub")).unwrap();
        d
    }
    fn quiet() -> Ticker<'static> {
        Ticker { app: None, event: "", job: 0, last: Instant::now() }
    }

    #[test]
    fn soma_tamanhos_e_lista_os_maiores() {
        let d = tmp("scan");
        std::fs::write(d.join("a.bin"), vec![0; 300]).unwrap();
        std::fs::write(d.join("sub").join("b.bin"), vec![0; 500]).unwrap();
        std::fs::write(d.join("sub").join("c.bin"), vec![0; 100]).unwrap();
        let s = scan(&d, &AtomicBool::new(false), quiet()).unwrap();
        assert_eq!((s.root.size, s.root.files), (900, 3));
        assert_eq!(s.root.kids[0].name, "sub");
        assert_eq!(s.root.kids[0].size, 600);
        assert_eq!(s.biggest.iter().map(|b| b.size).collect::<Vec<_>>(), [500, 300, 100]);
        assert!(scan(&d, &AtomicBool::new(true), quiet()).is_err());
    }

    #[test]
    fn acha_pastas_vazias() {
        let d = tmp("vazias");
        std::fs::create_dir_all(d.join("a").join("b").join("c")).unwrap(); // só pastas: sai a de cima
        std::fs::create_dir_all(d.join("sub").join("x")).unwrap();
        std::fs::write(d.join("sub").join("f"), "").unwrap(); // arquivo de 0 byte é conteúdo
        std::fs::create_dir_all(d.join("repo").join(".git").join("refs")).unwrap();
        let mut out = vec![];
        assert!(!empties(&d, &AtomicBool::new(false), &mut |_| {}, &mut out).unwrap());
        out.sort();
        assert_eq!(out, [d.join("a"), d.join("sub").join("x")].map(|p| p.to_string_lossy().into_owned()));
    }

    #[test]
    fn acha_duplicados_por_conteudo() {
        let d = tmp("dup");
        std::fs::write(d.join("a.txt"), "igual").unwrap();
        std::fs::write(d.join("sub").join("b.txt"), "igual").unwrap();
        std::fs::write(d.join("c.txt"), "outro").unwrap(); // mesmo tamanho, conteúdo diferente
        std::fs::write(d.join("v1"), "").unwrap();
        std::fs::write(d.join("v2"), "").unwrap();
        let g = duplicates(&d, &AtomicBool::new(false), quiet()).unwrap();
        assert_eq!(g.len(), 1);
        assert_eq!(g[0].size, 5);
        assert_eq!(g[0].files.len(), 2);
        assert!(g[0].files.iter().all(|c| !c.path.ends_with("c.txt")));
    }
}
