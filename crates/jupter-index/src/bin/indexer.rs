//! `jupter-indexer`: serviço do Windows que lê a MFT e segue o USN journal de cada disco NTFS
//! e responde buscas pelo pipe `\\.\pipe\jupter-index`, só para o usuário que instalou.
//!
//! jupter-indexer install --user <SID>   (admin) cria e inicia o serviço
//! jupter-indexer uninstall              (admin) para e remove
//! jupter-indexer console [--user <SID>] (admin) roda no terminal, para testar
//! jupter-indexer run --user <SID>       chamado pelo Windows

use jupter_index::{DriveState, Index, LIMIT, PIPE, Request, Volume, build_from_mft, current_user_sid, search, service};
use std::ffi::OsString;
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::windows::io::{AsRawHandle, FromRawHandle};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant};
use windows_service::service::*;
use windows_service::service_control_handler::{self, ServiceControlHandlerResult};
use windows_service::{define_windows_service, service_dispatcher};
use windows_sys::Win32::Foundation::*;
use windows_sys::Win32::Security::Authorization::{ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1};
use windows_sys::Win32::Security::SECURITY_ATTRIBUTES;
use windows_sys::Win32::Storage::FileSystem::{FILE_FLAG_FIRST_PIPE_INSTANCE, FlushFileBuffers, PIPE_ACCESS_DUPLEX};
use windows_sys::Win32::System::Pipes::*;

struct Slot {
    root: String,
    state: &'static str,
    index: Option<Index>,
}

type Slots = Arc<Vec<RwLock<Slot>>>;

const SAVE_EVERY: Duration = Duration::from_secs(300);
const POLL: Duration = Duration::from_secs(1);

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let user = || {
        let sid = args.iter().position(|a| a == "--user").and_then(|i| args.get(i + 1)).cloned();
        sid.or_else(|| current_user_sid().ok()).filter(|s| valid_sid(s))
    };
    let code = match args.get(1).map(String::as_str) {
        Some("install") => match (user(), std::env::current_exe()) {
            (Some(sid), Ok(exe)) => report(service::install(&exe, &sid)),
            _ => {
                eprintln!("usuário inválido");
                2
            }
        },
        Some("uninstall") => report(service::uninstall()),
        Some("console") => match user() {
            Some(sid) => {
                run(&sid, Arc::new(AtomicBool::new(false)));
                0
            }
            None => 2,
        },
        Some("run") => report(service_dispatcher::start(service::NAME, ffi_service_main)),
        _ => {
            eprintln!("uso: jupter-indexer install --user <SID> | uninstall | console");
            2
        }
    };
    std::process::exit(code);
}

fn report(r: windows_service::Result<()>) -> i32 {
    match r {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("{e}");
            1
        }
    }
}

/// O SID entra no SDDL do pipe: só "S-1-" seguido de números e hífens.
fn valid_sid(s: &str) -> bool {
    s.starts_with("S-1-") && s[4..].bytes().all(|b| b.is_ascii_digit() || b == b'-')
}

define_windows_service!(ffi_service_main, service_main);

fn service_main(_: Vec<OsString>) {
    // o SID vem nos argumentos do executável (launch_arguments), não nos de StartService
    let args: Vec<String> = std::env::args().collect();
    let Some(sid) = args.iter().position(|a| a == "--user").and_then(|i| args.get(i + 1)).filter(|s| valid_sid(s)).cloned() else {
        return;
    };
    let stop = Arc::new(AtomicBool::new(false));
    let flag = stop.clone();
    let handler = move |c| match c {
        ServiceControl::Stop | ServiceControl::Shutdown => {
            flag.store(true, Ordering::SeqCst);
            // acorda o laço do pipe, que está esperando cliente
            let _ = service::query(&Request { status: true, ..Default::default() });
            ServiceControlHandlerResult::NoError
        }
        ServiceControl::Interrogate => ServiceControlHandlerResult::NoError,
        _ => ServiceControlHandlerResult::NotImplemented,
    };
    let Ok(status) = service_control_handler::register(service::NAME, handler) else { return };
    let set = |state, accept| {
        let _ = status.set_service_status(ServiceStatus {
            service_type: ServiceType::OWN_PROCESS,
            current_state: state,
            controls_accepted: accept,
            exit_code: ServiceExitCode::Win32(0),
            checkpoint: 0,
            wait_hint: Duration::from_secs(10),
            process_id: None,
        });
    };
    set(ServiceState::Running, ServiceControlAccept::STOP | ServiceControlAccept::SHUTDOWN);
    run(&sid, stop);
    set(ServiceState::Stopped, ServiceControlAccept::empty());
}

fn run(sid: &str, stop: Arc<AtomicBool>) {
    let slots: Slots = Arc::new(
        service::fixed_drives()
            .into_iter()
            .map(|(root, ntfs)| RwLock::new(Slot { root, state: if ntfs { "indexing" } else { "unavailable" }, index: None }))
            .collect(),
    );
    let workers: Vec<_> = (0..slots.len())
        .filter(|&i| slots[i].read().unwrap().state == "indexing")
        .map(|i| {
            let (slots, stop) = (slots.clone(), stop.clone());
            std::thread::spawn(move || keep(&slots[i], &stop))
        })
        .collect();
    serve(&slots, sid, &stop);
    for w in workers {
        let _ = w.join();
    }
}

