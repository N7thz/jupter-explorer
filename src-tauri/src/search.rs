//! Busca em todos os discos: pelo serviço `jupter-indexer` (MFT + journal) nos discos que ele
//! cobre e por índice local (varredura em segundo plano, salvo em disco) nos outros.

use jupter_index::{DriveState, Hit, Index, LIMIT, Request, SearchResult, current_user_sid, merge, search as find, service};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Serialize, Clone, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DriveIndex {
    root: String,
    state: String,
    entries: usize,
    source: &'static str,
    progress: Option<f64>,
}

#[derive(Serialize, Clone, PartialEq, Debug, Default)]
pub struct IndexStatus {
    service: &'static str,
    drives: Vec<DriveIndex>,
}

struct Local {
    root: String,
    index: RwLock<Option<Arc<Index>>>,
    /// itens vistos na varredura em curso
    scanned: AtomicUsize,
    cancel: AtomicBool,
}

#[derive(Default)]
pub struct SearchState {
    local: Mutex<Vec<Arc<Local>>>,
    /// discos que o serviço já tem prontos (busca vai para ele)
    service_ready: Mutex<Vec<String>>,
    last: Mutex<IndexStatus>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchOpts {
    query: String,
    limit: Option<usize>,
    #[serde(default)]
    exts: Vec<String>,
    #[serde(default)]
    drives: Vec<String>,
    min_size: Option<u64>,
    max_size: Option<u64>,
    /// ms desde epoch
    modified_after: Option<i64>,
}

/// Quantos nomes são examinados quando há filtro de tamanho ou data.
const CANDIDATES: usize = 5000;

impl SearchOpts {
    fn filtered(&self) -> bool {
        self.min_size.is_some() || self.max_size.is_some() || self.modified_after.is_some()
    }

    /// Item sem o metadado pedido (pasta não tem tamanho) fica de fora.
    fn keeps(&self, h: &Hit) -> bool {
        self.min_size.is_none_or(|min| h.size.is_some_and(|s| s >= min))
            && self.max_size.is_none_or(|max| h.size.is_some_and(|s| s <= max))
            && self.modified_after.is_none_or(|t| h.modified.is_some_and(|m| m >= t))
    }
}

#[derive(Serialize)]
pub struct SearchResponse {
    #[serde(flatten)]
    result: SearchResult,
    /// há mais nomes que casam do que os examinados pelo filtro
    partial: bool,
}

/// Inicia o acompanhamento: a cada segundo vê o serviço, liga/desliga índices locais e avisa a tela.
pub fn start(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let st = app.state::<SearchState>();
        loop {
            let status = refresh(&st);
            let mut last = st.last.lock().unwrap();
            if *last != status {
                let _ = app.emit("index-status", &status);
                *last = status;
            }
            drop(last);
            std::thread::sleep(Duration::from_secs(1));
        }
    });
}

