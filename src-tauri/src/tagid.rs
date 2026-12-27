//! Id do arquivo no NTFS, guardado com a etiqueta: acha o item movido ou renomeado por fora do app, mesmo com o app fechado.
use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::Emitter;
use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
use windows_sys::Win32::Storage::FileSystem::*;

/// Abre só para ler os metadados; o flag deixa abrir pastas também.
fn open(path: &str) -> Option<std::fs::File> {
    std::fs::OpenOptions::new().access_mode(0).custom_flags(FILE_FLAG_BACKUP_SEMANTICS).open(path).ok()
}

fn info(f: &std::fs::File) -> Option<BY_HANDLE_FILE_INFORMATION> {
    let mut i = unsafe { std::mem::zeroed() };
    (unsafe { GetFileInformationByHandle(f.as_raw_handle() as _, &mut i) } != 0).then_some(i)
}

/// "C:\" ou "\\servidor\pasta\".
fn root_of(path: &str) -> Option<String> {
    if let Some(rest) = path.strip_prefix(r"\\") {
        let mut it = rest.split('\\');
        let (server, share) = (it.next()?, it.next()?);
        return (!share.is_empty() && !["", "?", "."].contains(&server)).then(|| format!(r"\\{server}\{share}\"));
    }
    let b = path.as_bytes();
    (b.len() >= 3 && b[0].is_ascii_alphabetic() && &b[1..3] == b":\\").then(|| path[..3].to_string())
}

/// Pasta de rede ou letra mapeada para uma.
fn is_remote(root: &str) -> bool {
    let w: Vec<u16> = root.encode_utf16().chain([0]).collect();
    root.starts_with(r"\\") || unsafe { GetDriveTypeW(w.as_ptr()) } == 4 // DRIVE_REMOTE
}

/// "C:\|<serial do volume>|<id do arquivo>|<tamanho>" (tamanho vazio em pasta); a raiz de rede é "\\servidor\pasta\". None se não abre.
fn id_of(path: &str) -> Option<String> {
    let root = root_of(path)?;
    let i = info(&open(path)?)?;
    let size = if i.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0 { String::new() } else { (((i.nFileSizeHigh as u64) << 32) | i.nFileSizeLow as u64).to_string() };
    Some(format!("{root}|{}|{}|{size}", i.dwVolumeSerialNumber, ((i.nFileIndexHigh as u64) << 32) | i.nFileIndexLow as u64))
}

/// O volume com esse serial: na letra salva ou, se o disco trocou de letra, em qualquer outra.
fn volume(root: &str, serial: u32) -> Option<std::fs::File> {
    let same = |r: &str| open(r).filter(|v| info(v).is_some_and(|i| i.dwVolumeSerialNumber == serial));
    same(root).or_else(|| (b'A'..=b'Z').map(|c| format!("{}:\\", c as char)).filter(|r| !r.eq_ignore_ascii_case(root)).find_map(|r| same(&r)))
}

fn path_of(id: &str) -> Option<String> {
    let mut it = id.split('|');
    let (root, serial, index) = (it.next()?, it.next()?.parse::<u32>().ok()?, it.next()?.parse::<u64>().ok()?);
    let vol = volume(root, serial)?;
    let desc = FILE_ID_DESCRIPTOR {
        dwSize: size_of::<FILE_ID_DESCRIPTOR>() as u32,
        Type: FileIdType,
        Anonymous: FILE_ID_DESCRIPTOR_0 { FileId: index as i64 },
    };
    let share = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;
    let h = unsafe { OpenFileById(vol.as_raw_handle() as _, &desc, 0, share, std::ptr::null(), FILE_FLAG_BACKUP_SEMANTICS) };
    if h == INVALID_HANDLE_VALUE {
        return None;
    }
    let mut buf = vec![0u16; 32768];
    let n = unsafe { GetFinalPathNameByHandleW(h, buf.as_mut_ptr(), buf.len() as u32, FILE_NAME_NORMALIZED | VOLUME_NAME_DOS) };
    unsafe { CloseHandle(h) };
    if n == 0 || n as usize >= buf.len() {
        return None;
    }
    let p = String::from_utf16_lossy(&buf[..n as usize]);
    let p = p.strip_prefix(r"\\?\").unwrap_or(&p).to_string();
    // foi para a Lixeira: conta como apagado
    (!p.to_lowercase().contains(r"\$recycle.bin\")).then_some(p)
}

/// Tempo de cada procura nas pastas de rede, em segundo plano (~600 itens/s: uns 180 mil).
const WALK: Duration = Duration::from_secs(300);
/// Item não achado só é procurado de novo depois disto.
const RETRY: Duration = Duration::from_secs(3600);
/// Id → quando a procura na rede começou e se já percorreu tudo sem achar.
static WALKED: Mutex<Option<HashMap<String, (Instant, bool)>>> = Mutex::new(None);

/// Na rede não dá para abrir pelo id: procura a partir da pasta onde cada item (caminho, id) estava, subindo até a raiz,
/// e confere o id de quem tem o mesmo nome (movido) ou o mesmo tamanho (renomeado).
/// Devolve `false` se parou em `until` sem olhar tudo.
fn walk(items: &[(String, String)], until: Instant, mut found: impl FnMut(usize, String)) -> bool {
    struct Target<'a> { i: usize, name: &'a std::ffi::OsStr, serial: &'a str, index: &'a str, size: &'a str }
    let mut left: Vec<Target> = items.iter().enumerate().filter_map(|(i, (old, id))| {
        let mut it = id.split('|').skip(1);
        Some(Target { i, name: Path::new(old).file_name()?, serial: it.next()?, index: it.next()?, size: it.next()? })
    }).collect();
    // primeiro as pastas onde os itens estavam, depois as de cima
    let mut tops: Vec<(usize, &Path)> = items.iter().flat_map(|(old, _)| Path::new(old).ancestors().enumerate().skip(1)).collect();
    tops.sort_by_key(|t| t.0);
    let mut seen: HashSet<PathBuf> = HashSet::new();
    for (_, top) in tops {
        let mut queue = VecDeque::from([top.to_path_buf()]);
        while let Some(dir) = queue.pop_front() {
            if left.is_empty() {
                return true;
            }
            if Instant::now() >= until {
                return false;
            }
            if !seen.insert(dir.clone()) {
                continue;
            }
            let Ok(list) = std::fs::read_dir(&dir) else { continue };
            for e in list.flatten() {
                let Ok(m) = e.metadata() else { continue }; // já veio na listagem, não vai à rede
                let (name, size) = (e.file_name(), if m.is_dir() { String::new() } else { m.len().to_string() });
                if left.iter().any(|t| t.size == size || t.name.eq_ignore_ascii_case(&name)) {
                    let p = e.path().to_string_lossy().into_owned();
                    let id = id_of(&p).unwrap_or_default();
                    let mut id = id.split('|').skip(1);
                    let (serial, index) = (id.next(), id.next());
                    if let Some(k) = left.iter().position(|t| Some(t.serial) == serial && Some(t.index) == index) {
                        found(left.swap_remove(k).i, p);
                    }
                }
                if m.is_dir() {
                    queue.push_back(e.path());
                }
            }
        }
    }
    true
}

/// Procura os itens de rede numa thread, uma procura por vez; cada achado avisa a tela como um "renomeado por fora" (watch.rs).
fn walk_later(app: tauri::AppHandle, mut items: Vec<(String, String)>) {
    static ONE: Mutex<()> = Mutex::new(());
    {
        let mut w = WALKED.lock().unwrap();
        let w = w.get_or_insert_default();
        items.retain(|(_, id)| w.get(id).is_none_or(|(t, _)| t.elapsed() > RETRY));
        for (_, id) in &items {
            w.insert(id.clone(), (Instant::now(), false));
        }
    }
    if items.is_empty() {
        return;
    }
    std::thread::spawn(move || {
        let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
        let forget = |id: &str| { WALKED.lock().unwrap().get_or_insert_default().remove(id); };
        // servidor fora do ar: não conta como procurado
        items.retain(|(_, id)| {
            let up = id.split('|').next().is_some_and(|r| Path::new(r).exists());
            if !up { forget(id); }
            up
        });
        let all = walk(&items, Instant::now() + WALK, |i, to| {
            forget(&items[i].1);
            let _ = app.emit("item-renamed", serde_json::json!({ "from": items[i].0, "to": to }));
        });
        if all {
            let mut w = WALKED.lock().unwrap();
            let w = w.get_or_insert_default();
            for (_, id) in &items {
                if let Some(e) = w.get_mut(id) { e.1 = true; }
            }
        }
    });
}

#[tauri::command]
pub async fn file_ids(paths: Vec<String>) -> Vec<Option<String>> {
    tauri::async_runtime::spawn_blocking(move || paths.iter().map(|p| id_of(p)).collect()).await.unwrap_or_default()
}

/// Para cada (caminho salvo, id): o caminho novo quando o salvo sumiu e o id ainda acha o item; senão None.
/// Arquivo que foi para outro disco ganha outro id: aí vale o único arquivo do índice com o mesmo nome e tamanho.
/// Item de rede é procurado em segundo plano e chega depois pelo evento "item-renamed".
#[tauri::command]
pub async fn find_moved(items: Vec<(String, String)>, app: tauri::AppHandle, state: tauri::State<'_, crate::search::SearchState>) -> Result<Vec<Option<String>>, String> {
    let mut out: Vec<Option<String>> = vec![None; items.len()];
    let list = items.clone();
    // (posição, ainda procurando na rede, caminho achado pelo id)
    let gone = tauri::async_runtime::spawn_blocking(move || {
        let (mut gone, mut far) = (vec![], vec![]);
        for (i, (old, id)) in list.into_iter().enumerate() {
            if Path::new(&old).exists() {
                continue;
            }
            if id.split('|').next().is_some_and(is_remote) {
                let done = WALKED.lock().unwrap().as_ref().and_then(|w| w.get(&id)).is_some_and(|w| w.1);
                gone.push((i, !done, None));
                far.push((old, id));
            } else {
                gone.push((i, false, path_of(&id)));
            }
        }
        walk_later(app, far);
        gone
    }).await.unwrap_or_default();
    for (i, searching, found) in gone {
        out[i] = found;
        // na rede, só depois de percorrer tudo: com o servidor fora do ar, uma cópia local levaria a etiqueta
        if out[i].is_some() || searching {
            continue;
        }
        // shortcut: pasta não guarda tamanho e não é procurada por nome (nome sozinho erra demais)
        let Some(size) = items[i].1.split('|').nth(3).and_then(|s| s.parse::<u64>().ok()) else { continue };
        let name = items[i].0.rsplit('\\').next().unwrap_or_default();
        let opts = serde_json::from_value(serde_json::json!({ "query": name, "limit": 50 })).map_err(|e| e.to_string())?;
        let Ok(r) = crate::search::search(opts, state.clone()).await else { continue };
        let same: Vec<_> = r.hits().iter().filter(|h| !h.is_dir && h.size == Some(size) && h.name.eq_ignore_ascii_case(name)).collect();
        if let [h] = same.as_slice() {
            out[i] = Some(h.path.clone());
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn raiz_local_e_de_rede() {
        assert_eq!(root_of(r"C:\a\b").as_deref(), Some(r"C:\"));
        assert_eq!(root_of(r"\\srv\dados\a.txt").as_deref(), Some(r"\\srv\dados\"));
        for p in [r"\\?\C:\a", r"\\srv", "mtp://x/y", "a"] {
            assert_eq!(root_of(p), None, "{p}");
        }
        assert!(is_remote(r"\\srv\dados\") && !is_remote(r"C:\"));
    }

    #[test]
    fn acha_na_rede_procurando_nas_pastas() {
        let dir = std::env::temp_dir().join(format!("jupter-tagwalk-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("x")).unwrap();
        // pelo compartilhamento administrativo quando ele abre (aí é SMB de verdade); senão, pelo caminho local
        let unc = PathBuf::from(format!(r"\\localhost\{}", dir.to_string_lossy().replacen(':', "$", 1)));
        let real = unc.exists();
        eprintln!("rede real: {real}");
        let dir = if real { unc } else { dir };
        std::fs::create_dir_all(dir.join("y")).unwrap();
        let (a, b) = (dir.join("x").join("a.txt"), dir.join("y").join("b.txt"));
        std::fs::write(&a, "conteudo").unwrap();
        let id = id_of(a.to_str().unwrap()).unwrap();
        // movido e renomeado; no lugar antigo entrou outro arquivo do mesmo tamanho
        std::fs::rename(&a, &b).unwrap();
        std::fs::write(dir.join("x").join("c.txt"), "conteudo").unwrap();
        let list = [(a.to_str().unwrap().to_string(), id)];
        let run = |until| {
            let mut got = vec![];
            let all = walk(&list, until, |i, p| got.push((i, p)));
            (all, got)
        };
        assert_eq!(run(Instant::now() + Duration::from_secs(30)), (true, vec![(0, b.to_str().unwrap().to_string())]));
        assert_eq!(run(Instant::now()), (false, vec![]));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn acha_o_arquivo_movido_pelo_id() {
        let dir = std::env::temp_dir().join(format!("jupter-tagid-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        let a = dir.join("a.txt");
        std::fs::write(&a, "x").unwrap();
        let id = id_of(a.to_str().unwrap()).expect("id");
        let b = dir.join("sub").join("b.txt");
        std::fs::rename(&a, &b).unwrap();
        assert!(id.ends_with("|1"), "tamanho no id: {id}");
        // disco que trocou de letra: acha pelo serial em outra letra
        let other = if id.starts_with('Q') { "R" } else { "Q" };
        assert!(path_of(&format!("{other}{}", &id[1..])).is_some());
        let found = path_of(&id).expect("achou");
        assert_eq!(found.to_lowercase(), std::fs::canonicalize(&b).unwrap().to_string_lossy().trim_start_matches(r"\\?\").to_lowercase());
        std::fs::remove_file(&b).unwrap();
        assert_eq!(path_of(&id), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
