//! Servidor SFTP como disco (`sftp://<servidor>/pasta/arquivo`). Biblioteca: russh (Rust puro). A libssh2 com a
//! criptografia do Windows não lia chave no formato atual do ssh-keygen nem ed25519. O resto do app é síncrono: `wait` espera a resposta.
//! A senha (ou a frase da chave) fica só no Gerenciador de Credenciais do Windows; o front guarda host, porta, usuário e a impressão digital do servidor.

use crate::vfs::{Backend, Item};
use russh::client::{self, AuthResult, Handle};
use russh::keys::{Algorithm, EcdsaCurve, HashAlg, PrivateKeyWithHashAlg, PublicKeyOrCertificate};
use russh_sftp::{client::{error::Error as SftpError, SftpSession}, protocol::{OpenFlags, StatusCode}};
use std::borrow::Cow;
use std::collections::HashMap;
use std::future::Future;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

/// Só chamar de uma thread de `spawn_blocking` (dentro do runtime daria pânico).
fn wait<T>(f: impl Future<Output = T>) -> T {
    tauri::async_runtime::block_on(f)
}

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
    live: HashMap<String, Arc<Conn>>,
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

struct Conn {
    ssh: Handle<Client>,
    sftp: SftpSession,
}

/// Guarda a impressão digital do servidor e recusa a que não for a conhecida.
struct Client {
    known: Option<String>,
    seen: Arc<Mutex<String>>,
}

impl client::Handler for Client {
    type Error = russh::Error;

    async fn check_server_key(&mut self, key: &PublicKeyOrCertificate) -> Result<bool, russh::Error> {
        let PublicKeyOrCertificate::PublicKey { key, .. } = key else { return Ok(false) };
        let hk: String = key.fingerprint(HashAlg::Sha256).as_bytes().iter().map(|b| format!("{b:02x}")).collect();
        let ok = self.known.as_ref().is_none_or(|k| *k == hk);
        *self.seen.lock().unwrap() = hk;
        Ok(ok)
    }
}

async fn connect(cfg: &Cfg, secret: Option<&str>) -> Result<(Conn, String), String> {
    // Um servidor tem várias chaves e mostra uma, conforme o que pedimos. Se não for a guardada, pede os outros
    // tipos antes de desconfiar (a guardada pode ser ECDSA ou RSA, que a biblioteca antiga preferia).
    let kinds: [Option<Vec<Algorithm>>; 4] = [
        None,
        Some([EcdsaCurve::NistP256, EcdsaCurve::NistP384, EcdsaCurve::NistP521].map(|curve| Algorithm::Ecdsa { curve }).to_vec()),
        Some([Some(HashAlg::Sha512), Some(HashAlg::Sha256), None].map(|hash| Algorithm::Rsa { hash }).to_vec()),
        Some(vec![Algorithm::Ed25519]),
    ];
    let mut changed = false;
    for kind in kinds {
        let mut conf = client::Config::default();
        conf.keepalive_interval = Some(Duration::from_secs(30));
        conf.nodelay = true;
        if let Some(k) = kind {
            conf.preferred.key = Cow::Owned(k);
        }
        let seen = Arc::new(Mutex::new(String::new()));
        let hello = client::connect(Arc::new(conf), (cfg.host.as_str(), cfg.port), Client { known: cfg.host_key.clone(), seen: seen.clone() });
        let r = tokio::time::timeout(Duration::from_secs(15), hello).await.map_err(|_| format!("Não conectou em {}:{}: o servidor não respondeu.", cfg.host, cfg.port))?;
        let hk = seen.lock().unwrap().clone();
        match r {
            Ok(ssh) => return Ok((login(ssh, cfg, secret).await?, hk)),
            Err(russh::Error::UnknownKey) => changed = true,
            Err(_) if changed => {} // o servidor não tem chave deste tipo
            Err(russh::Error::IO(e)) => return Err(format!("Não conectou em {}:{}: {e}", cfg.host, cfg.port)),
            Err(e) => return Err(format!("Falha na conexão segura: {e}")),
        }
    }
    Err("A chave do servidor mudou desde a primeira conexão: pode ser interceptação. Remova e conecte o servidor de novo só se você confia na mudança.".into())
}

