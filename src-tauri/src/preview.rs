//! Fase 3: o que o painel de prévia e as miniaturas precisam ler do disco. Só leitura.

use calamine::{Data, Reader};
use serde::Serialize;
use std::{
    collections::hash_map::DefaultHasher,
    fs::{self, File},
    hash::{Hash, Hasher},
    io::{self, BufReader, ErrorKind, Read},
    os::windows::{fs::MetadataExt, process::CommandExt},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::ipc::Response;

const HEAD_MAX: u64 = 256 * 1024;
const ENTRIES_MAX: usize = 500;
const TAR_SCAN_MAX: usize = 5000;
const TAR_BYTES_MAX: u64 = 1 << 30;
const SHEET_BYTES_MAX: u64 = 20 * 1024 * 1024;
const SHEET_ROWS: usize = 100;
const SHEET_COLS: usize = 50;

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| format!("Falha ao ler o arquivo: {e}"))?
}

fn io_msg(e: io::Error) -> String {
    match e.kind() {
        ErrorKind::NotFound => "O arquivo não existe mais.".into(),
        ErrorKind::PermissionDenied => "Sem permissão para ler este arquivo.".into(),
        // ERROR_SHARING_VIOLATION
        _ if e.raw_os_error() == Some(32) => "O arquivo está em uso por outro programa.".into(),
        _ => format!("Não foi possível ler o arquivo: {e}"),
    }
}

#[derive(Serialize)]
pub struct FileInfo {
    size: u64,
    created: Option<u64>,
    modified: Option<u64>,
    attrs: Vec<&'static str>,
}

fn ms(t: io::Result<SystemTime>) -> Option<u64> {
    t.ok()?.duration_since(UNIX_EPOCH).ok().map(|d| d.as_millis() as u64)
}

fn info(path: &str) -> Result<FileInfo, String> {
    let meta = fs::metadata(path).map_err(io_msg)?;
    let bits = meta.file_attributes();
    let attrs = [(0x1, "Somente leitura"), (0x2, "Oculto"), (0x4, "Sistema"), (0x20, "Arquivo morto"), (0x800, "Compactado"), (0x4000, "Criptografado")]
        .into_iter()
        // numa pasta, "somente leitura" não quer dizer nada no Windows
        .filter(|(bit, _)| bits & bit != 0 && !(meta.is_dir() && *bit == 0x1))
        .map(|(_, name)| name)
        .collect();
    Ok(FileInfo { size: meta.len(), created: ms(meta.created()), modified: ms(meta.modified()), attrs })
}

#[tauri::command]
pub async fn file_info(path: String) -> Result<FileInfo, String> {
    blocking(move || info(&path)).await
}

fn head(path: &str, max: u64) -> Result<Vec<u8>, String> {
    let mut buf = Vec::new();
    File::open(path).map_err(io_msg)?.take(max.min(HEAD_MAX)).read_to_end(&mut buf).map_err(io_msg)?;
    Ok(buf)
}

/// Primeiros `max` bytes (teto de 256 KB), como ArrayBuffer.
#[tauri::command]
pub async fn read_head(path: String, max: u64) -> Result<Response, String> {
    blocking(move || head(&path, max).map(Response::new)).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveEntry {
    name: String,
    size: u64,
    is_dir: bool,
}

#[derive(Serialize)]
pub struct Archive {
    entries: Vec<ArchiveEntry>,
    total: usize,
    /// há mais itens do que `total` (a contagem parou no limite)
    more: bool,
}

fn broken(e: impl std::fmt::Display) -> String {
    format!("Arquivo corrompido ou em formato inesperado ({e}).")
}

fn archive(path: &str) -> Result<Archive, String> {
    let lower = path.to_lowercase();
    let open = || File::open(path).map(BufReader::new).map_err(io_msg);
    let mut entries = Vec::new();
    if lower.ends_with(".zip") {
        let mut zip = zip::ZipArchive::new(open()?).map_err(broken)?;
        for i in 0..zip.len().min(ENTRIES_MAX) {
            // raw: lista mesmo o que está cifrado, sem descompactar
            let f = zip.by_index_raw(i).map_err(broken)?;
            let name = f.name().map_err(broken)?.into_owned();
            entries.push(ArchiveEntry { name, size: f.size(), is_dir: f.is_dir() });
        }
        return Ok(Archive { entries, total: zip.len(), more: false });
    }
    if lower.ends_with(".7z") {
        File::open(path).map_err(io_msg)?;
        let a = sevenz_rust2::Archive::open(path).map_err(|e| format!("Não deu para listar: protegido por senha ou corrompido ({e})."))?;
        entries.extend(a.files.iter().take(ENTRIES_MAX).map(|f| ArchiveEntry { name: f.name.clone(), size: f.size, is_dir: f.is_directory }));
        return Ok(Archive { entries, total: a.files.len(), more: false });
    }
    let reader: Box<dyn Read> = if lower.ends_with(".tar") {
        Box::new(open()?)
    } else if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") {
        Box::new(flate2::read::GzDecoder::new(open()?))
    } else {
        return Err("Ainda não sei listar este formato.".into());
    };
    // o teto de bytes evita travar numa bomba de descompressão
    let mut tar = tar::Archive::new(reader.take(TAR_BYTES_MAX));
    let (mut total, mut more) = (0, false);
    for entry in tar.entries().map_err(broken)? {
        let entry = match entry {
            Ok(e) => e,
            Err(_) if total > 0 && path_len(path) >= TAR_BYTES_MAX / 4 => {
                more = true;
                break;
            }
            Err(e) => return Err(broken(e)),
        };
        if total == TAR_SCAN_MAX {
            more = true;
            break;
        }
        total += 1;
        if entries.len() < ENTRIES_MAX {
            entries.push(ArchiveEntry {
                name: String::from_utf8_lossy(&entry.path_bytes()).into_owned(),
                size: entry.size(),
                is_dir: entry.header().entry_type().is_dir(),
            });
        }
    }
    Ok(Archive { entries, total, more })
}