/// Monta o índice de um disco (do arquivo salvo + journal, ou da MFT) e o mantém em dia.
fn keep(slot: &RwLock<Slot>, stop: &AtomicBool) {
    let root = slot.read().unwrap().root.clone();
    let file = service::index_file(&root);
    let mut saved = Index::load(&file).ok().filter(|ix| ix.root == root && ix.journal.0 != 0);
    while !stop.load(Ordering::SeqCst) {
        let Ok(vol) = Volume::open(&root) else {
            slot.write().unwrap().state = "unavailable";
            std::thread::sleep(Duration::from_secs(30));
            continue;
        };
        // índice salvo vale se o journal é o mesmo e ainda tem as mudanças desde então
        let mut ix = match saved.take() {
            Some(mut ix) if vol.journal().is_ok_and(|j| j.0 == ix.journal.0) => match vol.changes(ix.journal) {
                Ok((c, next)) => {
                    ix.apply_all(&c, next);
                    Some(ix)
                }
                Err(_) => None,
            },
            _ => None,
        };
        if ix.is_none() {
            slot.write().unwrap().state = "indexing";
            ix = build_from_mft(&root).ok();
        }
        let Some(ix) = ix else {
            slot.write().unwrap().state = "unavailable";
            std::thread::sleep(Duration::from_secs(30));
            continue;
        };
        let _ = ix.save(&file);
        {
            let mut s = slot.write().unwrap();
            s.index = Some(ix);
            s.state = "ready";
        }
        // shortcut: disco sem journal (0, 0) só é relido quando o serviço reinicia; criar o journal se aparecer um caso
        let (mut dirty, mut saved_at) = (false, Instant::now());
        loop {
            std::thread::sleep(POLL);
            let stopping = stop.load(Ordering::SeqCst);
            let journal = slot.read().unwrap().index.as_ref().map(|ix| ix.journal).unwrap_or((0, 0));
            if journal.0 != 0 && !stopping {
                match vol.changes(journal) {
                    Ok((c, next)) => {
                        let mut s = slot.write().unwrap();
                        let ix = s.index.as_mut().unwrap();
                        dirty |= !c.is_empty();
                        ix.apply_all(&c, next);
                        if ix.wasteful() {
                            ix.compact();
                        }
                    }
                    // journal apagado ou recriado: monta de novo
                    Err(_) => break,
                }
            }
            if dirty && (stopping || saved_at.elapsed() > SAVE_EVERY) {
                if let Some(ix) = &slot.read().unwrap().index {
                    let _ = ix.save(&file);
                }
                (dirty, saved_at) = (false, Instant::now());
            }
            if stopping {
                return;
            }
        }
    }
}

fn serve(slots: &Slots, sid: &str, stop: &AtomicBool) {
    // sem acesso pela rede; SYSTEM, administradores e o usuário que instalou
    let sddl: Vec<u16> = format!("D:P(D;;GA;;;NU)(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGW;;;{sid})").encode_utf16().chain([0]).collect();
    let mut sd = std::ptr::null_mut();
    if unsafe { ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.as_ptr(), SDDL_REVISION_1, &mut sd, std::ptr::null_mut()) } == 0 {
        eprintln!("SDDL inválido");
        return;
    }
    let sa = SECURITY_ATTRIBUTES { nLength: size_of::<SECURITY_ATTRIBUTES>() as u32, lpSecurityDescriptor: sd, bInheritHandle: 0 };
    let name: Vec<u16> = PIPE.encode_utf16().chain([0]).collect();
    let mut first = true;
    while !stop.load(Ordering::SeqCst) {
        let h = unsafe {
            CreateNamedPipeW(
                name.as_ptr(),
                PIPE_ACCESS_DUPLEX | if first { FILE_FLAG_FIRST_PIPE_INSTANCE } else { 0 },
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                PIPE_UNLIMITED_INSTANCES,
                1 << 16,
                1 << 16,
                0,
                &sa,
            )
        };
        if h == INVALID_HANDLE_VALUE {
            if first {
                // outro processo já tem o pipe: não responder no lugar dele
                eprintln!("pipe em uso: {}", std::io::Error::last_os_error());
                stop.store(true, Ordering::SeqCst);
                break;
            }
            std::thread::sleep(Duration::from_secs(1));
            continue;
        }
        first = false;
        let connected = unsafe { ConnectNamedPipe(h, std::ptr::null_mut()) } != 0 || unsafe { GetLastError() } == ERROR_PIPE_CONNECTED;
        let pipe = unsafe { File::from_raw_handle(h as _) };
        if connected && !stop.load(Ordering::SeqCst) {
            let slots = slots.clone();
            std::thread::spawn(move || answer(pipe, &slots));
        }
    }
    unsafe { LocalFree(sd) };
}

fn answer(pipe: File, slots: &Slots) {
    let mut line = String::new();
    if BufReader::new((&pipe).take(64 * 1024)).read_line(&mut line).is_err() {
        return;
    }
    let Ok(req) = serde_json::from_str::<Request>(&line) else { return };
    let out = if req.status {
        let states: Vec<DriveState> = slots
            .iter()
            .map(|s| {
                let s = s.read().unwrap();
                DriveState { root: s.root.clone(), state: s.state.into(), entries: s.index.as_ref().map_or(0, Index::len) }
            })
            .collect();
        serde_json::to_vec(&states)
    } else {
        let wanted = |root: &str| req.drives.is_empty() || req.drives.iter().any(|d| d.eq_ignore_ascii_case(root));
        let guards: Vec<_> = slots.iter().map(|s| s.read().unwrap()).filter(|s| wanted(&s.root)).collect();
        let indexes: Vec<&Index> = guards.iter().filter_map(|s| s.index.as_ref()).collect();
        serde_json::to_vec(&search(&indexes, &req.q, Some(req.limit.unwrap_or(LIMIT).min(1000)), &req.exts))
    };
    if let Ok(mut out) = out {
        out.push(b'\n');
        let _ = (&pipe).write_all(&out);
        unsafe {
            FlushFileBuffers(pipe.as_raw_handle() as _);
            DisconnectNamedPipe(pipe.as_raw_handle() as _);
        }
    }
}
