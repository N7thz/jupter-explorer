use notify::{
    EventKind, RecommendedWatcher, RecursiveMode, Watcher,
    event::{ModifyKind, RenameMode},
};
use serde::Serialize;
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
        mpsc::{self, RecvTimeoutError},
    },
    thread,
    time::Duration,
};
use tauri::{AppHandle, Emitter, State, Window};

const DEBOUNCE: Duration = Duration::from_millis(150);
// renomear a própria pasta ou retirar o pendrive pode não gerar evento nenhum
const POLL: Duration = Duration::from_secs(1);

/// Um watcher por janela (cada uma mostra a sua pasta).
#[derive(Default)]
pub struct WatchState {
    /// rótulo da janela → número do último pedido dela (só ele pode instalar) e o watcher
    current: Mutex<HashMap<String, (u64, Option<RecommendedWatcher>)>>,
    generation: AtomicU64,
}

impl WatchState {
    /// janela fechada: para de observar a pasta dela
    pub fn forget(&self, label: &str) {
        let slot = format!("{label}#");
        self.current.lock().unwrap_or_else(|e| e.into_inner()).retain(|k, _| k != label && !k.starts_with(&slot));
    }
}

#[derive(Serialize, Clone)]
struct DirChange {
    dir: String,
}

/// Item renomeado (ou movido dentro da pasta) por fora do app: a etiqueta vai junto.
#[derive(Serialize, Clone)]
struct Renamed {
    from: String,
    to: String,
}

// assíncrono para pasta de rede lenta não travar a janela; a geração garante que a última pasta pedida é a que fica
#[tauri::command]
pub async fn watch_dir(path: String, slot: Option<String>, app: AppHandle, window: Window, state: State<'_, WatchState>) -> Result<(), String> {
    let gen_ = state.generation.fetch_add(1, Ordering::SeqCst) + 1;
    let label = key(&window, slot);
    // solta o anterior já, para não notificar a pasta velha enquanto a nova abre
    state.current.lock().unwrap_or_else(|e| e.into_inner()).insert(label.clone(), (gen_, None));
    let dir = path.clone();
    let app2 = app.clone();
    let watcher = tauri::async_runtime::spawn_blocking(move || {
        watch(
            &path,
            move |event| {
                let _ = app.emit(event, DirChange { dir: dir.clone() });
            },
            move |from, to| {
                let _ = app2.emit("item-renamed", Renamed { from, to });
            },
        )
    })
    .await
    .map_err(|e| format!("Falha ao observar a pasta: {e}"))??;
    // checa e instala sob o mesmo lock: um pedido mais novo ou unwatch_dir já passou na frente
    let mut current = state.current.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(slot) = current.get_mut(&label).filter(|s| s.0 == gen_) {
        slot.1 = Some(watcher);
    }
    Ok(())
}

#[tauri::command]
pub fn unwatch_dir(slot: Option<String>, window: Window, state: State<WatchState>) {
    state.current.lock().unwrap_or_else(|e| e.into_inner()).remove(&key(&window, slot));
}

/// um observador por janela e slot (o segundo painel usa o slot "2")
fn key(window: &Window, slot: Option<String>) -> String {
    match slot {
        Some(s) => format!("{}#{s}", window.label()),
        None => window.label().to_string(),
    }
}

/// Observa só o 1º nível; para quando o watcher devolvido é solto ou a pasta some.
/// `renamed(de, para)`: no Windows o nome antigo e o novo chegam em dois eventos seguidos (From, To).
fn watch(
    path: &str,
    notify: impl Fn(&'static str) + Send + 'static,
    renamed: impl Fn(String, String) + Send + 'static,
) -> Result<RecommendedWatcher, String> {
    let fail = |e: notify::Error| format!("Não foi possível observar {path}: {e}");
    let (tx, rx) = mpsc::channel();
    let mut from: Option<PathBuf> = None;
    // evento ou erro, tanto faz: a interface relista a pasta
    let mut watcher = notify::recommended_watcher(move |r: notify::Result<notify::Event>| {
        if let Ok(e) = &r {
            let s = |p: &PathBuf| p.to_string_lossy().into_owned();
            match (e.kind, e.paths.as_slice()) {
                (EventKind::Modify(ModifyKind::Name(RenameMode::From)), [f]) => from = Some(f.clone()),
                (EventKind::Modify(ModifyKind::Name(RenameMode::To)), [t]) => {
                    if let Some(f) = from.take() {
                        renamed(s(&f), s(t));
                    }
                }
                (EventKind::Modify(ModifyKind::Name(RenameMode::Both)), [f, t]) => renamed(s(f), s(t)),
                _ => {}
            }
        }
        let _ = tx.send(());
    })
    .map_err(fail)?;
    let dir = PathBuf::from(path);
    watcher.watch(&dir, RecursiveMode::NonRecursive).map_err(fail)?;
    thread::spawn(move || {
        loop {
            let changed = match rx.recv_timeout(POLL) {
                Ok(()) => {
                    // janela fixa: escrita contínua não adia o aviso para sempre
                    thread::sleep(DEBOUNCE);
                    while rx.try_recv().is_ok() {}
                    true
                }
                Err(RecvTimeoutError::Timeout) => false,
                Err(RecvTimeoutError::Disconnected) => break,
            };
            if !dir.is_dir() {
                notify("dir-gone");
                break;
            }
            if changed {
                notify("dir-changed");
            }
        }
    });
    Ok(watcher)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn avisa_mudanca_e_pasta_sumida() {
        let tmp = std::env::temp_dir().join(format!("jupter-watch-{}", std::process::id()));
        for rename in [false, true] {
            fs::create_dir_all(&tmp).unwrap();
            let (tx, rx) = mpsc::channel();
            let _watcher = watch(
                tmp.to_str().unwrap(),
                move |e| {
                    let _ = tx.send(e);
                },
                |_, _| {},
            )
            .unwrap();
            let next = || rx.recv_timeout(Duration::from_secs(5)).unwrap();

            fs::write(tmp.join("a.txt"), b"1").unwrap();
            assert_eq!(next(), "dir-changed");

            let moved = tmp.with_extension("movida");
            if rename {
                fs::rename(&tmp, &moved).unwrap();
            } else {
                fs::remove_dir_all(&tmp).unwrap();
            }
            while next() != "dir-gone" {}
            let _ = fs::remove_dir_all(&moved);
        }
        assert!(watch(tmp.to_str().unwrap(), |_| {}, |_, _| {}).is_err());
    }

    #[test]
    fn avisa_renomear_com_nome_antigo_e_novo() {
        let tmp = std::env::temp_dir().join(format!("jupter-watch-ren-{}", std::process::id()));
        fs::create_dir_all(&tmp).unwrap();
        fs::write(tmp.join("velho.txt"), b"1").unwrap();
        let (tx, rx) = mpsc::channel();
        let _watcher = watch(tmp.to_str().unwrap(), |_| {}, move |f, t| {
            let _ = tx.send((f, t));
        })
        .unwrap();
        fs::rename(tmp.join("velho.txt"), tmp.join("novo.txt")).unwrap();
        let (f, t) = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(f.ends_with("velho.txt") && t.ends_with("novo.txt"), "{f} -> {t}");
        let _ = fs::remove_dir_all(&tmp);
    }
}
