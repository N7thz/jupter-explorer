//! Status do git da pasta aberta, pelo git da linha de comando, com prazo curto: sem git, fora de repositório ou lento demais, devolve vazio.
use serde::Serialize;
use std::collections::HashMap;
use std::io::Read;
use std::os::windows::process::CommandExt;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const PRAZO: Duration = Duration::from_millis(1500);

#[derive(Serialize, Default, Debug, PartialEq)]
pub struct GitStatus {
    branch: Option<String>,
    /// Nome do filho direto (minúsculo) → "M" modificado, "N" novo, "I" ignorado, "C" pasta com mudanças dentro.
    marks: HashMap<String, String>,
}

/// Roda o git em `dir` e devolve o stdout; None se falhou ou passou do prazo.
fn git(dir: &str, args: &[&str]) -> Option<Vec<u8>> {
    let mut child = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .env("GIT_OPTIONAL_LOCKS", "0") // não disputa o index.lock com o git da pessoa
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .ok()?;
    let mut out = child.stdout.take()?;
    // lê numa thread: com o pipe cheio o git pararia antes de terminar
    let reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        out.read_to_end(&mut buf).map(|_| buf).ok()
    });
    let fim = Instant::now() + PRAZO;
    loop {
        match child.try_wait() {
            Ok(Some(s)) if s.success() => return reader.join().ok().flatten(),
            Ok(Some(_)) | Err(_) => return None,
            Ok(None) if Instant::now() >= fim => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(15)),
        }
    }
}

fn rank(m: &str) -> u8 {
    match m {
        "M" => 4,
        "N" => 3,
        "C" => 2,
        _ => 1,
    }
}

/// `status --porcelain=v1 -z -b` → branch e marcas dos filhos diretos da pasta cujo caminho no repositório é `prefix` ("" na raiz, "src/" numa subpasta).
fn parse(out: &[u8], prefix: &str) -> GitStatus {
    let mut st = GitStatus::default();
    let text = String::from_utf8_lossy(out);
    let mut parts = text.split('\0');
    while let Some(e) = parts.next() {
        if e.len() < 3 {
            continue;
        }
        let (xy, path) = (&e[..2], &e[3..]);
        if xy == "##" {
            // "main...origin/main [à frente 1]", "No commits yet on main", "HEAD (no branch)"
            let b = path.strip_prefix("No commits yet on ").unwrap_or(path);
            let b = b.split("...").next().unwrap_or(b).split(' ').next().unwrap_or(b);
            st.branch = Some(if b == "HEAD" { "HEAD solto".into() } else { b.to_string() });
            continue;
        }
        if xy.contains('R') || xy.contains('C') {
            parts.next(); // o -z põe o nome antigo do renomeado na entrada seguinte
        }
        let Some(rel) = path.strip_prefix(prefix) else { continue };
        let (child, nested) = match rel.trim_end_matches('/').split_once('/') {
            Some((c, _)) => (c, true),
            None => (rel.trim_end_matches('/'), false),
        };
        if child.is_empty() {
            continue;
        }
        let mark = match xy {
            "!!" if nested => continue, // ignorado lá dentro não diz nada da pasta
            "!!" => "I",
            _ if nested => "C",
            "??" => "N",
            _ if xy.contains('A') => "N",
            _ => "M",
        };
        let key = child.to_lowercase();
        if st.marks.get(&key).is_none_or(|old| rank(old) < rank(mark)) {
            st.marks.insert(key, mark.into());
        }
    }
    st
}

fn status(dir: &str) -> GitStatus {
    let Some(prefix) = git(dir, &["rev-parse", "--show-prefix"]) else { return GitStatus::default() };
    let prefix = String::from_utf8_lossy(&prefix).trim().to_string();
    let Some(out) = git(dir, &["status", "--porcelain=v1", "-z", "-b", "--ignored=matching", "-unormal", "--", "."]) else {
        return GitStatus::default();
    };
    parse(&out, &prefix)
}

#[tauri::command]
pub async fn git_status(dir: String) -> GitStatus {
    tauri::async_runtime::spawn_blocking(move || status(&dir)).await.unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn marca_filhos_diretos() {
        let out = b"## main...origin/main [ahead 1]\0 M src/a.ts\0?? src/novo.ts\0A  src/b.ts\0 M src/sub/c.ts\0!! src/dist/\0R  src/x.ts\0src/velho.ts\0 M README.md\0";
        let st = parse(out, "src/");
        assert_eq!(st.branch.as_deref(), Some("main"));
        assert_eq!(st.marks["a.ts"], "M");
        assert_eq!(st.marks["novo.ts"], "N");
        assert_eq!(st.marks["b.ts"], "N");
        assert_eq!(st.marks["sub"], "C");
        assert_eq!(st.marks["dist"], "I");
        assert_eq!(st.marks["x.ts"], "M");
        assert!(!st.marks.contains_key("velho.ts") && !st.marks.contains_key("readme.md"));
    }

    #[test]
    fn raiz_e_repositorio_novo() {
        let st = parse(b"## No commits yet on main\0?? Pasta/\0", "");
        assert_eq!(st.branch.as_deref(), Some("main"));
        assert_eq!(st.marks["pasta"], "N");
    }

    #[test]
    fn fora_de_repositorio_fica_vazio() {
        let dir = std::env::temp_dir().join("jupter-git-fora");
        std::fs::create_dir_all(&dir).unwrap();
        // o temp pode estar dentro de um repo em alguma máquina; aqui basta não travar nem dar pânico
        let _ = status(dir.to_str().unwrap());
    }
}
