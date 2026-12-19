//! Menu de contexto nativo do Windows (extensões instaladas: 7-Zip, antivírus…) e lista real de
//! programas de "Abrir com" (SHAssocEnumHandlers).

use serde::Serialize;
use windows::{
    Win32::{
        Foundation::{HWND, POINT},
        Graphics::Gdi::*,
        System::Com::{CoInitializeEx, CoTaskMemFree, IDataObject, COINIT_APARTMENTTHREADED},
        UI::{
            Shell::{Common::ITEMIDLIST, *},
            WindowsAndMessaging::*,
        },
    },
    core::{HSTRING, PCSTR, PWSTR},
};

fn init() {
    // threads reaproveitadas devolvem S_FALSE: sem problema
    unsafe { let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED); }
}

fn parent_of(p: &str) -> &str {
    p.rfind(['\\', '/']).map_or("", |i| &p[..i])
}

/// Menu do shell para itens da mesma pasta, na posição do cursor; devolve ao escolher um comando.
fn show_menu(hwnd: HWND, paths: &[String]) -> Result<(), String> {
    if paths.is_empty() || paths.iter().any(|p| !parent_of(p).eq_ignore_ascii_case(parent_of(&paths[0]))) {
        return Err("O menu do Windows só abre para itens da mesma pasta.".into());
    }
    init();
    let e = |e: windows::core::Error| format!("Menu do Windows: {e}");
    unsafe {
        let mut abs = vec![];
        for p in paths {
            let mut pidl = std::ptr::null_mut();
            SHParseDisplayName(&HSTRING::from(p.replace('/', "\\")), None, &mut pidl, 0, None).map_err(e)?;
            abs.push(pidl);
        }
        let mut last = std::ptr::null_mut();
        let folder: IShellFolder = SHBindToParent(abs[0], Some(&mut last as *mut _)).map_err(e)?;
        let mut children = vec![last as *const ITEMIDLIST];
        for a in &abs[1..] {
            children.push(ILFindLastID(*a) as *const ITEMIDLIST);
        }
        let cm: IContextMenu = folder.GetUIObjectOf(hwnd, &children, None).map_err(e)?;
        let menu = CreatePopupMenu().map_err(e)?;
        cm.QueryContextMenu(menu, 0, 1, 0x7FFF, CMF_NORMAL).ok().map_err(e)?;
        let mut pt = POINT::default();
        let _ = GetCursorPos(&mut pt);
        let _ = SetForegroundWindow(hwnd);
        let id = TrackPopupMenuEx(menu, (TPM_RETURNCMD | TPM_RIGHTBUTTON).0, pt.x, pt.y, hwnd, None).0;
        let _ = DestroyMenu(menu);
        let r = if id > 0 {
            let info = CMINVOKECOMMANDINFO {
                cbSize: size_of::<CMINVOKECOMMANDINFO>() as u32,
                hwnd,
                lpVerb: PCSTR((id - 1) as usize as *const u8),
                nShow: SW_SHOWNORMAL.0,
                ..Default::default()
            };
            cm.InvokeCommand(&info).map_err(e)
        } else {
            Ok(())
        };
        for a in abs {
            CoTaskMemFree(Some(a as *const _));
        }
        r
    }
}

#[tauri::command]
pub async fn shell_menu(window: tauri::WebviewWindow, paths: Vec<String>) -> Result<(), String> {
    let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
    let (tx, rx) = std::sync::mpsc::channel();
    // o menu precisa da thread que cria a janela (fila de mensagens)
    window
        .run_on_main_thread(move || {
            let _ = tx.send(show_menu(HWND(hwnd as *mut _), &paths));
        })
        .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || rx.recv().unwrap_or(Ok(())))
        .await
        .map_err(|e| e.to_string())?
}

#[derive(Serialize, Debug)]
pub struct Handler {
    /// nome interno (chave para abrir)
    pub id: String,
    pub name: String,
    /// PNG em data URL, vazio se não deu para extrair
    pub icon: String,
}

fn take(p: PWSTR) -> String {
    if p.is_null() {
        return String::new();
    }
    let s = unsafe { p.to_string().unwrap_or_default() };
    unsafe { CoTaskMemFree(Some(p.0 as *const _)) };
    s
}

fn b64(bytes: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut s = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for c in bytes.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        for i in 0..4 {
            if i <= c.len() { s.push(T[(n >> (18 - 6 * i) & 63) as usize] as char) } else { s.push('=') }
        }
    }
    s
}

