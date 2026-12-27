//! Índice de conteúdo: o texto dos arquivos das pastas escolhidas, num SQLite (FTS5 por trigramas, que acha
//! pedaço de palavra sem ligar para maiúsculas nem acentos). Lido em segundo plano e mantido em dia pelo watcher.
//! O texto fica sem criptografia em `%LOCALAPPDATA%\Jupter\conteudo.db`; tirar a pasta apaga o dela.

use crate::search::{fold, snippet, text_of};
use jupter_index::Hit;
use notify::{RecursiveMode, Watcher};
use rusqlite::{Connection, params};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, Once, mpsc};
use std::time::{Duration, Instant, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

#[derive(Serialize, Clone, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    path: String,
    /// "reading" | "ready" | "missing" (disco fora) | "error"
    state: &'static str,
    done: usize,
    total: usize,
}

/// Muda a cada pasta incluída ou tirada: a leitura em curso para e recomeça com a lista nova.
static GEN: AtomicU64 = AtomicU64::new(0);
static FOLDERS: Mutex<Vec<Folder>> = Mutex::new(Vec::new());

type Res<T> = Result<T, String>;
fn msg(e: impl std::fmt::Display) -> String {
    format!("Índice de conteúdo: {e}")
}

fn db_file() -> Option<PathBuf> {
    Some(Path::new(&std::env::var_os("LOCALAPPDATA")?).join("Jupter").join("conteudo.db"))
}

fn open(file: &Path) -> Res<Connection> {
    std::fs::create_dir_all(file.parent().unwrap_or(file)).map_err(msg)?;
    let c = Connection::open(file).map_err(msg)?;
    c.busy_timeout(Duration::from_secs(5)).map_err(msg)?;
    c.execute_batch(
        "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA secure_delete=ON;
         CREATE TABLE IF NOT EXISTS folders(path TEXT PRIMARY KEY COLLATE NOCASE);
         CREATE TABLE IF NOT EXISTS files(id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE COLLATE NOCASE, len INTEGER NOT NULL, at INTEGER NOT NULL);
         CREATE VIRTUAL TABLE IF NOT EXISTS body USING fts5(text, tokenize='trigram remove_diacritics 1');",
    )
    .map_err(msg)?;
    Ok(c)
}

fn folders(c: &Connection) -> Res<Vec<String>> {
    let mut q = c.prepare("SELECT path FROM folders ORDER BY path").map_err(msg)?;
    q.query_map([], |r| r.get(0)).and_then(Iterator::collect).map_err(msg)
}

/// Limites de tudo dentro de `dir`: "]" vem logo depois de "\".
fn inside(dir: &str) -> (String, String) {
    let d = dir.trim_end_matches('\\');
    (format!("{d}\\"), format!("{d}]"))
}

fn is_in(path: &str, dir: &str) -> bool {
    path.to_lowercase().starts_with(&inside(dir).0.to_lowercase()) || path.eq_ignore_ascii_case(dir)
}

fn drop_rows(c: &Connection, ids: impl Iterator<Item = i64>) -> rusqlite::Result<()> {
    let tx = c.unchecked_transaction()?;
    for id in ids {
        tx.execute("DELETE FROM body WHERE rowid=?", [id])?;
        tx.execute("DELETE FROM files WHERE id=?", [id])?;
    }
    tx.commit()
}

/// Oculto, de sistema, link/junção ou só na nuvem (ler baixaria o arquivo), ".algo" e node_modules ficam de fora.
fn skipped(name: &str, m: &std::fs::Metadata) -> bool {
    m.file_attributes() & (0x2 | 0x4 | 0x400 | 0x1000 | 0x4_0000 | 0x40_0000) != 0 || name.starts_with('.') || name.eq_ignore_ascii_case("node_modules")
}

/// Formatos sem texto: nem são abertos.
const NO_TEXT: [&str; 34] = [
    "exe", "dll", "sys", "msi", "bin", "iso", "img", "zip", "7z", "rar", "gz", "tar", "cab", "jar", "mp3", "wav", "flac", "ogg", "m4a", "mp4", "mkv", "avi", "mov", "webm", "ttf",
    "otf", "woff", "woff2", "psd", "obj", "lib", "pdb", "rlib", "db",
];

type Seen = (String, u64, i64);

