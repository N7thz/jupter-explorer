//! Id do arquivo no NTFS, guardado com a etiqueta: acha o item movido ou renomeado por fora do app, mesmo com o app fechado.
use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
use std::path::Path;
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

/// "C:\|<serial do volume>|<id do arquivo>"; None para caminho de rede ou que não abre.
fn id_of(path: &str) -> Option<String> {
    let b = path.as_bytes();
    if b.len() < 3 || !b[0].is_ascii_alphabetic() || &b[1..3] != b":\\" {
        return None;
    }
    let i = info(&open(path)?)?;
    Some(format!("{}|{}|{}", &path[..3], i.dwVolumeSerialNumber, ((i.nFileIndexHigh as u64) << 32) | i.nFileIndexLow as u64))
}

fn path_of(id: &str) -> Option<String> {
    let mut it = id.split('|');
    let (root, serial, index) = (it.next()?, it.next()?.parse::<u32>().ok()?, it.next()?.parse::<u64>().ok()?);
    let vol = open(root)?;
    // outro disco montado na mesma letra
    if info(&vol)?.dwVolumeSerialNumber != serial {
        return None;
    }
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

#[tauri::command]
pub async fn file_ids(paths: Vec<String>) -> Vec<Option<String>> {
    tauri::async_runtime::spawn_blocking(move || paths.iter().map(|p| id_of(p)).collect()).await.unwrap_or_default()
}

/// Para cada (caminho salvo, id): o caminho novo quando o salvo sumiu e o id ainda acha o item; senão None.
#[tauri::command]
pub async fn find_moved(items: Vec<(String, String)>) -> Vec<Option<String>> {
    tauri::async_runtime::spawn_blocking(move || {
        items.iter().map(|(p, id)| if Path::new(p).exists() { None } else { path_of(id) }).collect()
    })
    .await
    .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn acha_o_arquivo_movido_pelo_id() {
        let dir = std::env::temp_dir().join(format!("jupter-tagid-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        let a = dir.join("a.txt");
        std::fs::write(&a, "x").unwrap();
        let id = id_of(a.to_str().unwrap()).expect("id");
        let b = dir.join("sub").join("b.txt");
        std::fs::rename(&a, &b).unwrap();
        let found = path_of(&id).expect("achou");
        assert_eq!(found.to_lowercase(), std::fs::canonicalize(&b).unwrap().to_string_lossy().trim_start_matches(r"\\?\").to_lowercase());
        std::fs::remove_file(&b).unwrap();
        assert_eq!(path_of(&id), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