fn path_len(path: &str) -> u64 {
    fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}

#[tauri::command]
pub async fn list_archive(path: String) -> Result<Archive, String> {
    blocking(move || archive(&path)).await
}

#[derive(Serialize)]
pub struct Sheet {
    sheets: Vec<String>,
    rows: Vec<Vec<String>>,
    /// linhas da primeira planilha
    total: usize,
}

fn cell(d: &Data) -> String {
    match d {
        Data::Empty => String::new(),
        Data::Bool(b) => if *b { "VERDADEIRO" } else { "FALSO" }.into(),
        Data::Float(f) => f.to_string().replace('.', ","),
        Data::DateTime(d) if d.is_datetime() => {
            let (y, mo, day, h, mi, ..) = d.to_ymd_hms_milli();
            if h == 0 && mi == 0 { format!("{day:02}/{mo:02}/{y}") } else { format!("{day:02}/{mo:02}/{y} {h:02}:{mi:02}") }
        }
        other => other.to_string(),
    }
}

fn sheet(path: &str) -> Result<Sheet, String> {
    if fs::metadata(path).map_err(io_msg)?.len() > SHEET_BYTES_MAX {
        return Err("Planilha grande demais para a prévia (mais de 20 MB).".into());
    }
    let mut book = calamine::open_workbook_auto(path).map_err(|e| format!("Não deu para ler a planilha: protegida por senha ou corrompida ({e})."))?;
    let sheets = book.sheet_names();
    let Some(first) = sheets.first() else {
        return Ok(Sheet { sheets, rows: vec![], total: 0 });
    };
    let range = book.worksheet_range(first).map_err(broken)?;
    let rows = range.rows().take(SHEET_ROWS).map(|r| r.iter().take(SHEET_COLS).map(cell).collect()).collect();
    Ok(Sheet { total: range.height(), sheets, rows })
}

#[tauri::command]
pub async fn read_sheet(path: String) -> Result<Sheet, String> {
    blocking(move || sheet(&path)).await
}

/// Miniatura do Windows: largura e altura (u32 LE) seguidas dos pixels RGBA, prontos para um canvas.
fn thumb(path: &str, size: i32) -> windows::core::Result<Vec<u8>> {
    use windows::{
        Win32::{
            Foundation::SIZE,
            Graphics::Gdi::*,
            System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx},
            UI::Shell::{IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_THUMBNAILONLY},
        },
        core::HSTRING,
    };
    unsafe {
        // threads do pool são reaproveitadas: já inicializado devolve S_FALSE, sem problema
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let factory: IShellItemImageFactory = SHCreateItemFromParsingName(&HSTRING::from(path), None)?;
        let bmp = factory.GetImage(SIZE { cx: size, cy: size }, SIIGBF_THUMBNAILONLY)?;
        let mut info = BITMAP::default();
        GetObjectW(bmp.into(), size_of::<BITMAP>() as i32, Some((&raw mut info).cast()));
        let (w, h) = (info.bmWidth, info.bmHeight.abs());
        let mut bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -h, // de cima para baixo
                biPlanes: 1,
                biBitCount: 32,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut out = vec![0u8; 8 + (w * h * 4) as usize];
        out[..4].copy_from_slice(&(w as u32).to_le_bytes());
        out[4..8].copy_from_slice(&(h as u32).to_le_bytes());
        let dc = CreateCompatibleDC(None);
        let lines = GetDIBits(dc, bmp, 0, h as u32, Some(out[8..].as_mut_ptr().cast()), &mut bmi, DIB_RGB_COLORS);
        let _ = DeleteDC(dc);
        let _ = DeleteObject(bmp.into());
        if lines == 0 {
            return Err(windows::core::Error::from_thread());
        }
        to_rgba(&mut out[8..]);
        Ok(out)
    }
}