fn walk(p: &Path, m: &std::fs::Metadata, go: &dyn Fn() -> bool, out: &mut Vec<Seen>) {
    if m.is_dir() {
        for e in std::fs::read_dir(p).into_iter().flatten().flatten() {
            if !go() {
                return;
            }
            if let Ok(m) = e.metadata().map_err(|_| ()).and_then(|m| if skipped(&e.file_name().to_string_lossy(), &m) { Err(()) } else { Ok(m) }) {
                walk(&e.path(), &m, go, out);
            }
        }
        return;
    }
    let ext = p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    if m.len() > 0 && !NO_TEXT.contains(&ext.as_str()) {
        let at = m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos() as i64);
        out.push((p.to_string_lossy().into_owned(), m.len(), at));
    }
}

/// Deixa o índice igual ao disco em `target` (a pasta escolhida ou um item dentro dela).
/// Devolve false se parou no meio (`go` disse para parar).
fn sync(c: &Connection, root: &str, target: &Path, go: &dyn Fn() -> bool, tick: &mut dyn FnMut(usize, usize)) -> Res<bool> {
    let name = target.to_string_lossy().into_owned();
    let mut found = vec![];
    // dentro de pasta que não é lida (ex.: .git) não interessa
    let hidden = target.ancestors().take_while(|a| !a.to_string_lossy().eq_ignore_ascii_case(root) && a.parent().is_some()).any(|a| {
        std::fs::symlink_metadata(a).is_ok_and(|m| skipped(&a.file_name().unwrap_or_default().to_string_lossy(), &m))
    });
    if !hidden && let Ok(m) = std::fs::metadata(target) {
        walk(target, &m, go, &mut found);
    }
    // disco fora do ar no meio da leitura não é "tudo apagado"
    if !go() || !Path::new(root).is_dir() {
        return Ok(false);
    }
    let (a, z) = inside(&name);
    let mut known: HashMap<String, (i64, u64, i64)> = HashMap::new();
    {
        let mut q = c.prepare("SELECT path, id, len, at FROM files WHERE (path > ?1 AND path < ?2) OR path = ?3").map_err(msg)?;
        let mut rows = q.query(params![a, z, name]).map_err(msg)?;
        while let Some(r) = rows.next().map_err(msg)? {
            known.insert(r.get::<_, String>(0).map_err(msg)?.to_lowercase(), (r.get(1).map_err(msg)?, r.get::<_, i64>(2).map_err(msg)? as u64, r.get(3).map_err(msg)?));
        }
    }
    let mut old = vec![];
    found.retain(|(p, len, at)| match known.remove(&p.to_lowercase()) {
        Some((_, l, t)) if (l, t) == (*len, *at) => false,
        Some((id, ..)) => {
            old.push(id);
            true
        }
        None => true,
    });
    drop_rows(c, known.into_values().map(|k| k.0).chain(old)).map_err(msg)?;

    let total = found.len();
    let mut batch: Vec<(Seen, Option<String>)> = vec![];
    let mut last = Instant::now();
    for (i, f) in found.into_iter().enumerate() {
        if !go() {
            break;
        }
        tick(i, total);
        let hit = Hit { name: f.0.rsplit('\\').next().unwrap_or(&f.0).to_string(), path: f.0.clone(), is_dir: false, size: Some(f.1), modified: None };
        // aberto por outro programa: fica para a próxima passada
        if std::fs::File::open(&f.0).is_ok() {
            let text = text_of(&hit, |b, image| crate::doctext::ocr_file(&hit.path, b, image, go)).filter(|t| !t.trim().is_empty());
            if go() {
                batch.push((f, text));
            }
        }
        if batch.len() >= 100 || last.elapsed() > Duration::from_secs(3) {
            store(c, &mut batch)?;
            last = Instant::now();
        }
    }
    store(c, &mut batch)?;
    Ok(go())
}

fn store(c: &Connection, batch: &mut Vec<(Seen, Option<String>)>) -> Res<()> {
    let mut save = || {
        let tx = c.unchecked_transaction()?;
        for ((p, len, at), text) in batch.drain(..) {
            tx.execute("INSERT INTO files(path, len, at) VALUES(?,?,?)", params![p, len as i64, at])?;
            if let Some(t) = text {
                tx.execute("INSERT INTO body(rowid, text) VALUES(?,?)", params![tx.last_insert_rowid(), t])?;
            }
        }
        tx.commit()
    };
    save().map_err(|e: rusqlite::Error| msg(e))
}

