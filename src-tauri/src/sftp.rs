//! Servidor SFTP como disco (`sftp://<servidor>/pasta/arquivo`). Biblioteca: ssh2 (libssh2), madura e síncrona,
//! o que combina com o resto (spawn_blocking). No Windows usa o WinCNG da própria Microsoft, sem OpenSSL para distribuir.
//! A senha (ou a frase da chave) fica só no Gerenciador de Credenciais do Windows; o front guarda host, porta, usuário e a impressão digital do servidor.

use crate::vfs::{Backend, Item};
use ssh2::{Session, Sftp as Ssh2Sftp, HashType};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

#[derive(Clone)]
struct Cfg {
    host: String,
    port: u16,
    user: String,
    key: Option<String>,
    /// SHA-256 do servidor visto na primeira conexão; diferente depois disso = recusa (possível interceptação)
    host_key: Option<String>,
}

#[derive(Default)]
struct Reg {
    cfg: HashMap<String, Cfg>,
    live: HashMap<String, Arc<Mutex<Ssh2Sftp>>>,
}

fn reg() -> &'static Mutex<Reg> {
    static R: OnceLock<Mutex<Reg>> = OnceLock::new();
    R.get_or_init(Default::default)
}

fn target(id: &str) -> String {
    format!("jupter-sftp/{id}")
}

mod cred {
    use windows::{
        core::PWSTR,
        Win32::Security::Credentials::{CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC},
    };

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain([0]).collect()
    }

    pub fn save(target: &str, secret: &str) -> Result<(), String> {
        let mut t = wide(target);
        let mut blob = secret.as_bytes().to_vec();
        let c = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: PWSTR(t.as_mut_ptr()),
            CredentialBlobSize: blob.len() as u32,
            CredentialBlob: blob.as_mut_ptr(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            ..Default::default()
        };
        unsafe { CredWriteW(&c, 0) }.map_err(|e| format!("Não deu para guardar a senha no Windows: {}", e.message()))
    }

    pub fn load(target: &str) -> Option<String> {
        let t = wide(target);
        let mut p = std::ptr::null_mut();
        unsafe {
            CredReadW(windows::core::PCWSTR(t.as_ptr()), CRED_TYPE_GENERIC, None, &mut p).ok()?;
            let c = &*p;
            let s = String::from_utf8(std::slice::from_raw_parts(c.CredentialBlob, c.CredentialBlobSize as usize).to_vec()).ok();
            CredFree(p as _);
            s
        }
    }

    pub fn delete(target: &str) {
        let t = wide(target);
        unsafe {
            let _ = CredDeleteW(windows::core::PCWSTR(t.as_ptr()), CRED_TYPE_GENERIC, None);
        }
    }
}