/// BGRA pré-multiplicado do GDI → RGBA do canvas. Sem canal alfa (tudo zero) vira opaco.
fn to_rgba(px: &mut [u8]) {
    let opaque = px.chunks_exact(4).all(|p| p[3] == 0);
    for p in px.chunks_exact_mut(4) {
        p.swap(0, 2);
        if opaque {
            p[3] = 255;
        } else if p[3] != 0 && p[3] != 255 {
            let a = p[3] as u32;
            for c in &mut p[..3] {
                *c = (*c as u32 * 255 / a).min(255) as u8;
            }
        }
    }
}

#[tauri::command]
pub async fn thumbnail(path: String, size: u32) -> Result<Response, String> {
    blocking(move || {
        thumb(&path, size.clamp(16, 1024) as i32)
            .map(Response::new)
            .map_err(|e| format!("Sem miniatura: {e}"))
    })
    .await
}

/// PDFs temporários ficam no máximo uma semana: são cópias de documentos da pessoa.
const PDF_KEEP: Duration = Duration::from_secs(7 * 24 * 60 * 60);

/// Nome do PDF em cache: muda quando o documento muda.
fn pdf_name(path: &str, meta: &fs::Metadata) -> String {
    let mut h = DefaultHasher::new();
    (path.to_lowercase(), meta.last_write_time(), meta.len()).hash(&mut h);
    format!("{:016x}.pdf", h.finish())
}

fn cached_pdf(path: &str, dir: &Path, make: impl FnOnce(&Path, &Path) -> Result<(), String>) -> Result<PathBuf, String> {
    // um Office de cada vez, e o segundo pedido do mesmo arquivo já acha o cache
    static LOCK: Mutex<()> = Mutex::new(());
    let _one = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let meta = fs::metadata(path).map_err(io_msg)?;
    let out = dir.join(pdf_name(path, &meta));
    if out.is_file() {
        return Ok(out);
    }
    fs::create_dir_all(dir).map_err(io_msg)?;
    for old in fs::read_dir(dir).map_err(io_msg)?.flatten() {
        if old.metadata().and_then(|m| m.modified()).is_ok_and(|t| t.elapsed().is_ok_and(|e| e > PDF_KEEP)) {
            let _ = fs::remove_file(old.path());
        }
    }
    // grava com outro nome e renomeia: PDF pela metade nunca vira cache
    let tmp = out.with_extension("tmp.pdf");
    let _ = fs::remove_file(&tmp);
    let r = make(Path::new(path), &tmp).and_then(|()| fs::rename(&tmp, &out).map_err(io_msg));
    if r.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    r.map(|()| out)
}

/// Documento do Office inteiro como PDF temporário, em %LOCALAPPDATA%\Jupter\preview.
#[tauri::command]
pub async fn office_pdf(path: String) -> Result<String, String> {
    blocking(move || {
        let local = std::env::var_os("LOCALAPPDATA").ok_or("Não achei a pasta de dados locais.")?;
        let dir = Path::new(&local).join("Jupter").join("preview");
        cached_pdf(&path, &dir, crate::convert::office_pdf_from).map(|p| p.to_string_lossy().into_owned())
    })
    .await
}