fn set(app: Option<&AppHandle>, path: &str, state: &'static str, done: usize, total: usize) {
    let mut l = FOLDERS.lock().unwrap();
    if let Some(f) = l.iter_mut().find(|f| f.path == path) {
        *f = Folder { path: path.into(), state, done, total };
        if let Some(app) = app {
            let _ = app.emit("content-index", &*l);
        }
    }
}

/// Uma volta da leitura: lê tudo e acompanha as mudanças até a lista de pastas mudar.
fn work(app: &AppHandle, file: &Path) -> Res<()> {
    let ticket = GEN.load(Ordering::SeqCst);
    let go = || GEN.load(Ordering::SeqCst) == ticket;
    let c = open(file)?;
    let list = folders(&c)?;
    *FOLDERS.lock().unwrap() = list.iter().map(|p| Folder { path: p.clone(), state: "reading", done: 0, total: 0 }).collect();
    let _ = app.emit("content-index", &*FOLDERS.lock().unwrap());

    // tira o texto das pastas que saíram da lista
    let gone: Vec<i64> = {
        let mut q = c.prepare("SELECT id, path FROM files").map_err(msg)?;
        let rows = q.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))).map_err(msg)?;
        rows.flatten().filter(|(_, p)| !list.iter().any(|d| is_in(p, d))).map(|r| r.0).collect()
    };
    if !gone.is_empty() {
        drop_rows(&c, gone.into_iter()).map_err(msg)?;
        c.execute_batch("INSERT INTO body(body) VALUES('optimize'); VACUUM; PRAGMA wal_checkpoint(TRUNCATE);").map_err(msg)?;
    }

    let (tx, rx) = mpsc::channel::<notify::Result<notify::Event>>();
    let mut watcher = notify::recommended_watcher(tx).map_err(msg)?;
    // pastas ainda por ler por inteiro (no começo, todas; depois, disco que voltou ou evento perdido)
    let mut full: HashSet<String> = list.iter().cloned().collect();
    let mut dirty: HashSet<PathBuf> = HashSet::new();
    let mut next = Instant::now();
    while go() {
        // disco fora do ar ou eventos perdidos: tenta de novo a cada 30 s
        let due = Instant::now() >= next;
        if due {
            next = Instant::now() + Duration::from_secs(30);
        }
        let todo: Vec<&String> = list.iter().filter(|d| due && full.contains(*d)).collect();
        for d in todo {
            if !Path::new(d).is_dir() {
                set(Some(app), d, "missing", 0, 0);
                continue;
            }
            let _ = watcher.unwatch(Path::new(d));
            let _ = watcher.watch(Path::new(d), RecursiveMode::Recursive);
            let mut last = Instant::now();
            set(Some(app), d, "reading", 0, 0);
            if sync(&c, d, Path::new(d), &go, &mut |i, n| {
                if last.elapsed() > Duration::from_millis(300) {
                    last = Instant::now();
                    set(Some(app), d, "reading", i, n);
                }
            })? {
                full.remove(d);
                set(Some(app), d, "ready", 0, 0);
            }
        }
        // junta as mudanças por ~2 s: salvar um arquivo costuma gerar vários eventos
        for _ in 0..2 {
            std::thread::sleep(Duration::from_secs(1));
            if !go() {
                return Ok(());
            }
        }
        while let Ok(ev) = rx.try_recv() {
            match ev {
                // pasta "modificada" é só o aviso de que algo dentro mudou, e isso vem em evento próprio
                Ok(ev) => {
                    use notify::{EventKind, event::ModifyKind};
                    let renamed = matches!(ev.kind, EventKind::Modify(ModifyKind::Name(_)));
                    let noise = |p: &Path| matches!(ev.kind, EventKind::Modify(_)) && !renamed && p.is_dir();
                    if !matches!(ev.kind, EventKind::Access(_)) {
                        dirty.extend(ev.paths.into_iter().filter(|p| !noise(p)));
                    }
                }
                Err(_) => full.extend(list.iter().cloned()), // perdeu eventos: confere tudo de novo
            }
        }
        for p in std::mem::take(&mut dirty) {
            let name = p.to_string_lossy();
            if let Some(d) = list.iter().find(|d| is_in(&name, d) && !name.eq_ignore_ascii_case(d)) {
                sync(&c, d, &p, &go, &mut |_, _| {})?;
            }
        }
    }
    Ok(())
}

