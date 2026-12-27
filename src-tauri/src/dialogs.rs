//! Janelas "Abrir" e "Salvar como" do Windows, para escolher imagem de fundo e pastas e salvar temas.
use windows::{
    Win32::{
        Foundation::{ERROR_CANCELLED, HWND},
        System::Com::{CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx, CoTaskMemFree},
        UI::Shell::{Common::COMDLG_FILTERSPEC, FileOpenDialog, FileSaveDialog, FOS_PICKFOLDERS, IFileDialog, SIGDN_FILESYSPATH},
    },
    core::{HSTRING, PCWSTR, w},
};

/// `spec` vazio: escolhe pasta. `save`: nome sugerido (abre "Salvar como"). None se a pessoa cancelou.
fn ask(owner: isize, what: &str, spec: &str, save: Option<&str>) -> windows::core::Result<Option<String>> {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let d: IFileDialog = CoCreateInstance(if save.is_some() { &FileSaveDialog } else { &FileOpenDialog }, None, CLSCTX_INPROC_SERVER)?;
        let (what, spec) = (HSTRING::from(what), HSTRING::from(spec));
        if spec.is_empty() {
            d.SetOptions(d.GetOptions()? | FOS_PICKFOLDERS)?;
        } else {
            d.SetFileTypes(&[COMDLG_FILTERSPEC { pszName: PCWSTR(what.as_ptr()), pszSpec: PCWSTR(spec.as_ptr()) }])?;
        }
        if let Some(name) = save {
            d.SetFileName(&HSTRING::from(name))?;
            d.SetDefaultExtension(w!("json"))?;
        }
        match d.Show(Some(HWND(owner as _))) {
            Err(e) if e.code() == ERROR_CANCELLED.to_hresult() => return Ok(None),
            r => r?,
        }
        let p = d.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?;
        let s = p.to_string().ok();
        CoTaskMemFree(Some(p.0 as _));
        Ok(s)
    }
}

/// Numa thread própria: a janela do Windows precisa de STA e as do pool podem já ser MTA.
async fn show(window: tauri::Window, what: &'static str, spec: &'static str, save: Option<String>) -> Result<Option<String>, String> {
    let owner = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
    tauri::async_runtime::spawn_blocking(move || {
        std::thread::spawn(move || ask(owner, what, spec, save.as_deref())).join()
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|_| "A janela de arquivos falhou.".to_string())?
    .map_err(|e| format!("Não deu para abrir a janela de arquivos: {e}"))
}

#[tauri::command]
pub async fn pick_image(window: tauri::Window) -> Result<Option<String>, String> {
    show(window, "Imagens", "*.jpg;*.jpeg;*.png;*.webp;*.avif;*.gif;*.bmp", None).await
}

#[tauri::command]
pub async fn pick_folder(window: tauri::Window) -> Result<Option<String>, String> {
    show(window, "", "", None).await
}

#[tauri::command]
pub async fn save_theme(window: tauri::Window, name: String, json: String) -> Result<Option<String>, String> {
    let Some(path) = show(window, "Tema do Jupter", "*.json", Some(file_name(&name))).await? else { return Ok(None) };
    std::fs::write(&path, json).map_err(|e| format!("Não deu para gravar o tema: {e}"))?;
    Ok(Some(path))
}

fn file_name(theme: &str) -> String {
    let clean: String = theme.chars().map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { '_' } else { c }).collect();
    format!("{}.jupter-tema.json", clean.trim())
}

#[cfg(test)]
mod tests {
    #[test]
    fn nome_de_arquivo_valido() {
        assert_eq!(super::file_name(" Noite: 1/2 "), "Noite_ 1_2.jupter-tema.json");
    }
}
