//! Busca em todos os discos: pelo serviço `jupter-indexer` (MFT + journal) nos discos que ele
//! cobre e por índice local (varredura em segundo plano, salvo em disco) nos outros.

use jupter_index::{DriveState, Hit, Index, LIMIT, Request, SearchResult, current_user_sid, merge, search as find, service};
use serde::{Deserialize, Serialize};
use notify::{RecursiveMode, Watcher};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, RwLock, mpsc};
use std::time::{Duration, Instant, UNIX_EPOCH};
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
    /// texto que o arquivo precisa conter (sem diferenciar maiúsculas nem acentos)
    content: Option<String>,
}

/// Quantos nomes são examinados quando há filtro de tamanho ou data.
const CANDIDATES: usize = 5000;

impl SearchOpts {
    fn filtered(&self) -> bool {
        self.min_size.is_some() || self.max_size.is_some() || self.modified_after.is_some() || self.content.is_some()
    }

    /// Casa com o nome como o índice de nomes: todos os termos, e termo com "\\" vale no caminho.
    fn names(&self, h: &Hit, terms: &[String]) -> bool {
        let (name, path) = (fold(&h.name), fold(&h.path));
        terms.iter().all(|t| if t.contains('\\') { path.contains(t) } else { name.contains(t) })
            && (self.exts.is_empty() || name.rsplit_once('.').is_some_and(|(_, e)| self.exts.iter().any(|x| x == e)))
    }

    /// Item sem o metadado pedido (pasta não tem tamanho) fica de fora.
    fn keeps(&self, h: &Hit) -> bool {
        self.min_size.is_none_or(|min| h.size.is_some_and(|s| s >= min))
            && self.max_size.is_none_or(|max| h.size.is_some_and(|s| s <= max))
            && self.modified_after.is_none_or(|t| h.modified.is_some_and(|m| m >= t))
    }
}

fn wanted_drive(drives: &[String], path: &str) -> bool {
    drives.is_empty() || drives.iter().any(|d| path.get(..d.len()).is_some_and(|p| p.eq_ignore_ascii_case(d)))
}

/// Cada busca ganha um número; a leitura de conteúdo de uma busca anterior para quando chega outra.
static GEN: AtomicU64 = AtomicU64::new(0);
/// Arquivo maior que isto não é lido na busca por conteúdo.
const CONTENT_MAX: u64 = 16 << 20;
/// Tempo em que uma busca ainda começa a ler PDFs escaneados novos.
const OCR_FOR: Duration = Duration::from_secs(15);

/// Minúsculas e sem acento, como a busca por nome.
pub(crate) fn fold(s: &str) -> String {
    s.chars()
        .flat_map(char::to_lowercase)
        .map(|c| match c {
            'á' | 'à' | 'â' | 'ã' | 'ä' => 'a',
            'é' | 'è' | 'ê' | 'ë' => 'e',
            'í' | 'ì' | 'î' | 'ï' => 'i',
            'ó' | 'ò' | 'ô' | 'õ' | 'ö' => 'o',
            'ú' | 'ù' | 'û' | 'ü' => 'u',
            'ç' => 'c',
            c => c,
        })
        .collect()
}

/// Texto de um XML de Office/OpenDocument: tags viram espaço, fim de parágrafo vira quebra.
fn xml_text(xml: &str) -> String {
    let xml = xml.replace("</w:p>", "\n").replace("</a:p>", "\n").replace("</text:p>", "\n");
    let mut out = String::with_capacity(xml.len() / 2);
    let mut tag = false;
    for c in xml.chars() {
        match c {
            '<' => tag = true,
            '>' => tag = false,
            c if !tag => out.push(c),
            _ => {}
        }
    }
    out.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&")
}