async fn login(mut ssh: Handle<Client>, cfg: &Cfg, secret: Option<&str>) -> Result<Conn, String> {
    let secret = secret.filter(|p| !p.is_empty());
    let r = match &cfg.key {
        Some(path) => {
            let key = russh::keys::load_secret_key(path, secret).map_err(|e| match e {
                russh::keys::Error::KeyIsEncrypted => "Esta chave tem frase: preencha a frase da chave.".to_string(),
                e => format!("Não consegui ler a chave (a frase está certa?): {e}"),
            })?;
            let hash = ssh.best_supported_rsa_hash().await.ok().flatten().flatten();
            ssh.authenticate_publickey(&cfg.user, PrivateKeyWithHashAlg::new(Arc::new(key), hash)).await
        }
        None => ssh.authenticate_password(&cfg.user, secret.ok_or("Falta a senha.")?).await,
    };
    match r {
        Ok(AuthResult::Success) => {}
        Ok(_) => return Err(format!("Login recusado: confira o usuário e a {}.", if cfg.key.is_some() { "chave" } else { "senha" })),
        Err(e) => return Err(format!("Login recusado: {e}")),
    }
    let no_sftp = |e: String| format!("O servidor não oferece SFTP: {e}");
    let ch = ssh.channel_open_session().await.map_err(|e| no_sftp(e.to_string()))?;
    ch.request_subsystem(true, "sftp").await.map_err(|e| no_sftp(e.to_string()))?;
    let sftp = SftpSession::new(ch.into_stream()).await.map_err(|e| no_sftp(e.to_string()))?;
    sftp.set_timeout(30);
    Ok(Conn { ssh, sftp })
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
        let (conn, hk) = wait(connect(&cfg, s.as_deref()))?;
        if let Some(sec) = &secret {
            cred::save(&target(&id), sec)?;
        }
        let mut r = reg().lock().unwrap();
        r.cfg.insert(id.clone(), Cfg { host_key: Some(hk.clone()), ..cfg });
        r.live.insert(id, Arc::new(conn));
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
    inner: Arc<Conn>,
}

impl Sftp {
    pub fn open(id: &str) -> Result<Sftp, String> {
        let existing = {
            let r = reg().lock().unwrap();
            if let Some(l) = r.live.get(id).filter(|l| !l.ssh.is_closed()) {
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
                let l = Arc::new(wait(connect(&cfg, cred::load(&target(id)).as_deref()))?.0);
                reg().lock().unwrap().live.insert(id.into(), l.clone());
                l
            }
        };
        Ok(Sftp { id: id.into(), inner })
    }

    /// erro de rede derruba a conexão guardada: o próximo uso conecta de novo
    fn msg(&self, e: SftpError) -> String {
        match e {
            SftpError::Status(st) => match st.status_code {
                StatusCode::NoSuchFile => "A pasta não existe: o item não está mais no servidor.".into(),
                StatusCode::PermissionDenied => "Sem permissão no servidor.".into(),
                c => format!("O servidor recusou: {}", if st.error_message.is_empty() { c.to_string() } else { st.error_message }),
            },
            _ => {
                reg().lock().unwrap().live.remove(&self.id);
                "Perdi a conexão com o servidor; tente de novo.".into()
            }
        }
    }

    fn run<T>(&self, f: impl Future<Output = Result<T, SftpError>>) -> Result<T, String> {
        wait(f).map_err(|e| self.msg(e))
    }
}

pub fn remote(rel: &[String]) -> String {
    format!("/{}", rel.join("/"))
}

const CHUNK: usize = 256 * 1024;

