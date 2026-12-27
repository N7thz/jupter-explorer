//! Caminhos virtuais: `mtp://<aparelho>/pasta/arquivo` (celular/câmera) e `sftp://<servidor>/pasta/arquivo`.
//! Fora do índice de busca. Aparelho e servidor não têm Lixeira: apagar aqui é de vez, e a confirmação é do front.

use crate::fs::Entry;
use crate::fileops::{Moved, OpError, OpSummary};
use std::path::{Path, PathBuf};

#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Scheme {
    Mtp,
    Sftp,
}

#[derive(Debug, PartialEq, Clone)]
pub struct Vp {
    pub scheme: Scheme,
    /// nome do aparelho/servidor, codificado (`%20`…)
    pub id: String,
    pub rel: Vec<String>,
}

impl Vp {
    pub fn path(&self) -> String {
        let s = if self.scheme == Scheme::Mtp { "mtp" } else { "sftp" };
        std::iter::once(format!("{s}://{}", self.id)).chain(self.rel.iter().cloned()).collect::<Vec<_>>().join("/")
    }
    pub fn child(&self, name: &str) -> Vp {
        let mut v = self.clone();
        v.rel.push(name.to_string());
        v
    }
}

pub fn parse(path: &str) -> Option<Vp> {
    let (scheme, rest) = if let Some(r) = path.strip_prefix("mtp://") {
        (Scheme::Mtp, r)
    } else {
        (Scheme::Sftp, path.strip_prefix("sftp://")?)
    };
    let mut it = rest.split(['/', '\\']);
    let id = it.next().filter(|s| !s.is_empty())?.to_string();
    Some(Vp { scheme, id, rel: it.filter(|s| !s.is_empty()).map(String::from).collect() })
}

pub fn enc(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

pub struct Item {
    pub name: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified: Option<u64>,
}

/// O que cada tipo de conexão sabe fazer; `rel` é sempre a lista de nomes a partir da raiz do aparelho/servidor.
pub trait Backend {
    fn list(&self, rel: &[String]) -> Result<Vec<Item>, String>;
    fn download(&self, rel: &[String], to: &Path) -> Result<(), String>;
    fn upload(&self, dir: &[String], name: &str, from: &Path) -> Result<(), String>;
    fn mkdir(&self, dir: &[String], name: &str) -> Result<(), String>;
    fn rename(&self, rel: &[String], name: &str) -> Result<(), String>;
    /// de vez, com tudo que há dentro
    fn remove(&self, rel: &[String]) -> Result<(), String>;
}

fn backend(v: &Vp) -> Result<Box<dyn Backend>, String> {
    match v.scheme {
        Scheme::Mtp => Ok(Box::new(crate::mtp::Mtp::open(&v.id)?)),
        Scheme::Sftp => Ok(Box::new(crate::sftp::Sftp::open(&v.id)?)),
    }
}

fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> impl std::future::Future<Output = Result<T, String>> {
    async { tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())? }
}

pub fn list(path: &str) -> Result<Vec<Entry>, String> {
    let v = parse(path).ok_or("Caminho inválido.")?;
    let items = backend(&v)?.list(&v.rel)?;
    Ok(items
        .into_iter()
        .map(|i| {
            let ext = if i.is_dir { String::new() } else { Path::new(&i.name).extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default() };
            Entry { path: v.child(&i.name).path(), size: i.size, modified: i.modified, ext, hidden: false, is_dir: i.is_dir, name: i.name }
        })
        .collect())
}

fn tmp_dir() -> PathBuf {
    // shortcut: a pasta temporária só é limpa pelo Windows; limpar ao abrir o app se encher
    std::env::temp_dir().join("jupter-vfs")
}

fn download_tree(b: &dyn Backend, rel: &[String], to: &Path, stop: &dyn Fn() -> bool) -> Result<(), String> {
    if stop() {
        return Err("cancelado".into());
    }
    let (parent, name) = rel.split_at(rel.len().saturating_sub(1));
    let item = b.list(parent)?.into_iter().find(|i| Some(&i.name) == name.first());
    match item {
        Some(i) if i.is_dir => {
            std::fs::create_dir_all(to).map_err(|e| e.to_string())?;
            for c in b.list(rel)? {
                let mut r = rel.to_vec();
                r.push(c.name.clone());
                download_tree(b, &r, &to.join(&c.name), stop)?;
            }
            Ok(())
        }
        Some(_) => b.download(rel, to),
        None => Err("O item não existe mais.".into()),
    }
}