/// Junta os XMLs do zip cujo nome casa com `want` (Word: o documento; PowerPoint: os slides).
fn zip_text(b: &[u8], want: impl Fn(&str) -> bool) -> Option<String> {
    let mut z = zip::ZipArchive::new(std::io::Cursor::new(b)).ok()?;
    let mut names: Vec<String> = z.file_names().filter_map(|n| n.ok()).filter(|n| want(n)).map(|n| n.into_owned()).collect();
    names.sort_by_key(|n| (n.len(), n.clone())); // slide2 antes de slide10
    let mut out = String::new();
    for n in names {
        let mut xml = String::new();
        std::io::Read::read_to_string(&mut z.by_name(&n).ok()?, &mut xml).ok()?;
        out.push_str(&xml_text(&xml));
        out.push('\n');
    }
    Some(out)
}

/// Texto das células de todas as abas (xlsx, xlsm, xlsb e xls).
fn sheet_text(b: &[u8]) -> Option<String> {
    use calamine::{Data, Reader};
    let mut book = calamine::open_workbook_auto_from_rs(std::io::Cursor::new(b)).ok()?;
    let mut out = String::new();
    for (_, range) in book.worksheets() {
        for row in range.rows() {
            for c in row.iter().filter(|c| !matches!(c, Data::Empty)) {
                out.push_str(&c.to_string());
                out.push(' ');
            }
            out.push('\n');
        }
    }
    Some(out)
}

/// Texto do arquivo: texto puro (UTF-8 ou UTF-16 com BOM), PDF, Word, Excel, PowerPoint e OpenDocument.
/// PDF sem texto (escaneado) e imagem passam por `ocr`, que recebe se é imagem.
pub(crate) fn text_of(h: &Hit, ocr: impl Fn(&[u8], bool) -> Option<String>) -> Option<String> {
    if h.is_dir || h.size.is_none_or(|s| s > CONTENT_MAX) {
        return None;
    }
    let b = std::fs::read(&h.path).ok()?;
    let ext = h.name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    match ext.as_str() {
        "docx" | "docm" => zip_text(&b, |n| n == "word/document.xml"),
        "pptx" => zip_text(&b, |n| n.starts_with("ppt/slides/slide") && n.ends_with(".xml")),
        "odt" | "odp" | "ods" => zip_text(&b, |n| n == "content.xml"),
        "xlsx" | "xlsm" | "xlsb" | "xls" => std::panic::catch_unwind(|| sheet_text(&b)).ok().flatten(),
        // .doc que na verdade é RTF ou HTML segue como texto puro
        "doc" if b.starts_with(&[0xD0, 0xCF, 0x11, 0xE0]) => crate::doctext::doc_text(&b),
        // lopdf pode entrar em pânico com PDF quebrado: vira "sem texto"
        "pdf" => std::panic::catch_unwind(|| {
            let d = lopdf::Document::load_mem(&b).ok()?;
            let pages: Vec<u32> = d.get_pages().keys().copied().collect();
            d.extract_text(&pages).ok()
        })
        .ok()
        .flatten()
        .filter(|t| t.chars().any(char::is_alphanumeric))
        .or_else(|| ocr(&b, false)),
        e if crate::doctext::IMAGES.contains(&e) => ocr(&b, true),
        _ => {
            if let Some(u) = b.strip_prefix(&[0xFF, 0xFE]) {
                Some(String::from_utf16_lossy(&u.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect::<Vec<_>>()))
            } else if b[..b.len().min(8192)].contains(&0) {
                None // binário
            } else {
                Some(String::from_utf8_lossy(&b).into_owned())
            }
        }
    }
}

/// Trecho de ~40 caracteres de cada lado de onde `needle` (já passado por `fold`) aparece; None se não aparece.
pub(crate) fn snippet(text: &str, needle: &str) -> Option<String> {
    let orig: Vec<char> = text.chars().collect();
    let folded: Vec<char> = fold(text).chars().collect();
    let n: Vec<char> = needle.chars().collect();
    let at = folded.windows(n.len().max(1)).position(|w| w == n.as_slice())?;
    // fold costuma manter a contagem de letras; se não manteve, o trecho sai do texto dobrado
    let src = if folded.len() == orig.len() { &orig } else { &folded };
    let (a, z) = (at.saturating_sub(40), (at + n.len() + 40).min(src.len()));
    let mid: String = src[a..z].iter().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ");
    Some(format!("{}{mid}{}", if a > 0 { "…" } else { "" }, if z < src.len() { "…" } else { "" }))
}