/// Ícone "caminho,índice" do handler como PNG em data URL.
fn icon_png(loc: &str, idx: i32) -> Option<String> {
    use windows::Win32::UI::Shell::ExtractIconExW;
    let mut big = HICON::default();
    let n = unsafe { ExtractIconExW(&HSTRING::from(loc), idx, Some(&mut big), None, 1) };
    if n == 0 || big.is_invalid() {
        return None;
    }
    unsafe {
        let mut ii = ICONINFO::default();
        let ok = GetIconInfo(big, &mut ii).is_ok();
        let _ = DestroyIcon(big);
        if !ok {
            return None;
        }
        let mut bm = BITMAP::default();
        GetObjectW(ii.hbmColor.into(), size_of::<BITMAP>() as i32, Some((&raw mut bm).cast()));
        let (w, h) = (bm.bmWidth, bm.bmHeight);
        let mut bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER { biSize: size_of::<BITMAPINFOHEADER>() as u32, biWidth: w, biHeight: -h, biPlanes: 1, biBitCount: 32, ..Default::default() },
            ..Default::default()
        };
        let mut px = vec![0u8; (w * h * 4) as usize];
        let dc = CreateCompatibleDC(None);
        let lines = GetDIBits(dc, ii.hbmColor, 0, h as u32, Some(px.as_mut_ptr().cast()), &mut bmi, DIB_RGB_COLORS);
        let _ = DeleteDC(dc);
        let _ = DeleteObject(ii.hbmColor.into());
        let _ = DeleteObject(ii.hbmMask.into());
        if lines == 0 {
            return None;
        }
        let opaque = px.chunks_exact(4).all(|p| p[3] == 0);
        for p in px.chunks_exact_mut(4) {
            p.swap(0, 2);
            if opaque { p[3] = 255 }
        }
        let img = image::RgbaImage::from_raw(w as u32, h as u32, px)?;
        let mut out = std::io::Cursor::new(vec![]);
        img.write_to(&mut out, image::ImageFormat::Png).ok()?;
        Some(format!("data:image/png;base64,{}", b64(&out.into_inner())))
    }
}

fn ext_of(path: &str) -> String {
    let name = path.rsplit(['\\', '/']).next().unwrap_or(path);
    name.rfind('.').map_or(String::new(), |i| name[i..].to_string())
}

fn each_handler(ext: &str, mut f: impl FnMut(IAssocHandler) -> bool) -> windows::core::Result<()> {
    init();
    unsafe {
        let en = SHAssocEnumHandlers(&HSTRING::from(ext), ASSOC_FILTER_RECOMMENDED)?;
        loop {
            let mut h = [None];
            let mut n = 0;
            if en.Next(&mut h, Some(&mut n)).is_err() || n == 0 {
                return Ok(());
            }
            if let Some(h) = h[0].take() {
                if f(h) {
                    return Ok(());
                }
            }
        }
    }
}

fn handlers(path: &str) -> Result<Vec<Handler>, String> {
    let mut out = vec![];
    each_handler(&ext_of(path), |h| unsafe {
        let id = h.GetName().map(take).unwrap_or_default();
        let name = h.GetUIName().map(take).unwrap_or_default();
        let mut loc = PWSTR::null();
        let mut idx = 0;
        let icon = if h.GetIconLocation(&mut loc, &mut idx).is_ok() { icon_png(&take(loc), idx).unwrap_or_default() } else { String::new() };
        if !id.is_empty() && !name.is_empty() {
            out.push(Handler { id, name, icon });
        }
        false
    })
    .map_err(|e| format!("Não consegui listar os programas: {e}"))?;
    Ok(out)
}

fn run_handler(path: &str, id: &str) -> Result<(), String> {
    let mut res = Err("Esse programa não está mais disponível.".to_string());
    each_handler(&ext_of(path), |h| unsafe {
        if h.GetName().map(take).unwrap_or_default() != id {
            return false;
        }
        res = (|| {
            let item: IShellItem = SHCreateItemFromParsingName(&HSTRING::from(path), None).map_err(|e| e.to_string())?;
            let data: IDataObject = item.BindToHandler(None, &BHID_DataObject).map_err(|e| e.to_string())?;
            h.CreateInvoker(&data).and_then(|i| i.Invoke()).map_err(|e| format!("Não foi possível abrir: {e}"))
        })();
        true
    })
    .map_err(|e| e.to_string())?;
    res
}

#[tauri::command]
pub async fn open_handlers(path: String) -> Result<Vec<Handler>, String> {
    tauri::async_runtime::spawn_blocking(move || handlers(&path)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn open_with_handler(path: String, id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || run_handler(&path, &id)).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lista_programas_do_txt() {
        let l = handlers("a.txt").unwrap();
        assert!(!l.is_empty());
        assert!(l.iter().all(|h| !h.id.is_empty() && !h.name.is_empty()));
    }

    #[test]
    fn base64_e_pasta_pai() {
        assert_eq!(b64(b"abcd"), "YWJjZA==");
        assert_eq!(parent_of(r"C:\a\b.txt"), r"C:\a");
        assert_eq!(ext_of(r"C:\a\b.tar.gz"), ".gz");
    }
}
