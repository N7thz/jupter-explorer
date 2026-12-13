use serde::Serialize;
use tauri::{AppHandle, Manager};
use windows_sys::Win32::{
    Storage::FileSystem::{GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives, GetVolumeInformationW},
    System::Diagnostics::Debug::{SEM_FAILCRITICALERRORS, SetThreadErrorMode},
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Drive {
    root: String,
    label: String,
    kind: &'static str,
    total: u64,
    free: u64,
}

#[tauri::command]
pub async fn list_drives() -> Result<Vec<Drive>, String> {
    tauri::async_runtime::spawn_blocking(drives)
        .await
        .map_err(|e| format!("Falha ao listar as unidades: {e}"))
}

const TIMEOUT: std::time::Duration = std::time::Duration::from_millis(1500);

// uma thread por unidade: rede desconectada pode levar muito mais que o prazo, e a thread presa fica para trás
fn drives() -> Vec<Drive> {
    let mask = unsafe { GetLogicalDrives() };
    let (tx, rx) = std::sync::mpsc::channel();
    let letters: Vec<u8> = (0..26u8).filter(|i| mask & (1 << i) != 0).collect();
    for &i in &letters {
        let tx = tx.clone();
        std::thread::spawn(move || {
            let _ = tx.send(drive(i));
        });
    }
    drop(tx);
    let deadline = std::time::Instant::now() + TIMEOUT;
    let mut done: Vec<Drive> = Vec::new();
    while done.len() < letters.len() {
        match rx.recv_timeout(deadline.saturating_duration_since(std::time::Instant::now())) {
            Ok(d) => done.push(d),
            Err(_) => break,
        }
    }
    let mut list: Vec<Drive> = letters
        .iter()
        .map(|&i| {
            let root = format!("{}:\\", (b'A' + i) as char);
            match done.iter().position(|d| d.root == root) {
                Some(p) => done.swap_remove(p),
                None => Drive { root, label: String::new(), kind: "network", total: 0, free: 0 },
            }
        })
        .collect();
    list.sort_by(|a, b| a.root.cmp(&b.root));
    list
}

fn drive(i: u8) -> Drive {
    // sem isto, leitor sem mídia pode abrir a caixa "insira um disco"
    unsafe { SetThreadErrorMode(SEM_FAILCRITICALERRORS, std::ptr::null_mut()) };
    let root = format!("{}:\\", (b'A' + i) as char);
    let wide: Vec<u16> = root.encode_utf16().chain([0]).collect();
    let mut name = [0u16; 261];
    let (mut free, mut total) = (0u64, 0u64);
    // em falha as saídas ficam zeradas, que é o valor de "indisponível"
    let kind = unsafe {
        GetVolumeInformationW(
            wide.as_ptr(),
            name.as_mut_ptr(),
            name.len() as u32,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            0,
        );
        GetDiskFreeSpaceExW(wide.as_ptr(), &mut free, &mut total, std::ptr::null_mut());
        GetDriveTypeW(wide.as_ptr())
    };
    let len = name.iter().position(|&c| c == 0).unwrap_or(0);
    Drive {
        root,
        label: String::from_utf16_lossy(&name[..len]),
        // valores DRIVE_* do Win32
        kind: match kind {
            2 => "removable",
            3 => "fixed",
            4 => "network",
            5 => "cdrom",
            _ => "other",
        },
        total,
        free,
    }
}

#[derive(Serialize)]
pub struct KnownFolders {
    home: String,
    downloads: String,
    desktop: String,
    documents: String,
}

#[tauri::command]
pub fn known_folders(app: AppHandle) -> Result<KnownFolders, String> {
    let paths = app.path();
    let text = |p: tauri::Result<std::path::PathBuf>| {
        p.map(|p| p.to_string_lossy().into_owned())
            .map_err(|e| format!("Não foi possível localizar as pastas do usuário: {e}"))
    };
    Ok(KnownFolders {
        home: text(paths.home_dir())?,
        downloads: text(paths.download_dir())?,
        desktop: text(paths.desktop_dir())?,
        documents: text(paths.document_dir())?,
    })
}

#[tauri::command]
pub async fn open_path(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !std::path::Path::new(&path).exists() {
            return Err(format!("O arquivo não existe: {path}"));
        }
        tauri_plugin_opener::open_path(&path, None::<&str>)
            .map_err(|e| format!("Não foi possível abrir {path}: {e}"))
    })
    .await
    .map_err(|e| format!("Falha ao abrir o arquivo: {e}"))?
}

/// Abre a janela de Propriedades do Windows para o arquivo ou pasta.
#[tauri::command]
pub fn show_properties(path: String) -> Result<(), String> {
    use windows_sys::Win32::UI::Shell::{SEE_MASK_INVOKEIDLIST, SHELLEXECUTEINFOW, ShellExecuteExW};
    if !std::path::Path::new(&path).exists() {
        return Err(format!("O item não existe mais: {path}"));
    }
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
    let (verb, file) = (wide("properties"), wide(&path));
    let mut info: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
    info.cbSize = size_of::<SHELLEXECUTEINFOW>() as u32;
    info.fMask = SEE_MASK_INVOKEIDLIST;
    info.lpVerb = verb.as_ptr();
    info.lpFile = file.as_ptr();
    info.nShow = 1; // SW_SHOWNORMAL
    if unsafe { ShellExecuteExW(&mut info) } == 0 {
        return Err(format!("Não foi possível abrir as propriedades: {}", std::io::Error::last_os_error()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disco_do_sistema_na_lista() {
        let root = std::env::var("SystemDrive").unwrap() + "\\";
        let list = drives();
        let c = list.iter().find(|d| d.root == root).unwrap();
        assert_eq!(c.kind, "fixed");
        assert!(c.total > 0 && c.free <= c.total);
    }
}
