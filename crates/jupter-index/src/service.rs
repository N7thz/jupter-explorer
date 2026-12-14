//! Serviço `jupter-indexer`: instalar, consultar o estado e conversar com ele pelo pipe.

use crate::{PIPE, Request};
use std::ffi::OsString;
use std::fs::OpenOptions;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;
use windows_service::service::*;
use windows_service::service_manager::{ServiceManager, ServiceManagerAccess};
use windows_sys::Win32::Foundation::{CloseHandle, ERROR_CANCELLED, ERROR_PIPE_BUSY, WAIT_OBJECT_0};
use windows_sys::Win32::Storage::FileSystem::{GetDriveTypeW, GetLogicalDrives, GetVolumeInformationW};
use windows_sys::Win32::System::Threading::{GetExitCodeProcess, INFINITE, WaitForSingleObject};
use windows_sys::Win32::UI::Shell::{SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW, ShellExecuteExW};

pub const NAME: &str = "jupter-indexer";
const DRIVE_FIXED: u32 = 3;

/// Discos fixos ("C:\") e se são NTFS, sem o Google Drive.
pub fn fixed_drives() -> Vec<(String, bool)> {
    let mask = unsafe { GetLogicalDrives() };
    (0..26u8)
        .filter(|i| mask & (1 << i) != 0)
        .map(|i| format!("{}:\\", (b'A' + i) as char))
        .filter_map(|root| {
            let wide: Vec<u16> = root.encode_utf16().chain([0]).collect();
            if unsafe { GetDriveTypeW(wide.as_ptr()) } != DRIVE_FIXED {
                return None;
            }
            let mut fs = [0u16; 32];
            let mut label = [0u16; 261];
            let ok = unsafe {
                GetVolumeInformationW(
                    wide.as_ptr(),
                    label.as_mut_ptr(),
                    label.len() as u32,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    fs.as_mut_ptr(),
                    fs.len() as u32,
                )
            };
            let len = fs.iter().position(|&c| c == 0).unwrap_or(0);
            let llen = label.iter().position(|&c| c == 0).unwrap_or(0);
            // Google Drive para computador monta como disco fixo: varrer seria listar a nuvem inteira pela rede.
            // shortcut: reconhece pelo nome padrão do volume; se a pessoa renomear, trocar por checar o driver do DriveFS
            if String::from_utf16_lossy(&label[..llen]) == "Google Drive" {
                return None;
            }
            Some((root, ok != 0 && String::from_utf16_lossy(&fs[..len]) == "NTFS"))
        })
        .collect()
}

/// Pasta dos índices salvos: `%LOCALAPPDATA%\Jupter\index` (no serviço, o perfil do SYSTEM, que usuários comuns não leem).
pub fn index_dir() -> PathBuf {
    let base = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(std::env::temp_dir);
    base.join("Jupter").join("index")
}

/// "C:\" → `<dir>\C.idx`
pub fn index_file(root: &str) -> PathBuf {
    index_dir().join(format!("{}.idx", &root[..1]))
}

/// "running" | "stopped" | "not-installed"
pub fn state() -> &'static str {
    let Ok(m) = ServiceManager::local_computer(None::<&str>, ServiceManagerAccess::CONNECT) else { return "not-installed" };
    let Ok(s) = m.open_service(NAME, ServiceAccess::QUERY_STATUS) else { return "not-installed" };
    match s.query_status().map(|st| st.current_state) {
        Ok(ServiceState::Running) => "running",
        _ => "stopped",
    }
}