/// Começa a leitura em segundo plano; sem pasta escolhida ainda (sem o arquivo), nem começa.
pub fn start(app: &AppHandle) {
    let Some(file) = db_file().filter(|f| f.exists()) else { return };
    static RUN: Once = Once::new();
    let app = app.clone();
    RUN.call_once(|| {
        std::thread::spawn(move || {
            use windows_sys::Win32::System::Threading::{GetCurrentThread, SetThreadPriority, THREAD_MODE_BACKGROUND_BEGIN};
            // SAFETY: vale só para esta thread; CPU e disco com prioridade baixa
            unsafe { SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_BEGIN) };
            loop {
                if work(&app, &file).is_err() {
                    for f in FOLDERS.lock().unwrap().iter_mut() {
                        f.state = "error";
                    }
                    let _ = app.emit("content-index", &*FOLDERS.lock().unwrap());
                    std::thread::sleep(Duration::from_secs(30));
                }
            }
        });
    });
}

/// Pasta já lida por inteiro: a busca não precisa abrir os arquivos dela.
pub fn covers(path: &str) -> bool {
    FOLDERS.lock().unwrap().iter().any(|f| f.state == "ready" && is_in(path, &f.path))
}

/// Trigramas precisam de 3 letras; texto menor segue pela leitura dos arquivos.
pub fn can(needle: &str) -> bool {
    needle.trim().chars().count() >= 3
}

/// Arquivos do índice com o texto que passam em `keep`, do mais novo para o mais velho, com o trecho; e quantos são ao todo.
pub fn find(needle: &str, keep: impl Fn(&Hit) -> bool, limit: usize) -> Res<(Vec<(Hit, String)>, usize)> {
    match db_file().filter(|f| f.exists()) {
        Some(f) => find_in(&open(&f)?, needle, keep, limit),
        None => Ok((vec![], 0)),
    }
}

fn find_in(c: &Connection, needle: &str, keep: impl Fn(&Hit) -> bool, limit: usize) -> Res<(Vec<(Hit, String)>, usize)> {
    let needle = needle.trim();
    let phrase = format!("\"{}\"", needle.replace('"', "\"\""));
    let mut q = c.prepare("SELECT f.id, f.path, f.len, f.at FROM body JOIN files f ON f.id = body.rowid WHERE body MATCH ? ORDER BY f.at DESC").map_err(msg)?;
    let rows = q
        .query_map([phrase], |r| {
            let path: String = r.get(1)?;
            let name = path.rsplit('\\').next().unwrap_or(&path).to_string();
            Ok((r.get::<_, i64>(0)?, Hit { name, path, is_dir: false, size: Some(r.get::<_, i64>(2)? as u64), modified: Some(r.get::<_, i64>(3)? / 1_000_000) }))
        })
        .map_err(msg)?;
    let mut hits: Vec<(i64, Hit)> = rows.flatten().filter(|(_, h)| keep(h)).collect();
    let mut total = hits.len();
    hits.truncate(limit);
    let folded = fold(needle);
    let mut text = c.prepare("SELECT text FROM body WHERE rowid = ?").map_err(msg)?;
    let mut out = vec![];
    for (id, h) in hits {
        if !Path::new(&h.path).exists() {
            total -= 1; // apagado agora há pouco
            continue;
        }
        let t: String = text.query_row([id], |r| r.get(0)).map_err(msg)?;
        out.push((h, snippet(&t, &folded).unwrap_or_default()));
    }
    Ok((out, total))
}

#[tauri::command]
pub fn content_folders() -> Vec<Folder> {
    FOLDERS.lock().unwrap().clone()
}

/// Inclui (`on`) ou tira uma pasta do índice. Uma pasta de cima engole as de dentro.
#[tauri::command]
pub async fn set_content_folder(app: AppHandle, path: String, on: bool) -> Res<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let c = open(&db_file().ok_or("Sem a pasta de dados do usuário.")?)?;
        change(&c, &path, on)?;
        GEN.fetch_add(1, Ordering::SeqCst);
        start(&app);
        Ok(())
    })
    .await
    .map_err(msg)?
}