impl Backend for Sftp {
    fn list(&self, rel: &[String]) -> Result<Vec<Item>, String> {
        let dir = remote(rel);
        let s = &self.inner.sftp;
        let rows = self.run(s.read_dir(&dir))?;
        let mut out = vec![];
        for r in rows {
            let (name, mut st) = (r.file_name(), r.metadata());
            if name == "." || name == ".." {
                continue;
            }
            if st.is_symlink() {
                // atalho para pasta abre como pasta; quebrado aparece como arquivo
                let mut p = rel.to_vec();
                p.push(name.clone());
                st = wait(s.metadata(remote(&p))).unwrap_or(st);
            }
            out.push(Item { is_dir: st.is_dir(), size: if st.is_dir() { 0 } else { st.size.unwrap_or(0) }, modified: st.mtime.map(|t| t as u64 * 1000), name });
        }
        Ok(out)
    }

    fn download(&self, rel: &[String], to: &Path) -> Result<(), String> {
        let mut f = self.run(self.inner.sftp.open(remote(rel)))?;
        let mut out = std::fs::File::create(to).map_err(|e| e.to_string())?;
        let mut buf = vec![0u8; CHUNK];
        let r = loop {
            match wait(f.read(&mut buf)) {
                Ok(0) => break Ok(()),
                Ok(n) => if let Err(e) = out.write_all(&buf[..n]) { break Err(e.to_string()) },
                Err(e) => break Err(self.msg(e.into())),
            }
        };
        if r.is_err() {
            drop(out);
            let _ = std::fs::remove_file(to);
        }
        r
    }

    /// Só cria: se o nome já existe, o servidor recusa em vez de perder o arquivo de lá. O que ficou pela metade sai.
    fn upload(&self, dir: &[String], name: &str, from: &Path) -> Result<(), String> {
        let mut input = std::fs::File::open(from).map_err(|e| e.to_string())?;
        let mut path = dir.to_vec();
        path.push(name.into());
        let path = remote(&path);
        let mut f = self.run(self.inner.sftp.open_with_flags(&path, OpenFlags::CREATE | OpenFlags::EXCLUDE | OpenFlags::WRITE))?;
        let mut buf = vec![0u8; CHUNK];
        let r = loop {
            match input.read(&mut buf) {
                Ok(0) => break wait(f.close()).map_err(|e| self.msg(e.into())),
                Ok(n) => if let Err(e) = wait(f.write_all(&buf[..n])) { break Err(self.msg(e.into())) },
                Err(e) => break Err(e.to_string()),
            }
        };
        if r.is_err() {
            let _ = wait(self.inner.sftp.remove_file(&path));
        }
        r
    }

    fn mkdir(&self, dir: &[String], name: &str) -> Result<(), String> {
        let mut p = dir.to_vec();
        p.push(name.into());
        self.run(self.inner.sftp.create_dir(remote(&p)))
    }

    fn rename(&self, rel: &[String], name: &str) -> Result<(), String> {
        let mut to = rel.to_vec();
        *to.last_mut().ok_or("Sem item.")? = name.into();
        self.run(self.inner.sftp.rename(remote(rel), remote(&to)))
    }

    fn remove(&self, rel: &[String]) -> Result<(), String> {
        // lstat: de um atalho apaga só o atalho, nunca a pasta para onde ele aponta
        let st = self.run(self.inner.sftp.symlink_metadata(remote(rel)))?;
        if st.is_dir() {
            for c in self.list(rel)? {
                let mut r = rel.to_vec();
                r.push(c.name);
                self.remove(&r)?;
            }
            self.run(self.inner.sftp.remove_dir(remote(rel)))
        } else {
            self.run(self.inner.sftp.remove_file(remote(rel)))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn caminho_remoto() {
        assert_eq!(remote(&[]), "/");
        assert_eq!(remote(&["home".into(), "a b".into()]), "/home/a b");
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