/// Caixa "Abrir com…" do Windows.
#[tauri::command]
pub fn open_with(path: String) -> Result<(), String> {
    if !Path::new(&path).is_file() {
        return Err("O arquivo não existe mais.".into());
    }
    std::process::Command::new("rundll32.exe")
        .arg("shell32.dll,OpenAs_RunDLL")
        // sem aspas: o OpenAs_RunDLL toma o resto da linha inteiro como caminho
        .raw_arg(&path)
        .spawn()
        .map(drop)
        .map_err(|e| format!("Não foi possível abrir a escolha de programa: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn tmp(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("jupter-preview-{}-{name}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn pdf_em_cache_por_conteudo() {
        let dir = tmp("pdf");
        let src = dir.join("a.docx");
        fs::write(&src, "um").unwrap();
        let (cache, path) = (dir.join("cache"), src.to_str().unwrap());
        let ok = |_: &Path, out: &Path| fs::write(out, "%PDF").map_err(|e| e.to_string());
        let first = cached_pdf(path, &cache, ok).unwrap();
        // mesmo arquivo: não gera de novo
        assert_eq!(cached_pdf(path, &cache, |_, _| panic!()).unwrap(), first);
        // mudou: outro PDF; falha não deixa nada no cache
        fs::write(&src, "dois").unwrap();
        let fail = |_: &Path, out: &Path| fs::write(out, "meio").map_err(|e| e.to_string()).and(Err("x".to_string()));
        assert!(cached_pdf(path, &cache, fail).is_err());
        assert_eq!(fs::read_dir(&cache).unwrap().count(), 1);
        assert_ne!(cached_pdf(path, &cache, ok).unwrap(), first);
        fs::remove_dir_all(&dir).unwrap();
    }

    fn zip_with(path: &Path, files: &[(&str, &str)]) {
        let mut w = zip::ZipWriter::new(File::create(path).unwrap());
        let stored = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        for (name, body) in files {
            w.start_file(*name, stored).unwrap();
            w.write_all(body.as_bytes()).unwrap();
        }
        w.finish().unwrap();
    }

    #[test]
    fn metadados_e_comeco_do_arquivo() {
        let dir = tmp("info");
        let f = dir.join("a.txt");
        fs::write(&f, b"abcdef").unwrap();
        let p = f.to_str().unwrap();
        let i = info(p).unwrap();
        assert!(i.size == 6 && i.created.is_some() && i.modified.is_some());
        assert_eq!(head(p, 3).unwrap(), b"abc");
        assert!(head(dir.join("nada").to_str().unwrap(), 3).unwrap_err().contains("não existe"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn lista_zip_tar_targz_e_7z() {
        let dir = tmp("arq");
        let src = dir.join("src");
        fs::create_dir_all(&src).unwrap();
        fs::write(src.join("a.txt"), "12345").unwrap();

        let zip = dir.join("x.ZIP");
        zip_with(&zip, &[("pasta/a.txt", "12345")]);

        let tar = dir.join("x.tar");
        let mut b = tar::Builder::new(File::create(&tar).unwrap());
        b.append_path_with_name(src.join("a.txt"), "a.txt").unwrap();
        b.finish().unwrap();
        drop(b);
        let tgz = dir.join("x.tar.gz");
        let mut gz = flate2::write::GzEncoder::new(File::create(&tgz).unwrap(), Default::default());
        gz.write_all(&fs::read(&tar).unwrap()).unwrap();
        gz.finish().unwrap();

        let seven = dir.join("x.7z");
        sevenz_rust2::compress_to_path(&src, &seven).unwrap();

        for p in [zip, tar, tgz, seven] {
            let a = archive(p.to_str().unwrap()).unwrap();
            assert_eq!((a.total, a.more), (1, false), "{p:?}");
            assert_eq!(a.entries[0].size, 5, "{p:?}");
            assert!(a.entries[0].name.ends_with("a.txt"), "{p:?}");
        }
        for name in ["ruim.zip", "ruim.tar.gz", "ruim.7z"] {
            let p = dir.join(name);
            fs::write(&p, "isto nao e um compactado".repeat(40)).unwrap();
            assert!(archive(p.to_str().unwrap()).is_err(), "{name}");
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn le_xlsx() {
        let dir = tmp("xlsx");
        let p = dir.join("p.xlsx");
        let ns = r#"xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships""#;
        zip_with(&p, &[
            ("_rels/.rels", r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#),
            ("xl/workbook.xml", &format!(r#"<workbook {ns}><sheets><sheet name="Contas" sheetId="1" r:id="rId1"/></sheets></workbook>"#)),
            ("xl/_rels/workbook.xml.rels", r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>"#),
            ("xl/worksheets/sheet1.xml", &format!(r#"<worksheet {ns}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Item</t></is></c><c r="B1"><v>1.5</v></c></row></sheetData></worksheet>"#)),
        ]);
        let s = sheet(p.to_str().unwrap()).unwrap();
        assert_eq!((s.sheets, s.total), (vec!["Contas".to_string()], 1));
        assert_eq!(s.rows, vec![vec!["Item", "1,5"]]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn pixels_para_o_canvas() {
        let mut semalfa = [1, 2, 3, 0];
        to_rgba(&mut semalfa);
        assert_eq!(semalfa, [3, 2, 1, 255]);
        let mut meio = [0, 0, 64, 128];
        to_rgba(&mut meio);
        assert_eq!(meio, [127, 0, 0, 128]);
    }

    #[test]
    fn miniatura_do_windows() {
        let png = concat!(env!("CARGO_MANIFEST_DIR"), r"\icons\128x128.png").replace('/', "\\");
        let out = thumb(&png, 32).unwrap();
        assert_eq!(out.len(), 8 + 32 * 32 * 4);
    }
}

/// Libera um arquivo no asset protocol (o escopo começa vazio): só o que a prévia vai mostrar.
#[tauri::command]
pub fn allow_asset(app: tauri::AppHandle, path: String) -> Result<(), String> {
    use tauri::Manager;
    if !Path::new(&path).is_file() {
        return Err("O arquivo não existe mais.".into());
    }
    app.asset_protocol_scope().allow_file(&path).map_err(|e| format!("Não foi possível liberar a prévia: {e}"))
}