fn change(c: &Connection, path: &str, on: bool) -> Res<()> {
    if !on {
        return c.execute("DELETE FROM folders WHERE path=?", [path]).map(|_| ()).map_err(msg);
    }
    if !Path::new(path).is_dir() {
        return Err("A pasta não existe mais.".into());
    }
    for d in folders(c)? {
        if is_in(path, &d) {
            return Err(if path.eq_ignore_ascii_case(&d) { "Essa pasta já está na lista.".into() } else { format!("Essa pasta já é lida dentro de {d}.") });
        }
        if is_in(&d, path) {
            c.execute("DELETE FROM folders WHERE path=?", [d]).map_err(msg)?;
        }
    }
    c.execute("INSERT INTO folders(path) VALUES(?)", [path]).map(|_| ()).map_err(msg)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn indexa_acompanha_e_esquece() {
        let base = std::env::temp_dir().join(format!("jupter-indice-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let docs = base.join("docs");
        std::fs::create_dir_all(docs.join("sub")).unwrap();
        std::fs::create_dir_all(docs.join(".git")).unwrap();
        std::fs::write(docs.join("a.txt"), "O orçamento da OBRA \"nova\" ficou pronto").unwrap();
        std::fs::write(docs.join("sub").join("b.md"), "outra coisa").unwrap();
        std::fs::write(docs.join(".git").join("c.txt"), "orçamento").unwrap();
        std::fs::write(docs.join("bin.dat"), [0, 1, 2, 3]).unwrap();
        let c = open(&base.join("i.db")).unwrap();
        let root = docs.to_string_lossy().into_owned();
        let run = |p: &Path| {
            let mut read = 0;
            assert!(sync(&c, &root, p, &|| true, &mut |_, n| read = n).unwrap());
            read
        };
        let names = |q: &str| find_in(&c, q, |_| true, 10).unwrap().0.into_iter().map(|(h, _)| h.name).collect::<Vec<_>>();
        assert_eq!(run(&docs), 3);
        assert_eq!(run(&docs), 0); // nada mudou: não relê
        assert_eq!(names("orcam"), ["a.txt"]); // pedaço, sem acento, e o .git fica fora
        assert_eq!(names("obra \"nova\""), ["a.txt"]);
        assert!(find_in(&c, "obra", |_| true, 10).unwrap().0[0].1.contains("orçamento da OBRA"));
        assert_eq!(find_in(&c, "obra", |h| h.name == "x", 10).unwrap().1, 0);
        // só o que mudou
        std::fs::write(docs.join("sub").join("b.md"), "agora fala de aluguel").unwrap();
        assert_eq!(run(&docs.join("sub").join("b.md")), 1);
        assert_eq!((names("aluguel"), names("outra")), (vec!["b.md".to_string()], vec![]));
        std::fs::write(docs.join(".git").join("d.txt"), "aluguel").unwrap();
        run(&docs.join(".git").join("d.txt"));
        assert_eq!(names("aluguel"), ["b.md"]);
        std::fs::remove_dir_all(docs.join("sub")).unwrap();
        run(&docs.join("sub"));
        assert!(names("aluguel").is_empty());
        // disco fora do ar: o índice fica como estava
        std::fs::rename(&docs, base.join("fora")).unwrap();
        assert!(!sync(&c, &root, &docs, &|| true, &mut |_, _| {}).unwrap());
        assert_eq!(c.query_row("SELECT count(*) FROM files", [], |r| r.get::<_, i64>(0)).unwrap(), 2);
        drop(c);
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn lista_de_pastas() {
        let base = std::env::temp_dir().join(format!("jupter-pastas-{}", std::process::id()));
        std::fs::create_dir_all(base.join("a").join("b")).unwrap();
        let c = open(&base.join("i.db")).unwrap();
        let p = |s: &str| base.join(s).to_string_lossy().into_owned();
        change(&c, &p("a\\b"), true).unwrap();
        change(&c, &p("a"), true).unwrap(); // engole a de dentro
        assert_eq!(folders(&c).unwrap(), [p("a")]);
        assert!(change(&c, &p("a\\b"), true).unwrap_err().contains("dentro de"));
        assert!(change(&c, &p("nada"), true).is_err());
        change(&c, &p("a"), false).unwrap();
        assert!(folders(&c).unwrap().is_empty());
        assert!(is_in(r"C:\ab\x", r"C:\ab") && !is_in(r"C:\abc", r"C:\ab") && is_in(r"D:\x", r"D:\"));
        drop(c);
        std::fs::remove_dir_all(&base).unwrap();
    }
}