fn upload_tree(b: &dyn Backend, dir: &[String], name: &str, from: &Path, stop: &dyn Fn() -> bool) -> Result<(), String> {
    if stop() {
        return Err("cancelado".into());
    }
    if from.is_dir() {
        b.mkdir(dir, name)?;
        let mut sub = dir.to_vec();
        sub.push(name.into());
        for e in std::fs::read_dir(from).map_err(|e| e.to_string())?.flatten() {
            upload_tree(b, &sub, &e.file_name().to_string_lossy(), &e.path(), stop)?;
        }
        Ok(())
    } else {
        b.upload(dir, name, from)
    }
}

/// Nome livre na pasta do aparelho/servidor: lá não há Lixeira, então nada é sobrescrito.
fn free_remote(b: &dyn Backend, dir: &[String], name: &str) -> Result<String, String> {
    let have: Vec<String> = b.list(dir)?.into_iter().map(|i| i.name.to_lowercase()).collect();
    Ok(crate::fileops::numbered(name, |n| have.contains(&n.to_lowercase())))
}

/// Baixa para a pasta temporária e devolve o caminho local (prévia, abrir).
#[tauri::command]
pub async fn vfs_download(path: String) -> Result<String, String> {
    blocking(move || {
        let v = parse(&path).ok_or("Caminho inválido.")?;
        let name = v.rel.last().ok_or("Escolha um arquivo.")?.clone();
        let dir = tmp_dir().join(format!("{:x}", path.bytes().fold(5381u64, |h, b| h.wrapping_mul(33) ^ b as u64)));
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let to = dir.join(&name);
        download_tree(&*backend(&v)?, &v.rel, &to, &|| false)?;
        Ok(to.to_string_lossy().into_owned())
    })
    .await
}

/// Copia entre o PC e um aparelho/servidor (nos dois sentidos). Mover não existe aqui: apagar do outro lado
/// é de vez, então o front copia e pede confirmação para apagar.
#[tauri::command]
pub async fn vfs_transfer(
    app: tauri::AppHandle,
    ops: tauri::State<'_, crate::fileops::OpsState>,
    job: u32,
    paths: Vec<String>,
    dest: String,
) -> Result<OpSummary, String> {
    use std::sync::atomic::{AtomicBool, Ordering};
    use tauri::Emitter;
    let stop = std::sync::Arc::new(AtomicBool::new(false));
    ops.register(job, stop.clone());
    let total = paths.len();
    let r = blocking(move || {
        let mut s = OpSummary { done: vec![], errors: vec![], cancelled: false };
        let dv = parse(&dest);
        for (i, p) in paths.into_iter().enumerate() {
            if stop.load(Ordering::Relaxed) {
                s.cancelled = true;
                break;
            }
            let _ = app.emit("ops-progress", serde_json::json!({ "job": job, "done": i, "total": total, "current": p }));
            let halt = || stop.load(Ordering::Relaxed);
            let res = match (parse(&p), &dv) {
                (Some(src), None) => backend(&src).and_then(|b| {
                    let name = src.rel.last().ok_or("Escolha um item, não o aparelho inteiro.")?;
                    let to = crate::fileops::free_name(Path::new(&dest), name);
                    download_tree(&*b, &src.rel, &to, &halt).map(|_| to.to_string_lossy().into_owned())
                }),
                (None, Some(d)) => backend(d).and_then(|b| {
                    let name = Path::new(&p).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                    let name = free_remote(&*b, &d.rel, &name)?;
                    upload_tree(&*b, &d.rel, &name, Path::new(&p), &halt).map(|_| d.child(&name).path())
                }),
                (Some(src), Some(d)) => backend(&src).and_then(|b| {
                    // aparelho/servidor para outro: passa pela pasta temporária
                    let name = src.rel.last().ok_or("Escolha um item.")?;
                    let tmp = tmp_dir().join(format!("x{job}-{i}")).join(name);
                    std::fs::create_dir_all(tmp.parent().unwrap()).map_err(|e| e.to_string())?;
                    download_tree(&*b, &src.rel, &tmp, &halt)?;
                    let r = backend(d).and_then(|b2| {
                        let to = free_remote(&*b2, &d.rel, name)?;
                        upload_tree(&*b2, &d.rel, &to, &tmp, &halt).map(|_| d.child(&to).path())
                    });
                    let _ = std::fs::remove_dir_all(tmp.parent().unwrap());
                    r
                }),
                (None, None) => Err("Nada a fazer.".into()),
            };
            if stop.load(Ordering::Relaxed) {
                s.cancelled = true;
                break;
            }
            match res {
                Ok(to) => s.done.push(Moved { from: p, to }),
                Err(message) => s.errors.push(OpError { path: p, message }),
            }
        }
        Ok(s)
    })
    .await;
    ops.unregister(job);
    r
}