fn service_drives(svc: &str) -> Vec<DriveState> {
    if svc != "running" {
        return vec![];
    }
    service::query(&Request { status: true, ..Default::default() })
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn refresh(st: &SearchState) -> IndexStatus {
    let svc = service::state();
    let remote = service_drives(svc);
    let on_service = |root: &str, want: &[&str]| remote.iter().any(|d| d.root == root && want.contains(&d.state.as_str()));
    *st.service_ready.lock().unwrap() = remote.iter().filter(|d| d.state == "ready").map(|d| d.root.clone()).collect();

    let mut local = st.local.lock().unwrap();
    let mut drives = Vec::new();
    for (root, _) in service::fixed_drives() {
        if on_service(&root, &["ready"]) {
            // o serviço cobre: libera a memória do índice local
            local.retain(|l| {
                let keep = l.root != root;
                if !keep {
                    l.cancel.store(true, Ordering::SeqCst);
                }
                keep
            });
        } else if !on_service(&root, &["indexing"]) && !local.iter().any(|l| l.root == root) {
            local.push(scan(&root));
        }
        // pronto no serviço > índice local (mesmo antigo) > serviço ainda indexando
        let d = remote.iter().find(|d| d.root == root && d.state != "unavailable");
        let l = local.iter().find(|l| l.root == root);
        drives.push(match (d, l) {
            (Some(d), l) if d.state == "ready" || l.is_none() => {
                DriveIndex { root, state: d.state.clone(), entries: d.entries, source: "service", progress: None }
            }
            (_, Some(l)) => {
                let ix = l.index.read().unwrap();
                DriveIndex {
                    root,
                    state: if ix.is_none() { "indexing" } else { "ready" }.into(),
                    entries: ix.as_ref().map_or(l.scanned.load(Ordering::SeqCst), |ix| ix.len()),
                    source: "scan",
                    // shortcut: sem total conhecido na varredura, a tela mostra só a contagem
                    progress: None,
                }
            }
            _ => DriveIndex { root, state: "unavailable".into(), entries: 0, source: "scan", progress: None },
        });
    }
    IndexStatus { service: svc, drives }
}

/// Índice local de um disco: carrega o salvo na hora e refaz a varredura em segundo plano.
fn scan(root: &str) -> Arc<Local> {
    let file = service::index_file(root);
    let saved = Index::load(&file).ok().filter(|ix| ix.root == root).map(Arc::new);
    let l = Arc::new(Local {
        root: root.to_string(),
        index: RwLock::new(saved),
        scanned: AtomicUsize::new(0),
        cancel: AtomicBool::new(false),
    });
    let me = l.clone();
    // shortcut: varre de novo só a cada abertura do app; observar mudanças (notify) no disco todo se o serviço não for usado
    std::thread::spawn(move || {
        let fresh = Index::build_from_scan(&me.root, |p| {
            me.scanned.store(p.len(), Ordering::SeqCst);
            !me.cancel.load(Ordering::SeqCst)
        });
        // varredura vazia (disco sumiu no meio) não substitui o índice salvo
        if let Some(ix) = fresh.filter(|ix| !ix.is_empty()) {
            let _ = ix.save(&file);
            *me.index.write().unwrap() = Some(Arc::new(ix));
        }
    });
    l
}

#[tauri::command]
pub async fn search(opts: SearchOpts, state: State<'_, SearchState>) -> Result<SearchResponse, String> {
    let wanted = |root: &str| opts.drives.is_empty() || opts.drives.iter().any(|d| d.eq_ignore_ascii_case(root));
    let locals: Vec<Arc<Index>> = state
        .local
        .lock()
        .unwrap()
        .iter()
        .filter(|l| wanted(&l.root))
        .filter_map(|l| l.index.read().unwrap().clone())
        .collect();
    let remote: Vec<String> = state.service_ready.lock().unwrap().iter().filter(|r| wanted(r)).cloned().collect();
    tauri::async_runtime::spawn_blocking(move || {
        let refs: Vec<&Index> = locals.iter().map(Arc::as_ref).collect();
        let limit = opts.limit.unwrap_or(LIMIT);
        // o índice não guarda tamanho nem data: com filtro, pega mais candidatos e filtra depois de ler o disco
        let take = if opts.filtered() { CANDIDATES } else { limit };
        let mut results = vec![find(&refs, &opts.query, Some(take), &opts.exts)];
        if !remote.is_empty() {
            let req = Request { q: opts.query.clone(), limit: Some(take), exts: opts.exts.clone(), drives: remote, status: false };
            let res = service::query(&req)
                .map_err(|e| e.to_string())
                .and_then(|b| serde_json::from_slice::<SearchResult>(&b).map_err(|e| e.to_string()));
            match res {
                Ok(r) => results.push(r),
                Err(e) if locals.is_empty() => return Err(format!("O serviço de busca não respondeu: {e}")),
                Err(_) => {} // fica com os discos locais; o acompanhamento volta a varrer se o serviço sumiu
            }
        }
        let mut r = merge(results, &opts.query, Some(take));
        // shortcut: um metadata por candidato, em série; guardar tamanho/data no índice se ficar lento
        for h in &mut r.hits {
            if let Ok(m) = std::fs::symlink_metadata(&h.path) {
                h.size = (!m.is_dir()).then(|| m.len());
                h.modified = m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis() as i64);
            }
        }
        let mut partial = false;
        if opts.filtered() {
            partial = r.total > r.hits.len();
            r.hits.retain(|h| opts.keeps(h));
            r.total = r.hits.len();
            r.hits.truncate(limit);
        }
        Ok(SearchResponse { result: r, partial })
    })
    .await
    .map_err(|e| format!("Falha na busca: {e}"))?
}

#[tauri::command]
pub fn index_status(state: State<'_, SearchState>) -> IndexStatus {
    refresh(&state)
}

#[tauri::command]
pub async fn install_service() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(|| {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?.with_file_name("jupter-indexer.exe");
        if !exe.exists() {
            return Err(format!("Não encontrei o serviço de busca em {}.", exe.display()));
        }
        let sid = current_user_sid().map_err(|e| format!("Não foi possível identificar o usuário: {e}"))?;
        // o serviço roda como SYSTEM: em pasta que o usuário pode gravar, trocar o exe daria SYSTEM a qualquer programa
        let pf = std::env::var("ProgramFiles").unwrap_or_else(|_| r"C:\Program Files".into()).to_lowercase();
        if !cfg!(debug_assertions) && !exe.to_string_lossy().to_lowercase().starts_with(&pf) {
            return Err("A busca instantânea só pode ser ativada com o app instalado em Arquivos de Programas.".into());
        }
        service::run_elevated(&exe, &format!("install --user {sid}"))
    })
    .await
    .map_err(|e| format!("Falha ao ativar a busca: {e}"))?
}

#[tauri::command]
pub async fn reveal_in_explorer(path: String) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    if !std::path::Path::new(&path).exists() {
        return Err(format!("O item não existe mais: {path}"));
    }
    // aspas no caminho não existem no Windows; raw_arg mantém o formato que o Explorer espera
    std::process::Command::new("explorer.exe")
        .raw_arg(format!("/select,\"{path}\""))
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Não foi possível abrir o Explorer: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filtra_por_tamanho_e_data() {
        let o: SearchOpts = serde_json::from_str(r#"{"query":"a","minSize":10,"maxSize":20,"modifiedAfter":100}"#).unwrap();
        let hit = |size, modified| Hit { path: String::new(), name: String::new(), is_dir: false, size, modified };
        assert!(o.filtered() && o.keeps(&hit(Some(10), Some(100))) && o.keeps(&hit(Some(20), Some(101))));
        assert!(!o.keeps(&hit(Some(9), Some(100))) && !o.keeps(&hit(Some(21), Some(100))));
        assert!(!o.keeps(&hit(None, Some(100))) && !o.keeps(&hit(Some(15), Some(99))));
    }
}
