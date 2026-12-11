//! "Usar o Jupter como explorador padrão": chaves só em HKCU (o usuário atual), com backup do que havia,
//! para pastas, discos e Win+E abrirem no Jupter. Desligar apaga o que foi criado e devolve o backup.

use windows_sys::Win32::Foundation::ERROR_SUCCESS;
use windows_sys::Win32::System::Registry::{
    HKEY_CURRENT_USER, RRF_RT_REG_SZ, RegDeleteKeyValueW, RegDeleteTreeW, RegGetValueW, RegSetKeyValueW, REG_SZ,
};

const VERB: &str = "jupter";
const BACKUP: &str = r"Software\Jupter\ExplorerBackup";
/// "Este Computador": é o que Win+E abre
const THIS_PC: &str = r"Software\Classes\CLSID\{52205fd8-5dfb-447d-801a-d0b52f2e83e1}\shell\opennewwindow";
const KINDS: [&str; 2] = ["Directory", "Drive"];

fn w(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}

/// Lê um valor texto de HKCU (`name` vazio = valor padrão).
fn get(key: &str, name: &str) -> Option<String> {
    let mut buf = vec![0u16; 1024];
    let mut len = (buf.len() * 2) as u32;
    let name_w = w(name);
    let r = unsafe {
        RegGetValueW(HKEY_CURRENT_USER, w(key).as_ptr(), if name.is_empty() { std::ptr::null() } else { name_w.as_ptr() }, RRF_RT_REG_SZ, std::ptr::null_mut(), buf.as_mut_ptr().cast(), &mut len)
    };
    (r == ERROR_SUCCESS).then(|| String::from_utf16_lossy(&buf[..(len as usize / 2).saturating_sub(1)]))
}

fn set(key: &str, name: &str, value: &str) -> Result<(), String> {
    let v = w(value);
    let name_w = w(name);
    let r = unsafe {
        RegSetKeyValueW(HKEY_CURRENT_USER, w(key).as_ptr(), if name.is_empty() { std::ptr::null() } else { name_w.as_ptr() }, REG_SZ, v.as_ptr().cast(), (v.len() * 2) as u32)
    };
    if r == ERROR_SUCCESS { Ok(()) } else { Err(format!("Não deu para gravar no registro ({key}): erro {r}")) }
}

fn del_value(key: &str, name: &str) {
    let name_w = w(name);
    unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, w(key).as_ptr(), if name.is_empty() { std::ptr::null() } else { name_w.as_ptr() }) };
}

fn del_tree(key: &str) {
    unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, w(key).as_ptr()) };
}

fn is_on() -> bool {
    get(r"Software\Classes\Directory\shell", "").as_deref() == Some(VERB)
}

#[tauri::command]
pub fn default_explorer_state() -> bool {
    is_on()
}

/// Liga ou desliga. Só liga no app instalado em Arquivos de Programas: apontar o Windows para um exe
/// que some (build de teste) deixaria as pastas sem abrir.
#[tauri::command]
pub fn set_default_explorer(on: bool) -> Result<bool, String> {
    if on == is_on() {
        return Ok(on);
    }
    if on {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let pf = std::env::var("ProgramFiles").unwrap_or_default();
        if pf.is_empty() || !exe.to_string_lossy().to_lowercase().starts_with(&pf.to_lowercase()) {
            return Err("Só dá para ligar no Jupter instalado (em Arquivos de Programas).".into());
        }
        let exe = exe.to_string_lossy();
        for k in KINDS {
            let shell = format!(r"Software\Classes\{k}\shell");
            // backup do verbo padrão de antes ("" = não havia)
            set(BACKUP, k, &get(&shell, "").unwrap_or_default())?;
            set(&format!(r"{shell}\{VERB}"), "", "Abrir no Jupter")?;
            set(&format!(r"{shell}\{VERB}\command"), "", &format!("\"{exe}\" \"%1\""))?;
            set(&shell, "", VERB)?;
        }
        set(&format!(r"{THIS_PC}\command"), "", &format!("\"{exe}\""))?;
        set(&format!(r"{THIS_PC}\command"), "DelegateExecute", "")?;
    } else {
        for k in KINDS {
            let shell = format!(r"Software\Classes\{k}\shell");
            match get(BACKUP, k).filter(|v| !v.is_empty()) {
                Some(prev) => set(&shell, "", &prev)?,
                None => del_value(&shell, ""),
            }
            del_tree(&format!(r"{shell}\{VERB}"));
        }
        del_tree(THIS_PC);
        del_tree(BACKUP);
    }
    Ok(is_on())
}

/// Pasta pedida na linha de comando (o Windows abrindo uma pasta no Jupter), se houver.
pub fn folder_arg(args: &[String]) -> Option<String> {
    args.iter().skip(1).find(|a| !a.starts_with('-') && std::path::Path::new(a).is_dir()).cloned()
}

#[tauri::command]
pub fn startup_folder() -> Option<String> {
    folder_arg(&std::env::args().collect::<Vec<_>>())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pasta_da_linha_de_comando() {
        let tmp = std::env::temp_dir().to_string_lossy().into_owned();
        assert_eq!(folder_arg(&["app.exe".into(), tmp.clone()]), Some(tmp.clone()));
        assert_eq!(folder_arg(&["app.exe".into(), "--x".into()]), None);
        assert_eq!(folder_arg(&["app.exe".into(), r"C:\nao\existe\mesmo".into()]), None);
    }

    #[test]
    fn registro_ida_e_volta_numa_chave_de_teste() {
        let k = r"Software\Jupter\Teste";
        set(k, "", "valor").unwrap();
        set(k, "x", "y").unwrap();
        assert_eq!(get(k, "").as_deref(), Some("valor"));
        assert_eq!(get(k, "x").as_deref(), Some("y"));
        del_value(k, "x");
        assert_eq!(get(k, "x"), None);
        del_tree(k);
        assert_eq!(get(k, ""), None);
    }
}
