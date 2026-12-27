//! Comparar duas pastas (e copiar o que falta, pelo front) e avisar de arquivo novo nas pastas com regra automática.

use crate::fileops::{OpsState, job};
use notify::{EventKind, RecursiveMode, Watcher, event::{ModifyKind, RenameMode}};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};
use std::io::Read;
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State};

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Side {
    size: u64,
    modified: i64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Diff {
    /// caminho a partir das duas pastas
    rel: String,
    dir: bool,
    /// None: não existe daquele lado
    left: Option<Side>,
    right: Option<Side>,
    /// pasta de um lado e arquivo do outro: não dá para copiar
    clash: bool,
}

#[derive(Serialize, Default, Debug)]
pub struct Compared {
    diffs: Vec<Diff>,
    same: u64,
    /// pastas que não deu para ler: nada nelas é dado como faltando
    denied: Vec<String>,
}

const CANCELLED: &str = "Cancelado.";

fn side(m: &std::fs::Metadata) -> Side {
    Side { size: if m.is_dir() { 0 } else { m.len() }, modified: m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as i64) }
}

fn same_bytes(a: &Path, b: &Path, stop: &AtomicBool) -> std::io::Result<bool> {
    let (mut a, mut b) = (std::fs::File::open(a)?, std::fs::File::open(b)?);
    let (mut x, mut y) = (vec![0; 1 << 16], vec![0; 1 << 16]);
    loop {
        if stop.load(Ordering::Relaxed) {
            return Ok(false);
        }
        let n = a.read(&mut x)?;
        if n == 0 {
            return Ok(true); // os tamanhos já são iguais
        }
        b.read_exact(&mut y[..n])?;
        if x[..n] != y[..n] {
            return Ok(false);
        }
    }
}

type Names = BTreeMap<String, (String, std::fs::Metadata)>;
/// Itens da pasta pelo nome em minúsculas; links e junções ficam de fora.
fn names(d: &Path) -> std::io::Result<Names> {
    let mut out = BTreeMap::new();
    for e in std::fs::read_dir(d)? {
        let e = e?;
        let m = e.metadata()?;
        if m.file_attributes() & 0x400 == 0 {
            let n = e.file_name().to_string_lossy().into_owned();
            out.insert(n.to_lowercase(), (n, m));
        }
    }
    Ok(out)
}

fn compare(a: &Path, b: &Path, rel: &str, stop: &AtomicBool, tick: &mut dyn FnMut(&str), out: &mut Compared) -> Result<(), String> {
    if stop.load(Ordering::Relaxed) {
        return Err(CANCELLED.into());
    }
    let (left, mut right) = match (names(a), names(b)) {
        (Ok(l), Ok(r)) => (l, r),
        _ => {
            out.denied.push(if rel.is_empty() { "\\".into() } else { rel.into() });
            return Ok(());
        }
    };
    for (key, (name, l)) in left {
        let path = if rel.is_empty() { name.clone() } else { format!("{rel}\\{name}") };
        tick(&path);
        let Some((other, r)) = right.remove(&key) else {
            out.diffs.push(Diff { rel: path, dir: l.is_dir(), left: Some(side(&l)), right: None, clash: false });
            continue;
        };
        let (pa, pb) = (a.join(&name), b.join(&other));
        if l.is_dir() && r.is_dir() {
            compare(&pa, &pb, &path, stop, tick, out)?;
            continue;
        }
        let (sl, sr) = (side(&l), side(&r));
        let clash = l.is_dir() != r.is_dir();
        // FAT guarda a data de 2 em 2 s; data diferente com o mesmo tamanho: decide pelo conteúdo
        let same = !clash && sl.size == sr.size && ((sl.modified - sr.modified).abs() <= 2000 || same_bytes(&pa, &pb, stop).unwrap_or(false));
        if stop.load(Ordering::Relaxed) {
            return Err(CANCELLED.into());
        }
        if same {
            out.same += 1;
        } else {
            out.diffs.push(Diff { rel: path, dir: l.is_dir(), left: Some(sl), right: Some(sr), clash });
        }
    }
    for (_, (name, r)) in right {
        let path = if rel.is_empty() { name } else { format!("{rel}\\{name}") };
        out.diffs.push(Diff { rel: path, dir: r.is_dir(), left: None, right: Some(side(&r)), clash: false });
    }
    Ok(())
}

/// O que há de diferente entre duas pastas; pasta que só existe de um lado vem inteira, numa linha.
/// Progresso em "compare-progress" ({job, done, current}).
#[tauri::command]
pub async fn compare_dirs(app: AppHandle, ops: State<'_, OpsState>, job: u32, left: String, right: String) -> Result<Compared, String> {
    self::job(&ops, job, move |stop| {
        let (a, b) = (PathBuf::from(&left), PathBuf::from(&right));
        for p in [&a, &b] {
            if !p.is_dir() {
                return Err(format!("A pasta {} não existe mais.", p.display()));
            }
        }
        let (l, r) = (format!("{}\\", left.trim_end_matches('\\').to_lowercase()), format!("{}\\", right.trim_end_matches('\\').to_lowercase()));
        if l.starts_with(&r) || r.starts_with(&l) {
            return Err("Escolha duas pastas diferentes, uma fora da outra.".into());
        }
        let mut out = Compared::default();
        let (mut done, mut last) = (0u64, Instant::now());
        compare(&a, &b, "", &stop, &mut |p| {
            done += 1;
            if last.elapsed() > Duration::from_millis(150) {
                last = Instant::now();
                let _ = app.emit("compare-progress", serde_json::json!({ "job": job, "done": done, "current": p }));
            }
        }, &mut out)?;
        Ok(out)
    })
    .await
}

