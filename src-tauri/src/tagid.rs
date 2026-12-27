//! Id do arquivo no NTFS, guardado com a etiqueta: acha o item movido ou renomeado por fora do app, mesmo com o app fechado.
use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
use std::collections::{HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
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

/// Tempo total procurando nas pastas de rede de uma vez.
const WALK: Duration = Duration::from_secs(5);

/// Na rede não dá para abrir pelo id: procura a partir da pasta onde o item estava, subindo até a raiz,
/// e confere o id de quem tem o mesmo nome (movido) ou o mesmo tamanho (renomeado).
/// shortcut: para em `until`; em servidor grande, item levado para longe continua sem achar
fn walk(old: &str, id: &str, until: Instant) -> Option<String> {
    let mut it = id.split('|').skip(1);
    let (serial, index, size) = (it.next()?, it.next()?, it.next()?);
    let name = Path::new(old).file_name()?;
    let mut seen: HashSet<PathBuf> = HashSet::new();
    for top in Path::new(old).ancestors().skip(1) {
        let mut queue = VecDeque::from([top.to_path_buf()]);
        while let Some(dir) = queue.pop_front() {
            if Instant::now() >= until {
                return None;
            }
            if !seen.insert(dir.clone()) {
                continue;
            }
            let Ok(list) = std::fs::read_dir(&dir) else { continue };
            for e in list.flatten() {
                let Ok(m) = e.metadata() else { continue }; // já veio na listagem, não vai à rede
                let same_size = if m.is_dir() { size.is_empty() } else { m.len().to_string() == size };
                if e.file_name().eq_ignore_ascii_case(name) || same_size {
                    let p = e.path().to_string_lossy().into_owned();
                    let now = id_of(&p).unwrap_or_default();
                    let mut now = now.split('|').skip(1);
                    if now.next() == Some(serial) && now.next() == Some(index) {
                        return Some(p);
                    }
                }
                if m.is_dir() {
                    queue.push_back(e.path());
                }
            }
        }
    }
    None
}

#[tauri::command]
pub async fn file_ids(paths: Vec<String>) -> Vec<Option<String>> {
    tauri::async_runtime::spawn_blocking(move || paths.iter().map(|p| id_of(p)).collect()).await.unwrap_or_default()
}

/// Para cada (caminho salvo, id): o caminho novo quando o salvo sumiu e o id ainda acha o item; senão None.
/// Arquivo que foi para outro disco ganha outro id: aí vale o único arquivo do índice com o mesmo nome e tamanho.
#[tauri::command]
pub async fn find_moved(items: Vec<(String, String)>, state: tauri::State<'_, crate::search::SearchState>) -> Result<Vec<Option<String>>, String> {
    let gone: Vec<usize> = (0..items.len()).filter(|&i| !Path::new(&items[i].0).exists()).collect();
    let mut out: Vec<Option<String>> = vec![None; items.len()];
    let ids: Vec<(usize, String, String)> = gone.iter().map(|&i| (i, items[i].0.clone(), items[i].1.clone())).collect();
    let found = tauri::async_runtime::spawn_blocking(move || {
        let until = Instant::now() + WALK;
        ids.into_iter()
            .map(|(i, old, id)| {
                let remote = id.split('|').next().is_some_and(is_remote);
                (i, if remote { walk(&old, &id, until) } else { path_of(&id) })
            })
            .collect::<Vec<_>>()
    }).await.unwrap_or_default();
    for (i, p) in found {
        out[i] = p;
    }
    for &i in &gone {
        if out[i].is_some() {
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
        let soon = || Instant::now() + Duration::from_secs(30);
        assert_eq!(walk(a.to_str().unwrap(), &id, soon()).as_deref(), b.to_str());
        assert_eq!(walk(a.to_str().unwrap(), &id, Instant::now()), None);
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
