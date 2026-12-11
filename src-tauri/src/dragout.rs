//! Arrastar arquivos do app para outros programas com o arrasto do próprio Windows (SHDoDragDrop):
//! leva os arquivos de verdade, com o ícone do sistema, e só como cópia ou atalho, nunca mover.

use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{CoTaskMemFree, IDataObject};
use windows::Win32::System::Ole::{DROPEFFECT_COPY, DROPEFFECT_LINK};
use windows::Win32::UI::Shell::Common::ITEMIDLIST;
use windows::Win32::UI::Shell::{BHID_DataObject, IShellItemArray, SHCreateShellItemArrayFromIDLists, SHDoDragDrop, SHParseDisplayName};
use windows::core::HSTRING;

#[tauri::command]
pub fn drag_out(window: tauri::WebviewWindow, paths: Vec<String>) -> Result<(), String> {
    if paths.is_empty() || paths.iter().any(|p| !std::path::Path::new(p).exists()) {
        return Err("O arquivo não existe mais.".into());
    }
    let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
    // o arrasto OLE precisa da thread da janela (STA), com o botão do mouse ainda apertado
    window
        .run_on_main_thread(move || {
            if let Err(e) = unsafe { drag(HWND(hwnd as _), &paths) } {
                eprintln!("arrastar para fora falhou: {e}");
            }
        })
        .map_err(|e| e.to_string())
}

unsafe fn drag(hwnd: HWND, paths: &[String]) -> windows::core::Result<()> {
    let mut pidls: Vec<*mut ITEMIDLIST> = Vec::with_capacity(paths.len());
    let result = (|| unsafe {
        for p in paths {
            let mut pidl = std::ptr::null_mut();
            SHParseDisplayName(&HSTRING::from(p.as_str()), None, &mut pidl, 0, None)?;
            pidls.push(pidl);
        }
        let list: Vec<*const ITEMIDLIST> = pidls.iter().map(|&p| p as *const _).collect();
        let items: IShellItemArray = SHCreateShellItemArrayFromIDLists(&list)?;
        let data: IDataObject = items.BindToHandler(None, &BHID_DataObject)?;
        SHDoDragDrop(Some(hwnd), &data, None, DROPEFFECT_COPY | DROPEFFECT_LINK)?;
        Ok(())
    })();
    for p in pidls {
        unsafe { CoTaskMemFree(Some(p as *const _)) };
    }
    result
}