// ---------- arquivo novo nas pastas com regra ----------

#[derive(Serialize, Clone)]
struct NewFile {
    path: String,
    modified: i64,
}

static INBOX: AtomicU64 = AtomicU64::new(0);
/// Download em andamento: quando termina, é renomeado e chega de novo.
const PARTIAL: [&str; 6] = ["crdownload", "part", "partial", "tmp", "download", "opdownload"];

/// Observa essas pastas (sem as subpastas) e emite "new-file" quando um arquivo novo termina de ser gravado.
/// Substitui a lista anterior; lista vazia para tudo. Devolve as pastas que não deu para observar.
#[tauri::command]
pub async fn watch_inbox(app: AppHandle, folders: Vec<String>) -> Vec<String> {
    let ticket = INBOX.fetch_add(1, Ordering::SeqCst) + 1;
    let (tx, rx) = mpsc::channel();
    let Ok(mut w) = notify::recommended_watcher(tx) else { return folders };
    let bad: Vec<String> = folders.iter().filter(|f| w.watch(Path::new(f), RecursiveMode::NonRecursive).is_err()).cloned().collect();
    if bad.len() < folders.len() {
        std::thread::spawn(move || {
            let _w = w;
            inbox(&rx, &|| INBOX.load(Ordering::SeqCst) == ticket, Duration::from_secs(1), &mut |f| {
                let _ = app.emit("new-file", f);
            });
        });
    }
    bad
}

fn inbox(rx: &mpsc::Receiver<notify::Result<notify::Event>>, go: &dyn Fn() -> bool, every: Duration, emit: &mut dyn FnMut(NewFile)) {
    // caminho → tamanho na última olhada
    let mut pending: HashMap<PathBuf, u64> = HashMap::new();
    while go() {
        std::thread::sleep(every);
        pending.retain(|p, len| {
            let Ok(m) = std::fs::metadata(p) else { return false };
            if m.len() != *len {
                *len = m.len();
                return true;
            }
            // parou de crescer e ninguém está com ele aberto (compartilhamento 0 = exclusivo)
            if std::fs::File::options().read(true).share_mode(0).open(p).is_err() {
                return true;
            }
            emit(NewFile { path: p.to_string_lossy().into_owned(), modified: side(&m).modified });
            false
        });
        while let Ok(ev) = rx.try_recv() {
            let Ok(ev) = ev else { continue };
            if !matches!(ev.kind, EventKind::Create(_) | EventKind::Modify(ModifyKind::Name(RenameMode::To))) {
                continue;
            }
            for p in ev.paths {
                let ext = p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
                // oculto ou de sistema (desktop.ini) não conta
                if !PARTIAL.contains(&ext.as_str()) && std::fs::metadata(&p).is_ok_and(|m| m.is_file() && m.file_attributes() & 0x6 == 0) {
                    pending.insert(p, u64::MAX);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(n: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("jupter-{n}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn compara_pastas() {
        let base = tmp("comparar");
        let (a, b) = (base.join("a"), base.join("b"));
        for d in [&a, &b] {
            std::fs::create_dir_all(d.join("sub")).unwrap();
        }
        let put = |p: PathBuf, t: &str, old: bool| {
            std::fs::write(&p, t).unwrap();
            if old {
                std::fs::File::options().write(true).open(&p).unwrap().set_modified(std::time::SystemTime::now() - Duration::from_secs(3600)).unwrap();
            }
        };
        put(a.join("igual.txt"), "x", false);
        put(b.join("IGUAL.txt"), "x", true); // data e maiúsculas diferentes, mesmo conteúdo
        put(a.join("sub").join("mudou.txt"), "novo", false);
        put(b.join("sub").join("mudou.txt"), "velh", true);
        std::fs::create_dir_all(a.join("so-a").join("x")).unwrap();
        put(b.join("so-b.txt"), "1", false);
        put(a.join("tipo"), "arquivo", false);
        std::fs::create_dir(b.join("tipo")).unwrap();
        let mut out = Compared::default();
        compare(&a, &b, "", &AtomicBool::new(false), &mut |_| {}, &mut out).unwrap();
        assert_eq!(out.same, 1);
        let got: Vec<_> = out.diffs.iter().map(|d| (d.rel.as_str(), d.left.is_some(), d.right.is_some(), d.clash)).collect();
        assert_eq!(got, [("so-a", true, false, false), ("sub\\mudou.txt", true, true, false), ("tipo", true, true, true), ("so-b.txt", false, true, false)]);
        assert!(compare(&a, &b, "", &AtomicBool::new(true), &mut |_| {}, &mut out).is_err());
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn avisa_so_do_arquivo_pronto() {
        let d = tmp("caixa");
        let (tx, rx) = mpsc::channel();
        let mut w = notify::recommended_watcher(tx).unwrap();
        w.watch(&d, RecursiveMode::NonRecursive).unwrap();
        std::fs::write(d.join("a.pdf.crdownload"), "metade").unwrap();
        std::fs::create_dir(d.join("pasta")).unwrap();
        let held = std::fs::File::create(d.join("aberto.txt")).unwrap();
        std::fs::rename(d.join("a.pdf.crdownload"), d.join("a.pdf")).unwrap();
        let (left, mut got) = (std::cell::Cell::new(12), vec![]);
        inbox(&rx, &|| left.replace(left.get() - 1) > 0, Duration::from_millis(60), &mut |f| got.push(f.path));
        assert_eq!(got, [d.join("a.pdf").to_string_lossy()]);
        drop(held);
        std::fs::remove_dir_all(&d).unwrap();
    }
}
