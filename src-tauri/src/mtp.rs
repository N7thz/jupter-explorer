//! Celular/câmera por MTP, pelo Windows Portable Devices (COM). Cada operação abre o aparelho, faz o serviço e fecha.
//! Não testado com aparelho real nesta máquina: o que dá para validar sem ele (caminho virtual) está em vfs.rs.

use crate::vfs::{enc, Backend, Device, Item};
use std::path::Path;
use windows::{
    core::{w, PCWSTR, PWSTR},
    Win32::{
        Devices::PortableDevices::*,
        System::Com::{CoCreateInstance, CoInitializeEx, CoTaskMemFree, IStream, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, STGC_DEFAULT},
        System::Com::StructuredStorage::{PropVariantToDouble, PROPVARIANT},
    },
};

fn err(e: windows::core::Error) -> String {
    let c = e.code().0 as u32;
    match c {
        0x80270005 | 0x800710D9 | 0x80070490 => "A pasta não existe: o aparelho foi desconectado.".into(),
        0x80070005 => "O aparelho recusou o acesso: destrave o celular e escolha “Transferir arquivos” (MTP) na notificação USB.".into(),
        _ => format!("Falha no aparelho: {}", e.message()),
    }
}

fn take(p: PWSTR) -> String {
    if p.is_null() {
        return String::new();
    }
    let s = unsafe { p.to_string().unwrap_or_default() };
    unsafe { CoTaskMemFree(Some(p.0 as _)) };
    s
}

fn com() {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }
}

/// (id PnP, nome) de cada aparelho conectado
fn list_pnp() -> Vec<(String, String)> {
    com();
    let run = || -> windows::core::Result<Vec<(String, String)>> {
        let m: IPortableDeviceManager = unsafe { CoCreateInstance(&PortableDeviceManager, None, CLSCTX_INPROC_SERVER)? };
        let mut n = 0u32;
        unsafe { m.GetDevices(std::ptr::null_mut(), &mut n)? };
        let mut ids = vec![PWSTR::null(); n as usize];
        if n > 0 {
            unsafe { m.GetDevices(ids.as_mut_ptr(), &mut n)? };
        }
        Ok(ids
            .into_iter()
            .take(n as usize)
            .map(|id| {
                let mut len = 0u32;
                let name = unsafe {
                    let pcw = PCWSTR(id.0);
                    let _ = m.GetDeviceFriendlyName(pcw, PWSTR::null(), &mut len);
                    let mut buf = vec![0u16; len.max(1) as usize];
                    let _ = m.GetDeviceFriendlyName(pcw, PWSTR(buf.as_mut_ptr()), &mut len);
                    String::from_utf16_lossy(&buf[..(len as usize).saturating_sub(1)])
                };
                (take(id), name)
            })
            .collect())
    };
    run().unwrap_or_default()
}

pub fn devices() -> Vec<Device> {
    list_pnp().into_iter().map(|(_, name)| Device { id: enc(&name), name, kind: "mtp" }).collect()
}

pub struct Mtp {
    dev: IPortableDevice,
    content: IPortableDeviceContent,
    props: IPortableDeviceProperties,
}

fn values() -> windows::core::Result<IPortableDeviceValues> {
    unsafe { CoCreateInstance(&PortableDeviceValues, None, CLSCTX_INPROC_SERVER) }
}

impl Mtp {
    pub fn open(id: &str) -> Result<Mtp, String> {
        let pnp = list_pnp().into_iter().find(|(_, n)| enc(n) == id).ok_or("A pasta não existe: o aparelho foi desconectado.")?.0;
        let go = |access: u32| -> windows::core::Result<Mtp> {
            let dev: IPortableDevice = unsafe { CoCreateInstance(&PortableDeviceFTM, None, CLSCTX_INPROC_SERVER)? };
            let info = values()?;
            unsafe {
                info.SetStringValue(&WPD_CLIENT_NAME, w!("Jupter Explorer"))?;
                info.SetUnsignedIntegerValue(&WPD_CLIENT_MAJOR_VERSION, 1)?;
                info.SetUnsignedIntegerValue(&WPD_CLIENT_MINOR_VERSION, 0)?;
                info.SetUnsignedIntegerValue(&WPD_CLIENT_REVISION, 0)?;
                info.SetUnsignedIntegerValue(&WPD_CLIENT_DESIRED_ACCESS, access)?;
                let wide: Vec<u16> = pnp.encode_utf16().chain([0]).collect();
                dev.Open(PCWSTR(wide.as_ptr()), &info)?;
                let content = dev.Content()?;
                let props = content.Properties()?;
                Ok(Mtp { dev, content, props })
            }
        };
        // leitura e escrita; aparelho só de leitura abre só com leitura (e falha ao copiar para ele)
        go(0xC000_0000).or_else(|_| go(0x8000_0000)).map_err(err)
    }