#[tauri::command]
pub async fn vfs_mkdir(dir: String) -> Result<String, String> {
    blocking(move || {
        let v = parse(&dir).ok_or("Caminho inválido.")?;
        let b = backend(&v)?;
        let have: Vec<String> = b.list(&v.rel)?.into_iter().map(|i| i.name).collect();
        let name = (1..).map(|i| if i == 1 { "Nova pasta".to_string() } else { format!("Nova pasta ({i})") }).find(|n| !have.contains(n)).unwrap();
        b.mkdir(&v.rel, &name)?;
        Ok(v.child(&name).path())
    })
    .await
}

#[tauri::command]
pub async fn vfs_rename(path: String, name: String) -> Result<String, String> {
    blocking(move || {
        crate::fileops::check_name(&name)?;
        let v = parse(&path).ok_or("Caminho inválido.")?;
        let (last, parent) = v.rel.split_last().ok_or("Não dá para renomear a raiz.")?;
        let _ = last;
        let b = backend(&v)?;
        if b.list(parent)?.iter().any(|i| i.name == name) {
            return Err(format!("Já existe “{name}” nesta pasta."));
        }
        b.rename(&v.rel, &name)?;
        let mut to = v.clone();
        *to.rel.last_mut().unwrap() = name;
        Ok(to.path())
    })
    .await
}

/// Apaga de vez (sem Lixeira). O front só chama depois da confirmação.
#[tauri::command]
pub async fn vfs_delete(paths: Vec<String>) -> Result<OpSummary, String> {
    blocking(move || {
        let mut s = OpSummary { done: vec![], errors: vec![], cancelled: false };
        for p in paths {
            let r = parse(&p).filter(|v| !v.rel.is_empty()).ok_or("Caminho inválido.".to_string()).and_then(|v| backend(&v)?.remove(&parse(&p).unwrap().rel));
            match r {
                Ok(()) => s.done.push(Moved { from: p, to: String::new() }),
                Err(message) => s.errors.push(OpError { path: p, message }),
            }
        }
        Ok(s)
    })
    .await
}

#[derive(serde::Serialize)]
pub struct Device {
    pub id: String,
    pub name: String,
    pub kind: &'static str,
}

/// Aparelhos MTP conectados agora (a lateral chama junto com os discos).
#[tauri::command]
pub async fn vfs_devices() -> Result<Vec<Device>, String> {
    blocking(|| Ok(crate::mtp::devices())).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_e_monta_caminho() {
        let v = parse("mtp://Galaxy%20S21/Armazenamento/DCIM/foto.jpg").unwrap();
        assert_eq!((v.scheme, v.id.as_str()), (Scheme::Mtp, "Galaxy%20S21"));
        assert_eq!(v.rel, ["Armazenamento", "DCIM", "foto.jpg"]);
        assert_eq!(v.path(), "mtp://Galaxy%20S21/Armazenamento/DCIM/foto.jpg");
        assert_eq!(parse("sftp://u%40h%3A22/").unwrap().rel.len(), 0);
        assert_eq!(parse("mtp://a\\b").unwrap().rel, ["b"]);
        assert!(parse("mtp://").is_none() && parse("C:\\x").is_none());
    }

    #[test]
    fn codifica_id() {
        assert_eq!(enc("Galaxy S21 (a/b)"), "Galaxy%20S21%20%28a%2Fb%29");
        assert_eq!(parse(&format!("mtp://{}/x", enc("a/b"))).unwrap().id, "a%2Fb");
    }
}