/// Lê os candidatos em paralelo e devolve os que contêm o texto, com o trecho; None se outra busca começou no meio.
/// Passado `ocr_for`, nenhum PDF escaneado novo começa: o segundo valor diz quantos ficaram sem ler.
fn with_text(hits: Vec<Hit>, needle: &str, ticket: u64, ocr_for: Duration) -> Option<(Vec<(Hit, String)>, usize)> {
    let started = Instant::now();
    let unread = AtomicUsize::new(0);
    let current = || GEN.load(Ordering::Relaxed) == ticket;
    let needle = fold(needle.trim());
    let found: Vec<Mutex<Option<String>>> = hits.iter().map(|_| Mutex::new(None)).collect();
    let next = AtomicUsize::new(0);
    let threads = std::thread::available_parallelism().map_or(4, |n| n.get()).min(8);
    std::thread::scope(|s| {
        for _ in 0..threads {
            s.spawn(|| loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                if i >= hits.len() || !current() {
                    break;
                }
                let ocr = |b: &[u8], image: bool| {
                    let path = &hits[i].path;
                    crate::doctext::ocr_cached(path).or_else(|| {
                        // imagem é lida pelo índice de conteúdo ou em itens escolhidos a dedo: aqui atrasaria qualquer pasta de fotos
                        if image && ocr_for != Duration::MAX {
                            return None;
                        }
                        if started.elapsed() >= ocr_for {
                            unread.fetch_add(1, Ordering::Relaxed);
                            return None;
                        }
                        crate::doctext::ocr_file(path, b, image, current)
                    })
                };
                if let Some(sn) = text_of(&hits[i], ocr).and_then(|t| snippet(&t, &needle)) {
                    *found[i].lock().unwrap() = Some(sn);
                }
            });
        }
    });
    current().then(|| {
        let found = hits.into_iter().zip(found).filter_map(|(h, f)| f.into_inner().unwrap().map(|s| (h, s))).collect();
        (found, unread.into_inner())
    })
}

/// Dos caminhos dados (itens de etiqueta), os que contêm o texto, com o trecho.
#[tauri::command]
pub async fn content_matches(paths: Vec<String>, needle: String) -> Result<std::collections::HashMap<String, String>, String> {
    let ticket = GEN.fetch_add(1, Ordering::Relaxed) + 1;
    tauri::async_runtime::spawn_blocking(move || {
        let hits = paths
            .into_iter()
            .filter_map(|p| {
                let m = std::fs::metadata(&p).ok()?;
                let name = p.rsplit(['\\', '/']).next().unwrap_or(&p).to_string();
                Some(Hit { path: p, name, is_dir: m.is_dir(), size: Some(m.len()), modified: None })
            })
            .collect();
        // itens escolhidos a dedo: lê todos, sem limite de tempo para o OCR
        with_text(hits, &needle, ticket, Duration::MAX).map(|(v, _)| v.into_iter().map(|(h, s)| (h.path, s)).collect()).ok_or_else(|| "Busca substituída por outra.".to_string())
    })
    .await
    .map_err(|e| format!("Falha na busca: {e}"))?
}

#[derive(Serialize)]
pub struct SearchResponse {
    #[serde(flatten)]
    result: SearchResult,
    /// há mais nomes que casam do que os examinados pelo filtro
    partial: bool,
    /// PDFs escaneados que ficaram sem ler: o OCR passou do tempo (repetir a busca continua de onde parou)
    unread: usize,
    /// com `conteúdo:`: caminho → trecho onde o texto aparece
    #[serde(skip_serializing_if = "std::collections::HashMap::is_empty")]
    snippets: std::collections::HashMap<String, String>,
}