    fn children(&self, parent: &str) -> windows::core::Result<Vec<String>> {
        let wide: Vec<u16> = parent.encode_utf16().chain([0]).collect();
        let en = unsafe { self.content.EnumObjects(0, PCWSTR(wide.as_ptr()), None)? };
        let mut out = Vec::new();
        loop {
            let mut buf = [PWSTR::null(); 32];
            let mut got = 0u32;
            let hr = unsafe { en.Next(&mut buf, &mut got) };
            out.extend(buf.iter().take(got as usize).map(|p| take(*p)));
            if hr.0 != 0 || got == 0 {
                break;
            }
        }
        Ok(out)
    }

    fn info(&self, id: &str) -> windows::core::Result<(String, bool, u64, Option<u64>)> {
        let wide: Vec<u16> = id.encode_utf16().chain([0]).collect();
        let keys: IPortableDeviceKeyCollection = unsafe { CoCreateInstance(&PortableDeviceKeyCollection, None, CLSCTX_INPROC_SERVER)? };
        unsafe {
            for k in [&WPD_OBJECT_ORIGINAL_FILE_NAME, &WPD_OBJECT_NAME, &WPD_OBJECT_CONTENT_TYPE, &WPD_OBJECT_SIZE, &WPD_OBJECT_DATE_MODIFIED] {
                keys.Add(k)?;
            }
            let v = self.props.GetValues(PCWSTR(wide.as_ptr()), &keys)?;
            let name = v.GetStringValue(&WPD_OBJECT_ORIGINAL_FILE_NAME).map(take).ok().filter(|s| !s.is_empty()).or_else(|| v.GetStringValue(&WPD_OBJECT_NAME).map(take).ok()).unwrap_or_default();
            let dir = matches!(v.GetGuidValue(&WPD_OBJECT_CONTENT_TYPE), Ok(g) if g == WPD_CONTENT_TYPE_FOLDER || g == WPD_CONTENT_TYPE_FUNCTIONAL_OBJECT);
            let size = v.GetUnsignedLargeIntegerValue(&WPD_OBJECT_SIZE).unwrap_or(0);
            // data OLE (dias desde 30/12/1899) → ms desde 1970
            let modified = v.GetValue(&WPD_OBJECT_DATE_MODIFIED).ok().and_then(|pv: PROPVARIANT| PropVariantToDouble(&pv).ok()).map(|d| ((d - 25569.0) * 86_400_000.0) as u64);
            Ok((name, dir, size, modified))
        }
    }

    fn resolve(&self, rel: &[String]) -> Result<String, String> {
        let mut id = "DEVICE".to_string();
        for part in rel {
            let found = self.children(&id).map_err(err)?.into_iter().find(|c| self.info(c).map(|i| &i.0 == part).unwrap_or(false));
            id = found.ok_or_else(|| format!("O item não existe mais: {part}"))?;
        }
        Ok(id)
    }

    fn stream_in(&self, id: &str, to: &Path) -> windows::core::Result<()> {
        use std::io::Write;
        let wide: Vec<u16> = id.encode_utf16().chain([0]).collect();
        let res = unsafe { self.content.Transfer()? };
        let (mut opt, mut st): (u32, Option<IStream>) = (0, None);
        unsafe { res.GetStream(PCWSTR(wide.as_ptr()), &WPD_RESOURCE_DEFAULT, 0, &mut opt, &mut st)? };
        let st = st.ok_or_else(|| windows::core::Error::from(windows::Win32::Foundation::E_FAIL))?;
        let mut f = std::fs::File::create(to).map_err(|_| windows::core::Error::from(windows::Win32::Foundation::E_FAIL))?;
        let mut buf = vec![0u8; opt.max(65536) as usize];
        loop {
            let mut n = 0u32;
            let hr = unsafe { st.Read(buf.as_mut_ptr() as _, buf.len() as u32, Some(&mut n)) };
            if hr.is_err() {
                return Err(hr.into());
            }
            if n == 0 {
                return Ok(());
            }
            f.write_all(&buf[..n as usize]).map_err(|_| windows::core::Error::from(windows::Win32::Foundation::E_FAIL))?;
        }
    }