/// Cria (ou atualiza) e inicia o serviço. Exige admin; roda dentro do `jupter-indexer install`.
pub fn install(exe: &Path, user_sid: &str) -> windows_service::Result<()> {
    let m = ServiceManager::local_computer(None::<&str>, ServiceManagerAccess::CONNECT | ServiceManagerAccess::CREATE_SERVICE)?;
    let info = ServiceInfo {
        name: NAME.into(),
        display_name: "Jupter · índice de arquivos".into(),
        service_type: ServiceType::OWN_PROCESS,
        start_type: ServiceStartType::AutoStart,
        error_control: ServiceErrorControl::Normal,
        executable_path: exe.to_path_buf(),
        launch_arguments: vec![OsString::from("run"), OsString::from("--user"), OsString::from(user_sid)],
        dependencies: vec![],
        account_name: None, // LocalSystem: precisa ler a MFT
        account_password: None,
    };
    let access = ServiceAccess::START | ServiceAccess::QUERY_STATUS | ServiceAccess::CHANGE_CONFIG | ServiceAccess::STOP;
    let svc = match m.open_service(NAME, access) {
        Ok(s) => {
            s.change_config(&info)?;
            s
        }
        Err(_) => m.create_service(&info, access)?,
    };
    if svc.query_status()?.current_state != ServiceState::Running {
        svc.start::<&str>(&[])?;
    }
    Ok(())
}

/// Para e remove o serviço. Exige admin.
pub fn uninstall() -> windows_service::Result<()> {
    let m = ServiceManager::local_computer(None::<&str>, ServiceManagerAccess::CONNECT)?;
    let svc = m.open_service(NAME, ServiceAccess::STOP | ServiceAccess::DELETE | ServiceAccess::QUERY_STATUS)?;
    if svc.query_status()?.current_state != ServiceState::Stopped {
        let _ = svc.stop();
    }
    svc.delete()
}

/// Roda `exe args` como administrador (aviso do Windows) e espera terminar.
pub fn run_elevated(exe: &Path, args: &str) -> Result<(), String> {
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
    let (verb, file, params) = (wide("runas"), wide(&exe.to_string_lossy()), wide(args));
    let mut info: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
    info.cbSize = size_of::<SHELLEXECUTEINFOW>() as u32;
    info.fMask = SEE_MASK_NOCLOSEPROCESS;
    info.lpVerb = verb.as_ptr();
    info.lpFile = file.as_ptr();
    info.lpParameters = params.as_ptr();
    info.nShow = 0; // SW_HIDE
    if unsafe { ShellExecuteExW(&mut info) } == 0 {
        let e = io::Error::last_os_error();
        return Err(if e.raw_os_error() == Some(ERROR_CANCELLED as i32) {
            "A permissão de administrador foi recusada.".into()
        } else {
            format!("Não foi possível iniciar o instalador da busca: {e}")
        });
    }
    let mut code = 1;
    unsafe {
        if WaitForSingleObject(info.hProcess, INFINITE) == WAIT_OBJECT_0 {
            GetExitCodeProcess(info.hProcess, &mut code);
        }
        CloseHandle(info.hProcess);
    }
    if code == 0 { Ok(()) } else { Err(format!("O instalador da busca falhou (código {code}).")) }
}

/// Manda um pedido ao serviço e devolve a resposta (JSON).
pub fn query(req: &Request) -> io::Result<Vec<u8>> {
    let mut pipe = None;
    for _ in 0..20 {
        match OpenOptions::new().read(true).write(true).open(PIPE) {
            Ok(p) => {
                pipe = Some(p);
                break;
            }
            Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY as i32) => std::thread::sleep(Duration::from_millis(10)),
            Err(e) => return Err(e),
        }
    }
    let mut pipe = pipe.ok_or_else(|| io::Error::new(io::ErrorKind::TimedOut, "serviço de busca ocupado"))?;
    let mut line = serde_json::to_vec(req)?;
    line.push(b'\n');
    pipe.write_all(&line)?;
    let mut out = Vec::new();
    match pipe.read_to_end(&mut out) {
        // o serviço fecha o pipe depois de responder; isso chega como "pipe quebrado"
        Err(e) if e.raw_os_error() == Some(109) && !out.is_empty() => {}
        r => {
            r?;
        }
    }
    Ok(out)
}
