use std::{os::windows::process::CommandExt, path::Path, process::Command};

const CREATE_NEW_CONSOLE: u32 = 0x10;

/// `%APPDATA%\x` e `~\x` → caminho real. Variável que não existe fica como está (igual ao cmd).
fn expand(path: &str, var: impl Fn(&str) -> Option<String>) -> String {
    let mut s = path.trim().to_string();
    if s == "~" || s.starts_with("~\\") || s.starts_with("~/") {
        if let Some(home) = var("USERPROFILE") {
            s = home + &s[1..];
        }
    }
    let mut out = String::new();
    let mut rest = s.as_str();
    while let Some(i) = rest.find('%') {
        let after = &rest[i + 1..];
        if let Some(j) = after.find('%') {
            let name = &after[..j];
            if !name.is_empty() && !name.contains(['\\', '/']) {
                if let Some(v) = var(name) {
                    out.push_str(&rest[..i]);
                    out.push_str(&v);
                    rest = &after[j + 1..];
                    continue;
                }
            }
        }
        out.push_str(&rest[..=i]);
        rest = after;
    }
    out.push_str(rest);
    out
}

#[tauri::command]
pub fn expand_path(path: String) -> String {
    expand(&path, |n| std::env::var(n).ok())
}

/// Windows Terminal na pasta; sem ele, PowerShell numa janela nova.
#[tauri::command]
pub fn open_terminal(dir: String) -> Result<(), String> {
    if !Path::new(&dir).is_dir() {
        return Err(format!("A pasta não existe: {dir}"));
    }
    // o wt usa ";" para separar comandos
    if Command::new("wt.exe").args(["-d", &dir.replace(';', "\\;")]).spawn().is_ok() {
        return Ok(());
    }
    Command::new("powershell.exe")
        .arg("-NoExit")
        .current_dir(&dir)
        .creation_flags(CREATE_NEW_CONSOLE)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Não deu para abrir o terminal: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(n: &str) -> Option<String> {
        match n.to_lowercase().as_str() {
            "appdata" => Some("C:\\Users\\a\\AppData\\Roaming".into()),
            "userprofile" => Some("C:\\Users\\a".into()),
            _ => None,
        }
    }

    #[test]
    fn expande_variaveis_e_til() {
        assert_eq!(expand("%APPDATA%\\Code", env), "C:\\Users\\a\\AppData\\Roaming\\Code");
        assert_eq!(expand("%appdata%", env), "C:\\Users\\a\\AppData\\Roaming");
        assert_eq!(expand("~\\Downloads", env), "C:\\Users\\a\\Downloads");
        assert_eq!(expand("~", env), "C:\\Users\\a");
        assert_eq!(expand("%USERPROFILE%\\%APPDATA%", env), "C:\\Users\\a\\C:\\Users\\a\\AppData\\Roaming");
        // desconhecida, vazia ou um "%" solto ficam como estão
        assert_eq!(expand("%NADA%\\x", env), "%NADA%\\x");
        assert_eq!(expand("D:\\100%\\b", env), "D:\\100%\\b");
        assert_eq!(expand("D:\\50%%", env), "D:\\50%%");
        assert_eq!(expand("D:\\a~b", env), "D:\\a~b");
    }
}