    fn create(&self, parent: &str, name: &str, folder: bool, size: u64) -> windows::core::Result<Option<(IStream, u32)>> {
        let v = values()?;
        let (pw, nw): (Vec<u16>, Vec<u16>) = (parent.encode_utf16().chain([0]).collect(), name.encode_utf16().chain([0]).collect());
        unsafe {
            v.SetStringValue(&WPD_OBJECT_PARENT_ID, PCWSTR(pw.as_ptr()))?;
            v.SetStringValue(&WPD_OBJECT_NAME, PCWSTR(nw.as_ptr()))?;
            v.SetStringValue(&WPD_OBJECT_ORIGINAL_FILE_NAME, PCWSTR(nw.as_ptr()))?;
            if folder {
                v.SetGuidValue(&WPD_OBJECT_CONTENT_TYPE, &WPD_CONTENT_TYPE_FOLDER)?;
                let mut out = PWSTR::null();
                self.content.CreateObjectWithPropertiesOnly(&v, &mut out)?;
                take(out);
                return Ok(None);
            }
            v.SetGuidValue(&WPD_OBJECT_CONTENT_TYPE, &WPD_CONTENT_TYPE_GENERIC_FILE)?;
            v.SetGuidValue(&WPD_OBJECT_FORMAT, &WPD_OBJECT_FORMAT_UNSPECIFIED)?;
            v.SetUnsignedLargeIntegerValue(&WPD_OBJECT_SIZE, size)?;
            let (mut st, mut opt, mut cookie): (Option<IStream>, u32, PWSTR) = (None, 0, PWSTR::null());
            self.content.CreateObjectWithPropertiesAndData(&v, &mut st, &mut opt, &mut cookie)?;
            take(cookie);
            Ok(st.map(|s| (s, opt)))
        }
    }
}

impl Backend for Mtp {
    fn list(&self, rel: &[String]) -> Result<Vec<Item>, String> {
        let id = self.resolve(rel)?;
        Ok(self
            .children(&id)
            .map_err(err)?
            .iter()
            .filter_map(|c| self.info(c).ok())
            .map(|(name, is_dir, size, modified)| Item { name, is_dir, size: if is_dir { 0 } else { size }, modified })
            .collect())
    }

    fn download(&self, rel: &[String], to: &Path) -> Result<(), String> {
        let id = self.resolve(rel)?;
        self.stream_in(&id, to).map_err(|e| {
            let _ = std::fs::remove_file(to);
            err(e)
        })
    }

    fn upload(&self, dir: &[String], name: &str, from: &Path) -> Result<(), String> {
        use std::io::Read;
        let parent = self.resolve(dir)?;
        let mut f = std::fs::File::open(from).map_err(|e| e.to_string())?;
        let size = f.metadata().map_err(|e| e.to_string())?.len();
        let (st, opt) = self.create(&parent, name, false, size).map_err(err)?.ok_or("O aparelho não aceitou o arquivo.")?;
        let mut buf = vec![0u8; opt.max(65536) as usize];
        loop {
            let n = f.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            let mut off = 0;
            while off < n {
                let mut w = 0u32;
                unsafe { st.Write(buf[off..n].as_ptr() as _, (n - off) as u32, Some(&mut w)).ok().map_err(err)? };
                off += w as usize;
            }
        }
        unsafe { st.Commit(STGC_DEFAULT) }.map_err(err)
    }

    fn mkdir(&self, dir: &[String], name: &str) -> Result<(), String> {
        let parent = self.resolve(dir)?;
        self.create(&parent, name, true, 0).map(|_| ()).map_err(err)
    }

    fn rename(&self, rel: &[String], name: &str) -> Result<(), String> {
        let id = self.resolve(rel)?;
        let wide: Vec<u16> = id.encode_utf16().chain([0]).collect();
        let nw: Vec<u16> = name.encode_utf16().chain([0]).collect();
        let v = values().map_err(err)?;
        unsafe {
            v.SetStringValue(&WPD_OBJECT_NAME, PCWSTR(nw.as_ptr())).map_err(err)?;
            v.SetStringValue(&WPD_OBJECT_ORIGINAL_FILE_NAME, PCWSTR(nw.as_ptr())).map_err(err)?;
            self.props.SetValues(PCWSTR(wide.as_ptr()), &v).map(|_| ()).map_err(err)
        }
    }

    fn remove(&self, rel: &[String]) -> Result<(), String> {
        let id = self.resolve(rel)?;
        let col: IPortableDevicePropVariantCollection = unsafe { CoCreateInstance(&PortableDevicePropVariantCollection, None, CLSCTX_INPROC_SERVER) }.map_err(err)?;
        unsafe {
            col.Add(&PROPVARIANT::from(id.as_str())).map_err(err)?;
            let mut res = None;
            self.content.Delete(PORTABLE_DEVICE_DELETE_WITH_RECURSION.0 as u32, &col, &mut res).map_err(err)
        }
    }
}

impl Drop for Mtp {
    fn drop(&mut self) {
        unsafe {
            let _ = self.dev.Close();
        }
    }
}