fn connect(cfg: &Cfg, secret: Option<&str>) -> Result<(Session, String), String> {
    let addr = (cfg.host.as_str(), cfg.port).to_socket_addrs().map_err(|_| format!("Não achei o servidor {}.", cfg.host))?.next().ok_or("Endereço inválido.")?;
    let tcp = TcpStream::connect_timeout(&addr, Duration::from_secs(10)).map_err(|e| format!("Não conectou em {}:{}: {e}", cfg.host, cfg.port))?;
    let mut s = Session::new().map_err(|e| e.to_string())?;
    s.set_tcp_stream(tcp);
    s.set_timeout(30_000);
    s.handshake().map_err(|e| format!("Falha na conexão segura: {e}"))?;
    let hk = s.host_key_hash(HashType::Sha256).map(|h| h.iter().map(|b| format!("{b:02x}")).collect::<String>()).unwrap_or_default();
    if let Some(known) = &cfg.host_key {
        if *known != hk {
            return Err("A chave do servidor mudou desde a primeira conexão: pode ser interceptação. Remova e conecte o servidor de novo só se você confia na mudança.".into());
        }
    }
    let r = match &cfg.key {
        Some(k) => s.userauth_pubkey_file(&cfg.user, None, Path::new(k), secret.filter(|p| !p.is_empty())),
        None => s.userauth_password(&cfg.user, secret.ok_or("Falta a senha.")?),
    };
    r.map_err(|e| format!("Login recusado: {e}"))?;
    Ok((s, hk))
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Connected {
    host_key: String,
}

/// Registra o servidor e testa o login. `secret` (senha ou frase da chave), se vier, vai para o Gerenciador de Credenciais.
#[tauri::command]
pub async fn sftp_connect(id: String, host: String, port: u16, user: String, key: Option<String>, secret: Option<String>, host_key: Option<String>) -> Result<Connected, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cfg = Cfg { host, port, user, key, host_key };
        let s = secret.clone().or_else(|| cred::load(&target(&id)));
        let (sess, hk) = connect(&cfg, s.as_deref())?;
        if let Some(sec) = &secret {
            cred::save(&target(&id), sec)?;
        }
        let sftp = sess.sftp().map_err(|e| format!("O servidor não oferece SFTP: {e}"))?;
        let mut r = reg().lock().unwrap();
        r.cfg.insert(id.clone(), Cfg { host_key: Some(hk.clone()), ..cfg });
        r.live.insert(id, Arc::new(Mutex::new(sftp)));
        Ok(Connected { host_key: hk })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Servidor já conhecido (guardado pelo front): só registra, a conexão é feita no primeiro uso.
#[tauri::command]
pub fn sftp_register(id: String, host: String, port: u16, user: String, key: Option<String>, host_key: Option<String>) {
    reg().lock().unwrap().cfg.insert(id, Cfg { host, port, user, key, host_key });
}

/// Esquece o servidor e apaga a senha do Windows.
#[tauri::command]
pub fn sftp_forget(id: String) {
    cred::delete(&target(&id));
    let mut r = reg().lock().unwrap();
    r.cfg.remove(&id);
    r.live.remove(&id);
}

pub struct Sftp {
    id: String,
    inner: Arc<Mutex<Ssh2Sftp>>,
}

impl Sftp {
    pub fn open(id: &str) -> Result<Sftp, String> {
        let existing = {
            let r = reg().lock().unwrap();
            if let Some(l) = r.live.get(id) {
                Some(l.clone())
            } else if r.cfg.contains_key(id) {
                None
            } else {
                return Err("Servidor SFTP desconhecido: conecte-o de novo.".into());
            }
        };
        let inner = match existing {
            Some(l) => l,
            None => {
                let cfg = reg().lock().unwrap().cfg.get(id).cloned().unwrap();
                let (sess, _) = connect(&cfg, cred::load(&target(id)).as_deref())?;
                let l = Arc::new(Mutex::new(sess.sftp().map_err(|e| e.to_string())?));
                reg().lock().unwrap().live.insert(id.into(), l.clone());
                l
            }
        };
        Ok(Sftp { id: id.into(), inner })
    }

    /// erro de rede derruba a conexão guardada: o próximo uso conecta de novo
    fn run<T>(&self, f: impl FnOnce(&Ssh2Sftp) -> Result<T, ssh2::Error>) -> Result<T, String> {
        let r = f(&self.inner.lock().unwrap());
        r.map_err(|e| {
            if matches!(e.code(), ssh2::ErrorCode::Session(_)) {
                reg().lock().unwrap().live.remove(&self.id);
                return "Perdi a conexão com o servidor; tente de novo.".to_string();
            }
            match e.code() {
                ssh2::ErrorCode::SFTP(2) => "A pasta não existe: o item não está mais no servidor.".into(),
                ssh2::ErrorCode::SFTP(3) => "Sem permissão no servidor.".into(),
                _ => e.message().to_string(),
            }
        })
    }
}

pub fn remote(rel: &[String]) -> std::path::PathBuf {
    std::path::PathBuf::from(format!("/{}", rel.join("/")))
}

impl Backend for Sftp {
    fn list(&self, rel: &[String]) -> Result<Vec<Item>, String> {
        let rows = self.run(|s| s.readdir(&remote(rel)))?;
        Ok(rows
            .into_iter()
            .filter_map(|(p, st)| {
                let name = p.file_name()?.to_string_lossy().into_owned();
                Some(Item { name, is_dir: st.is_dir(), size: if st.is_dir() { 0 } else { st.size.unwrap_or(0) }, modified: st.mtime.map(|t| t * 1000) })
            })
            .filter(|i| i.name != "." && i.name != "..")
            .collect())
    }

    fn download(&self, rel: &[String], to: &Path) -> Result<(), String> {
        let mut f = self.run(|s| s.open(&remote(rel)))?;
        let mut out = std::fs::File::create(to).map_err(|e| e.to_string())?;
        let r = std::io::copy(&mut f, &mut out);
        if let Err(e) = r {
            drop(out);
            let _ = std::fs::remove_file(to);
            return Err(e.to_string());
        }
        Ok(())
    }

    fn upload(&self, dir: &[String], name: &str, from: &Path) -> Result<(), String> {
        let mut input = std::fs::File::open(from).map_err(|e| e.to_string())?;
        let mut path = dir.to_vec();
        path.push(name.into());
        let mut f = self.run(|s| s.create(&remote(&path)))?;
        let mut buf = vec![0u8; 256 * 1024];
        loop {
            let n = input.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 {
                return Ok(());
            }
            f.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        }
    }

    fn mkdir(&self, dir: &[String], name: &str) -> Result<(), String> {
        let mut p = dir.to_vec();
        p.push(name.into());
        self.run(|s| s.mkdir(&remote(&p), 0o755))
    }

    fn rename(&self, rel: &[String], name: &str) -> Result<(), String> {
        let mut to = rel.to_vec();
        *to.last_mut().ok_or("Sem item.")? = name.into();
        self.run(|s| s.rename(&remote(rel), &remote(&to), None))
    }

    fn remove(&self, rel: &[String]) -> Result<(), String> {
        let st = self.run(|s| s.lstat(&remote(rel)))?;
        if st.is_dir() {
            for c in self.list(rel)? {
                let mut r = rel.to_vec();
                r.push(c.name);
                self.remove(&r)?;
            }
            self.run(|s| s.rmdir(&remote(rel)))
        } else {
            self.run(|s| s.unlink(&remote(rel)))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn caminho_remoto() {
        assert_eq!(remote(&[]), Path::new("/"));
        assert_eq!(remote(&["home".into(), "a b".into()]), Path::new("/home/a b"));
    }

    #[test]
    fn servidor_desconhecido_recusa() {
        assert!(Sftp::open("nao-registrado").err().unwrap().contains("desconhecido"));
    }

    #[test]
    fn credencial_vai_e_volta() {
        let t = target(&format!("teste-{}", std::process::id()));
        cred::save(&t, "s3nh@ çã").unwrap();
        assert_eq!(cred::load(&t).as_deref(), Some("s3nh@ çã"));
        cred::delete(&t);
        assert_eq!(cred::load(&t), None);
    }
}
