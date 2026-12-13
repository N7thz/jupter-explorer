//! Colunas extras da lista: dimensões, duração e data de criação, lidas pelo sistema de propriedades do Windows
//! (o mesmo das colunas do Explorer), só para os caminhos pedidos.

use serde::Serialize;
use windows::Win32::Foundation::PROPERTYKEY;
use windows::Win32::System::Com::StructuredStorage::{PropVariantClear, PropVariantToFileTime, PropVariantToUInt64};
use windows::Win32::System::Variant::PSTF_UTC;
use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx};
use windows::Win32::UI::Shell::PropertiesSystem::{GPS_BESTEFFORT, IPropertyStore, SHGetPropertyStoreFromParsingName};
use windows::core::{GUID, HSTRING};

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Props {
    width: Option<u64>,
    height: Option<u64>,
    /// ms
    duration: Option<u64>,
    /// ms desde epoch
    created: Option<u64>,
    /// data em que a foto foi tirada (EXIF), ms desde epoch
    taken: Option<u64>,
}

const fn key(guid: u128, pid: u32) -> PROPERTYKEY {
    PROPERTYKEY { fmtid: GUID::from_u128(guid), pid }
}
const IMAGE: u128 = 0x6444048F_4C8B_11D1_8B70_080036B11A03;
const VIDEO: u128 = 0x64440491_4C8B_11D1_8B70_080036B11A03;
const MEDIA_DURATION: PROPERTYKEY = key(0x64440490_4C8B_11D1_8B70_080036B11A03, 3); // em 100 ns
const PHOTO_DATE_TAKEN: PROPERTYKEY = key(0x14B81DA1_0135_4D31_96D9_6CBFC9671A99, 36867);

/// Data (FILETIME) como ms desde epoch.
fn date(store: &IPropertyStore, k: &PROPERTYKEY) -> Option<u64> {
    unsafe {
        let mut v = store.GetValue(k).ok()?;
        let ft = PropVariantToFileTime(&v, PSTF_UTC).ok();
        let _ = PropVariantClear(&mut v);
        let t = ((ft?.dwHighDateTime as u64) << 32) | ft?.dwLowDateTime as u64;
        (t / 10_000).checked_sub(11_644_473_600_000)
    }
}

fn num(store: &IPropertyStore, k: &PROPERTYKEY) -> Option<u64> {
    unsafe {
        let mut v = store.GetValue(k).ok()?;
        let n = PropVariantToUInt64(&v).ok();
        let _ = PropVariantClear(&mut v);
        n.filter(|n| *n > 0)
    }
}

fn read(path: &str) -> Props {
    let created = std::fs::metadata(path)
        .and_then(|m| m.created())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64);
    let Ok(store) = (unsafe { SHGetPropertyStoreFromParsingName::<_, _, IPropertyStore>(&HSTRING::from(path), None, GPS_BESTEFFORT) }) else {
        return Props { created, ..Default::default() };
    };
    let pair = |g| Some((num(&store, &key(g, 3))?, num(&store, &key(g, 4))?));
    let (width, height) = pair(IMAGE).or_else(|| pair(VIDEO)).unzip();
    Props { width, height, duration: num(&store, &MEDIA_DURATION).map(|d| d / 10_000), created, taken: date(&store, &PHOTO_DATE_TAKEN) }
}

/// Uma resposta por caminho, na mesma ordem; o que não se aplica vem null.
#[tauri::command]
pub async fn item_props(paths: Vec<String>) -> Result<Vec<Props>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _ = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }; // STA como o crate trash: as duas rodam nas mesmas threads do pool
        paths.iter().map(|p| read(p)).collect()
    })
    .await
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dimensoes_de_png_e_criacao() {
        let p = std::env::temp_dir().join(format!("jupter-props-{}.png", std::process::id()));
        image::RgbImage::new(7, 3).save(&p).unwrap();
        let r = tauri::async_runtime::block_on(item_props(vec![p.to_string_lossy().into_owned(), "Z:\\nao\\existe.mp4".into()])).unwrap();
        assert_eq!((r[0].width, r[0].height), (Some(7), Some(3)));
        assert!(r[0].created.is_some() && r[0].duration.is_none());
        assert!(r[1].width.is_none() && r[1].created.is_none());
        let _ = std::fs::remove_file(p);
    }
}