impl SearchResponse {
    pub fn hits(&self) -> &[Hit] {
        &self.result.hits
    }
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

/// Índice local de um disco: carrega o salvo na hora, refaz a varredura em segundo plano e depois acompanha o disco.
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
    std::thread::spawn(move || keep_fresh(&me, &file));
    l
}

/// Mínimo entre duas varreduras do mesmo disco.
const RESCAN_MIN: Duration = Duration::from_secs(300);

fn keep_fresh(me: &Local, file: &std::path::Path) {
    loop {
        // o watcher abre antes da varredura: o que mudar durante ela fica na fila e é aplicado depois (aplicar de novo é inofensivo)
        let (tx, rx) = mpsc::channel();
        let watcher = notify::recommended_watcher(tx)
            .and_then(|mut w| w.watch(std::path::Path::new(&me.root), RecursiveMode::Recursive).map(|_| w))
            .ok();
        let started = Instant::now();
        let fresh = Index::build_from_scan(&me.root, |p| {
            me.scanned.store(p.len(), Ordering::SeqCst);
            !me.cancel.load(Ordering::SeqCst)
        });
        // varredura vazia (disco sumiu no meio) não substitui o índice salvo
        let Some(ix) = fresh.filter(|ix| !ix.is_empty()) else { return };
        let _ = ix.save(file);
        *me.index.write().unwrap() = Some(Arc::new(ix));
        // sem watcher (disco sem permissão, etc.) fica como antes: índice refeito só ao abrir o app
        let Some(_watcher) = watcher else { return };
        if !follow(me, &rx, started) {
            return;
        }
    }
}

/// Aplica as mudanças do disco a cada ~1 s. Devolve `true` quando é hora de varrer de novo, `false` se foi cancelado.
fn follow(me: &Local, rx: &mpsc::Receiver<notify::Result<notify::Event>>, started: Instant) -> bool {
    use notify::{EventKind, event::ModifyKind, event::RenameMode};
    let ignore = service::index_dir().to_string_lossy().to_lowercase();
    let mut rescan = false;
    loop {
        std::thread::sleep(Duration::from_secs(1));
        if me.cancel.load(Ordering::SeqCst) {
            return false;
        }
        // (caminho, é pasta, apagado)
        let mut changes: Vec<(std::path::PathBuf, bool, bool)> = Vec::new();
        while let Ok(ev) = rx.try_recv() {
            // erro do watcher (estouro do buffer, disco removido): os eventos perdidos só voltam com nova varredura
            let Ok(ev) = ev else {
                rescan = true;
                continue;
            };
            let deleted = match ev.kind {
                EventKind::Create(_) | EventKind::Modify(ModifyKind::Name(RenameMode::To)) => false,
                EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(RenameMode::From)) => true,
                _ => continue, // Modify(Name(Both/Any)) não ocorre no Windows; conteúdo alterado não muda o nome
            };
            for p in ev.paths {
                if p.to_string_lossy().to_lowercase().starts_with(&ignore) {
                    continue;
                }
                let is_dir = !deleted && std::fs::symlink_metadata(&p).is_ok_and(|m| m.is_dir());
                if matches!(ev.kind, EventKind::Modify(_)) && is_dir {
                    // pasta renomeada ou movida para cá: os caminhos dos filhos mudaram
                    rescan = true;
                }
                // criado e já apagado de novo: nada a indexar
                if !deleted && std::fs::symlink_metadata(&p).is_err() {
                    continue;
                }
                changes.push((p, is_dir, deleted));
            }
        }
        if !changes.is_empty() {
            let mut slot = me.index.write().unwrap();
            if let Some(arc) = slot.as_mut().filter(|a| a.is_live()) {
                let ix = Arc::make_mut(arc);
                for (p, is_dir, deleted) in &changes {
                    ix.apply_path(p, *is_dir, *deleted);
                }
                if ix.wasteful() {
                    ix.compact();
                }
            }
        }
        if rescan && started.elapsed() >= RESCAN_MIN {
            return true;
        }
    }
}

