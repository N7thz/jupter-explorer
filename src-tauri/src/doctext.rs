//! Texto do Word antigo (.doc), de PDF escaneado e de imagem (OCR do Windows), para a busca por conteúdo e a prévia.
use std::io::{Cursor, Read};
use std::path::{Path, PathBuf};
use std::sync::Once;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// Só as primeiras páginas de cada PDF escaneado passam pelo OCR (~0,5 s cada).
const OCR_PAGES: u32 = 20;

/// Texto de um .doc do Word 97 em diante ([MS-DOC]: FIB → tabela de pedaços → texto). None se estiver cifrado ou quebrado.
pub fn doc_text(b: &[u8]) -> Option<String> {
    let u16_at = |b: &[u8], at: usize| Some(u16::from_le_bytes(b.get(at..at.checked_add(2)?)?.try_into().ok()?));
    let u32_at = |b: &[u8], at: usize| Some(u32::from_le_bytes(b.get(at..at.checked_add(4)?)?.try_into().ok()?));
    let mut file = cfb::CompoundFile::open(Cursor::new(b)).ok()?;
    let mut read = |name: &str| {
        let mut v = vec![];
        file.open_stream(name).ok()?.read_to_end(&mut v).ok()?;
        Some(v)
    };
    let doc = read("WordDocument")?;
    let flags = u16_at(&doc, 0x0A)?;
    if u16_at(&doc, 0)? != 0xA5EC || flags & 0x0100 != 0 {
        return None;
    }
    let table = read(if flags & 0x0200 != 0 { "1Table" } else { "0Table" })?;
    let start = u32_at(&doc, 0x01A2)? as usize;
    let clx = table.get(start..start.checked_add(u32_at(&doc, 0x01A6)? as usize)?)?;
    let mut at = 0;
    while *clx.get(at)? == 1 {
        at += 3 + u16_at(clx, at + 1)? as usize; // formatação, não interessa
    }
    if clx[at] != 2 {
        return None;
    }
    let plc = clx.get(at + 5..(at + 5).checked_add(u32_at(clx, at + 1)? as usize)?)?;
    let n = plc.len().checked_sub(4)? / 12;
    let mut out = String::new();
    for i in 0..n {
        let len = u32_at(plc, i * 4 + 4)?.checked_sub(u32_at(plc, i * 4)?)? as usize;
        let fc = u32_at(plc, (n + 1) * 4 + i * 8 + 2)?;
        let pos = (fc & 0x3FFF_FFFF) as usize;
        if fc & 0x4000_0000 != 0 {
            out.extend(doc.get(pos / 2..(pos / 2).checked_add(len)?)?.iter().map(|&c| match c {
                // o que o Windows-1252 tem de diferente do Latin-1 e aparece em texto
                0x80 => '€', 0x85 => '…', 0x91 => '‘', 0x92 => '’', 0x93 => '“', 0x94 => '”', 0x96 => '–', 0x97 => '—',
                c => c as char,
            }));
        } else {
            let raw = doc.get(pos..pos.checked_add(len.checked_mul(2)?)?)?;
            out.push_str(&String::from_utf16_lossy(&raw.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect::<Vec<_>>()));
        }
    }
    // fim de parágrafo, de célula e marcas de campo são caracteres de controle
    Some(out.replace(|c: char| c.is_control(), " "))
}

/// Texto de OCR sem uso por este tempo é apagado.
const KEEP: Duration = Duration::from_secs(90 * 24 * 3600);

/// Onde fica o texto já lido deste PDF: `%LOCALAPPDATA%\Jupter\ocr\<hash do caminho, tamanho e data>.txt`. PDF alterado muda de nome e é relido.
fn saved(path: &str) -> Option<PathBuf> {
    use sha2::Digest;
    let m = std::fs::metadata(path).ok()?;
    let at = m.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_nanos();
    let hash = sha2::Sha256::digest(format!("{}|{}|{at}", path.to_lowercase(), m.len()));
    let name: String = hash.iter().map(|b| format!("{b:02x}")).collect();
    let dir = Path::new(&std::env::var_os("LOCALAPPDATA")?).join("Jupter").join("ocr");
    static PRUNE: Once = Once::new();
    PRUNE.call_once(|| prune(&dir));
    Some(dir.join(name + ".txt"))
}

fn prune(dir: &Path) {
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let old = e.metadata().and_then(|m| m.modified()).is_ok_and(|t| t.elapsed().is_ok_and(|d| d > KEEP));
        if old {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

fn recall(file: &Path) -> Option<String> {
    let text = std::fs::read_to_string(file).ok()?;
    // a data do arquivo é o último uso
    let _ = std::fs::File::options().write(true).open(file).and_then(|f| f.set_modified(SystemTime::now()));
    Some(text)
}

/// Grava ao lado e renomeia: texto pela metade nunca vale como lido.
fn remember(file: &Path, text: &str) -> std::io::Result<()> {
    std::fs::create_dir_all(file.parent().unwrap_or(file))?;
    let part = file.with_extension("part");
    std::fs::write(&part, text)?;
    std::fs::rename(part, file)
}

pub fn ocr_cached(path: &str) -> Option<String> {
    recall(&saved(path)?)
}

/// Imagens que o OCR lê.
pub const IMAGES: [&str; 11] = ["png", "jpg", "jpeg", "bmp", "webp", "tif", "tiff", "gif", "heic", "heif", "avif"];

/// Lê a imagem ou as primeiras páginas do PDF com o OCR do Windows, no idioma do usuário. `go` é conferido entre as páginas.
pub fn ocr_file(path: &str, b: &[u8], image: bool, go: impl Fn() -> bool) -> Option<String> {
    if let Some(t) = ocr_cached(path) {
        return Some(t);
    }
    let file = saved(path);
    let text = if image { ocr_image(b).ok()? } else { ocr(b, go).ok()?? };
    if let Some(f) = file {
        let _ = remember(&f, &text); // sem gravar, só relê na próxima
    }
    Some(text)
}

/// Texto de uma imagem aberta na prévia.
#[tauri::command]
pub async fn image_text(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(t) = ocr_cached(&path) {
            return Ok(t);
        }
        let b = std::fs::read(&path).map_err(|e| format!("Não deu para ler a imagem: {e}"))?;
        let text = ocr_image(&b).map_err(|e| format!("O Windows não conseguiu ler o texto: {}", e.message()))?;
        if let Some(f) = saved(&path) {
            let _ = remember(&f, &text);
        }
        Ok(text)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn stream_of(b: &[u8]) -> windows::core::Result<windows::Storage::Streams::InMemoryRandomAccessStream> {
    use windows::Storage::Streams::{DataWriter, InMemoryRandomAccessStream};
    let input = InMemoryRandomAccessStream::new()?;
    let w = DataWriter::CreateDataWriter(&input)?;
    w.WriteBytes(b)?;
    w.StoreAsync()?.join()?;
    w.DetachStream()?;
    input.Seek(0)?;
    Ok(input)
}

/// Uma linha por linha reconhecida. Imagem pequena é ampliada: letra miúda de print sai melhor.
fn ocr_image(b: &[u8]) -> windows::core::Result<String> {
    use windows::{
        Graphics::Imaging::{BitmapAlphaMode, BitmapDecoder, BitmapPixelFormat, BitmapTransform, ColorManagementMode, ExifOrientationMode},
        Media::Ocr::OcrEngine,
    };
    let engine = OcrEngine::TryCreateFromUserProfileLanguages()?;
    let dec = BitmapDecoder::CreateAsync(&stream_of(b)?)?.join()?;
    let (w, h) = (dec.PixelWidth()?, dec.PixelHeight()?);
    let long = w.max(h).max(1) as f32;
    let scale = (OcrEngine::MaxImageDimension()? as f32 / long).min(if long < 1600.0 { 2.0 } else { 1.0 });
    let t = BitmapTransform::new()?;
    t.SetScaledWidth(((w as f32 * scale) as u32).max(1))?;
    t.SetScaledHeight(((h as f32 * scale) as u32).max(1))?;
    let bmp = dec
        .GetSoftwareBitmapTransformedAsync(BitmapPixelFormat::Bgra8, BitmapAlphaMode::Premultiplied, &t, ExifOrientationMode::RespectExifOrientation, ColorManagementMode::DoNotColorManage)?
        .join()?;
    let mut out = String::new();
    for l in engine.RecognizeAsync(&bmp)?.join()?.Lines()? {
        out.push_str(&l.Text()?.to_string_lossy());
        out.push('\n');
    }
    Ok(out)
}

fn ocr(b: &[u8], go: impl Fn() -> bool) -> windows::core::Result<Option<String>> {
    use windows::{
        Data::Pdf::{PdfDocument, PdfPageRenderOptions},
        Graphics::Imaging::BitmapDecoder,
        Media::Ocr::OcrEngine,
        Storage::Streams::InMemoryRandomAccessStream,
    };
    let pdf = PdfDocument::LoadFromStreamAsync(&stream_of(b)?)?.join()?;
    let engine = OcrEngine::TryCreateFromUserProfileLanguages()?; // erro se o Windows não tiver OCR do idioma
    let max = OcrEngine::MaxImageDimension()? as f32;
    let mut out = String::new();
    for i in 0..pdf.PageCount()?.min(OCR_PAGES) {
        if !go() {
            return Ok(None);
        }
        let page = pdf.GetPage(i)?;
        let size = page.Size()?;
        // ~200 dpi numa folha A4
        let scale = (2000.0 / size.Width.min(size.Height)).min(max / size.Width.max(size.Height));
        let opts = PdfPageRenderOptions::new()?;
        opts.SetDestinationWidth((size.Width * scale) as u32)?;
        opts.SetDestinationHeight((size.Height * scale) as u32)?;
        let img = InMemoryRandomAccessStream::new()?;
        page.RenderWithOptionsToStreamAsync(&img, &opts)?.join()?;
        let bmp = BitmapDecoder::CreateAsync(&img)?.join()?.GetSoftwareBitmapAsync()?.join()?;
        out.push_str(&engine.RecognizeAsync(&bmp)?.join()?.Text()?.to_string_lossy());
        out.push('\n');
    }
    Ok(Some(out))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    /// Página com letras desenhadas: o OCR lê a imagem da página, sem usar o texto do PDF.
    #[test]
    fn ocr_le_a_imagem_da_pagina() {
        use lopdf::{Document, Object, Stream, dictionary};
        if windows::Media::Ocr::OcrEngine::TryCreateFromUserProfileLanguages().is_err() {
            return eprintln!("Windows sem OCR no idioma do usuário: teste pulado");
        }
        let mut d = Document::with_version("1.5");
        let pages = d.new_object_id();
        let font = d.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica" });
        let body = d.add_object(Stream::new(dictionary! {}, b"BT /F1 40 Tf 60 600 Td (Contrato de aluguel) Tj ET".to_vec()));
        let page = d.add_object(dictionary! { "Type" => "Page", "Parent" => pages, "Contents" => body,
            "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
            "Resources" => dictionary! { "Font" => dictionary! { "F1" => font } } });
        d.objects.insert(pages, Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1 }));
        let root = d.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages });
        d.trailer.set("Root", root);
        let mut b = vec![];
        d.save_to(&mut b).unwrap();
        let text = ocr(&b, || true).unwrap().unwrap();
        assert!(text.to_lowercase().contains("contrato de aluguel"), "leu: {text}");
        assert!(ocr(&b, || false).unwrap().is_none());
    }

    #[test]
    fn guarda_o_texto_e_apaga_o_sem_uso() {
        let dir = std::env::temp_dir().join(format!("jupter-ocr-{}", std::process::id()));
        let (a, b) = (dir.join("a.txt"), dir.join("b.txt"));
        remember(&a, "um").unwrap();
        remember(&b, "dois").unwrap();
        for f in [&a, &b] {
            std::fs::File::options().write(true).open(f).unwrap().set_modified(SystemTime::now() - KEEP - Duration::from_secs(60)).unwrap();
        }
        assert_eq!(recall(&a).as_deref(), Some("um")); // usado agora: fica
        prune(&dir);
        assert!(a.exists() && !b.exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn le_doc_antigo_em_pedacos() {
        // dois pedaços: Windows-1252 e UTF-16
        let mut doc = vec![0u8; 0x400];
        doc[0..2].copy_from_slice(&0xA5ECu16.to_le_bytes());
        doc[0x0B] = 0x02; // usa a 1Table
        let a = b"Contrato \x93A\x94\r";
        let u: Vec<u8> = "Cláusula".encode_utf16().flat_map(u16::to_le_bytes).collect();
        doc[0x200..0x200 + a.len()].copy_from_slice(a);
        doc[0x300..0x300 + u.len()].copy_from_slice(&u);
        let mut plc: Vec<u8> = [0u32, a.len() as u32, a.len() as u32 + 8].iter().flat_map(|c| c.to_le_bytes()).collect();
        for fc in [0x4000_0000u32 | 0x400, 0x300] {
            plc.extend([0, 0]);
            plc.extend(fc.to_le_bytes());
            plc.extend([0, 0]);
        }
        let mut clx = vec![1, 2, 0, 9, 9, 2];
        clx.extend((plc.len() as u32).to_le_bytes());
        clx.extend(plc);
        doc[0x1A6..0x1AA].copy_from_slice(&(clx.len() as u32).to_le_bytes());
        let build = |doc: &[u8]| {
            let mut f = cfb::CompoundFile::create(Cursor::new(vec![])).unwrap();
            f.create_stream("WordDocument").unwrap().write_all(doc).unwrap();
            f.create_stream("1Table").unwrap().write_all(&clx).unwrap();
            f.into_inner().into_inner()
        };
        assert_eq!(doc_text(&build(&doc)).as_deref(), Some("Contrato “A” Cláusula"));
        doc[0x1A2..0x1A6].copy_from_slice(&u32::MAX.to_le_bytes()); // quebrado: sem pânico
        assert_eq!(doc_text(&build(&doc)), None);
        assert_eq!(doc_text(b"nada"), None);
    }
}