#[tauri::command]
pub async fn search(opts: SearchOpts, state: State<'_, SearchState>) -> Result<SearchResponse, String> {
    let ticket = GEN.fetch_add(1, Ordering::Relaxed) + 1;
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
        // só `conteúdo:`, sem nome: responde o índice de conteúdo
        let named = !opts.query.trim().is_empty();
        let mut results = if named { vec![find(&refs, &opts.query, Some(take), &opts.exts)] } else { vec![] };
        if named && !remote.is_empty() {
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
        let before = r.hits.len();
        // shortcut: um metadata por candidato, em série; guardar tamanho/data no índice se ficar lento
        // item que não existe mais (índice atrasado, filhos de pasta apagada) sai do resultado
        r.hits.retain_mut(|h| match std::fs::symlink_metadata(&h.path) {
            Ok(m) => {
                h.size = (!m.is_dir()).then(|| m.len());
                h.modified = m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis() as i64);
                true
            }
            Err(e) => e.kind() != std::io::ErrorKind::NotFound,
        });
        r.total = r.total.saturating_sub(before - r.hits.len());
        let mut partial = false;
        let mut unread = 0;
        let mut more = 0;
        let mut snippets = std::collections::HashMap::new();
        if opts.filtered() {
            partial = r.total > r.hits.len();
            r.hits.retain(|h| opts.keeps(h));
            if let Some(c) = opts.content.as_deref().filter(|c| !c.trim().is_empty()) {
                // pastas do índice de conteúdo respondem por ele; o resto é lido na hora
                let terms: Vec<String> = fold(&opts.query).split_whitespace().map(String::from).collect();
                let (known, all) = if crate::content::can(c) {
                    crate::content::find(c, |h| opts.names(h, &terms) && opts.keeps(h) && wanted_drive(&opts.drives, &h.path), take)?
                } else {
                    (vec![], 0)
                };
                let seen: std::collections::HashSet<&str> = known.iter().map(|(h, _)| h.path.as_str()).collect();
                r.hits.retain(|h| !seen.contains(h.path.as_str()) && !(crate::content::can(c) && crate::content::covers(&h.path)));
                let (found, left) = with_text(std::mem::take(&mut r.hits), c, ticket, OCR_FOR).ok_or("Busca substituída por outra.")?;
                unread = left;
                more = all - known.len();
                (r.hits, snippets) = known.into_iter().chain(found).map(|(h, s)| (h.clone(), (h.path, s))).unzip();
            }
            r.total = r.hits.len() + more;
            r.hits.truncate(limit);
        }
        Ok(SearchResponse { result: r, partial, unread, snippets })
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
    fn acha_texto_dentro_do_arquivo() {
        let dir = std::env::temp_dir().join(format!("jupter-conteudo-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let hit = |name: &str, bytes: &[u8]| {
            let p = dir.join(name);
            std::fs::write(&p, bytes).unwrap();
            Hit { path: p.to_string_lossy().into(), name: name.into(), is_dir: false, size: Some(bytes.len() as u64), modified: None }
        };
        let utf16: Vec<u8> = [0xFF, 0xFE].into_iter().chain("Relatório Anual".encode_utf16().flat_map(u16::to_le_bytes)).collect();
        let hits = vec![
            hit("a.txt", "a senha é Ação".as_bytes()),
            hit("b.txt", b"nada aqui"),
            hit("c.bin", b"acao\0\0binario"),
            hit("d.txt", &utf16),
        ];
        let ticket = GEN.fetch_add(1, Ordering::Relaxed) + 1;
        let names = |n: &str| with_text(hits.clone(), n, ticket, OCR_FOR).unwrap().0.into_iter().map(|(h, _)| h.name).collect::<Vec<_>>();
        assert_eq!(names("ACAO"), ["a.txt"]);
        assert_eq!(names("relatorio anual"), ["d.txt"]);
        assert_eq!(with_text(hits.clone(), "senha", ticket, OCR_FOR).unwrap().0[0].1, "a senha é Ação");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn le_texto_de_docx_e_trecho() {
        use std::io::Write;
        let p = std::env::temp_dir().join(format!("jupter-docx-{}.docx", std::process::id()));
        let mut z = zip::ZipWriter::new(std::fs::File::create(&p).unwrap());
        z.start_file("word/document.xml", zip::write::SimpleFileOptions::default()).unwrap();
        z.write_all("<w:document><w:p><w:r><w:t>Contrato &amp; anexo</w:t></w:r></w:p><w:p><w:t>Cláusula 3</w:t></w:p></w:document>".as_bytes()).unwrap();
        z.finish().unwrap();
        let h = Hit { path: p.to_string_lossy().into(), name: "c.docx".into(), is_dir: false, size: Some(10), modified: None };
        let t = text_of(&h, |_, _| None).unwrap();
        assert_eq!(snippet(&t, "clausula").as_deref(), Some("Contrato & anexo Cláusula 3"));
        assert_eq!(snippet(&t, "nada"), None);
        assert!(snippet(&"x".repeat(100), "xx").unwrap().ends_with('…'));
        std::fs::remove_file(&p).unwrap();
    }

    #[test]
    fn le_planilha_e_pdf_escaneado() {
        use std::io::Write;
        let dir = std::env::temp_dir().join(format!("jupter-xlsx-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let hit = |name: &str| Hit { path: dir.join(name).to_string_lossy().into(), name: name.into(), is_dir: false, size: Some(10), modified: None };
        let mut z = zip::ZipWriter::new(std::fs::File::create(dir.join("a.xlsx")).unwrap());
        for (n, x) in [
            ("_rels/.rels", r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#),
            ("xl/workbook.xml", r#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="A" sheetId="1" r:id="rId1"/></sheets></workbook>"#),
            ("xl/_rels/workbook.xml.rels", r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>"#),
            ("xl/worksheets/sheet1.xml", r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Orçamento</t></is></c><c r="B1"><v>42</v></c></row></sheetData></worksheet>"#),
        ] {
            z.start_file(n, zip::write::SimpleFileOptions::default()).unwrap();
            z.write_all(x.as_bytes()).unwrap();
        }
        z.finish().unwrap();
        assert_eq!(snippet(&text_of(&hit("a.xlsx"), |_, _| None).unwrap(), "orcamento 42").as_deref(), Some("Orçamento 42"));
        std::fs::write(dir.join("a.pdf"), "%PDF-1.4 sem texto").unwrap();
        assert_eq!(text_of(&hit("a.pdf"), |_, _| Some("do ocr".into())).as_deref(), Some("do ocr"));
        // tempo esgotado: conta como não lido (sem avançar o GEN, que cancelaria a busca do outro teste)
        let ticket = GEN.load(Ordering::Relaxed);
        if let Some((v, unread)) = with_text(vec![hit("a.pdf")], "x", ticket, Duration::ZERO) {
            assert!(v.is_empty() && unread == 1);
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn filtra_por_tamanho_e_data() {
        let o: SearchOpts = serde_json::from_str(r#"{"query":"a","minSize":10,"maxSize":20,"modifiedAfter":100}"#).unwrap();
        let hit = |size, modified| Hit { path: String::new(), name: String::new(), is_dir: false, size, modified };
        assert!(o.filtered() && o.keeps(&hit(Some(10), Some(100))) && o.keeps(&hit(Some(20), Some(101))));
        assert!(!o.keeps(&hit(Some(9), Some(100))) && !o.keeps(&hit(Some(21), Some(100))));
        assert!(!o.keeps(&hit(None, Some(100))) && !o.keeps(&hit(Some(15), Some(99))));
    }
}
