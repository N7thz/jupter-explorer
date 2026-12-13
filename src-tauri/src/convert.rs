//! Conversão (Fase 4): imagens com `image` (HEIC/AVIF lidos pelo WIC do Windows), áudio e vídeo
//! com FFmpeg, planilhas para CSV/JSON com `calamine` e documentos para PDF com o LibreOffice.
//! O original nunca é alterado: a saída é um arquivo novo ao lado, e Desfazer apaga só as saídas.

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read, Write};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, State};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const IMAGE_IN: &[&str] = &["png", "jpg", "jpeg", "jfif", "webp", "gif", "bmp", "tif", "tiff", "ico", "heic", "heif", "avif"];
const VIDEO_IN: &[&str] = &["mp4", "mkv", "mov", "avi", "webm", "wmv", "flv", "m4v", "mpg", "mpeg", "3gp"];
const AUDIO_IN: &[&str] = &["mp3", "wav", "flac", "ogg", "m4a", "aac", "wma", "opus"];
const SHEET_IN: &[&str] = &["xlsx", "xlsm", "xls", "ods"];
const DOC_IN: &[&str] = &["docx", "doc", "odt", "rtf", "pptx", "ppt", "odp", "txt", "md"];

/// Formatos de saída para uma extensão (minúscula, sem ponto); vazio = não converte.
pub fn targets(ext: &str) -> Vec<&'static str> {
    let mut t: Vec<&str> = if IMAGE_IN.contains(&ext) {
        vec!["jpg", "png", "webp", "avif", "pdf"]
    } else if VIDEO_IN.contains(&ext) {
        vec!["mp4", "webm", "gif", "mp3"]
    } else if AUDIO_IN.contains(&ext) {
        vec!["mp3", "wav", "flac", "ogg"]
    } else if SHEET_IN.contains(&ext) {
        vec!["csv", "json", "pdf"]
    } else if DOC_IN.contains(&ext) {
        vec!["pdf"]
    } else {
        vec![]
    };
    // "jpeg" → jpg seria só renomear
    t.retain(|f| *f != ext && !(ext == "jpeg" && *f == "jpg"));
    t
}

/// Opções da janela de conversão. Tudo vazio = a conversão padrão.
#[derive(Deserialize, Default, Clone, Copy)]
#[serde(default, rename_all = "camelCase")]
pub struct ConvertOpts {
    /// imagem (JPG, WebP, AVIF): 1 a 100
    quality: Option<u8>,
    /// imagem: fator de redução (0.5 = 50%)
    scale: Option<f64>,
    /// imagem: largura máxima em px (só reduz)
    max_width: Option<u32>,
    /// vídeo: início e fim do trecho, em segundos
    start: Option<f64>,
    end: Option<f64>,
    /// vídeo (MP4, WebM, GIF): altura máxima em px
    height: Option<u32>,
    /// vídeo (MP4, WebM): fator de qualidade do FFmpeg, menor é melhor
    crf: Option<u8>,
}

#[derive(Default)]
pub struct ConvertState {
    jobs: Mutex<HashMap<u32, Arc<AtomicBool>>>,
    /// arquivos criados por conversões: os únicos que Desfazer pode apagar
    made: Mutex<HashSet<PathBuf>>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Progress {
    job: u32,
    done: usize,
    total: usize,
    current: Option<String>,
    /// 0..1 do arquivo atual, quando se sabe (FFmpeg)
    fraction: Option<f64>,
}

#[derive(Serialize)]
pub struct Failure {
    path: String,
    message: String,
}

#[derive(Serialize)]
pub struct Summary {
    outputs: Vec<String>,
    errors: Vec<Failure>,
    cancelled: bool,
}

#[tauri::command]
pub fn convert_targets(ext: String) -> Vec<&'static str> {
    targets(&ext.to_lowercase())
}

/// Converte `paths` para `to`, um por vez, avisando pelo evento "convert-progress".
#[tauri::command]
pub async fn convert(app: AppHandle, state: State<'_, ConvertState>, job: u32, paths: Vec<String>, to: String, opts: Option<ConvertOpts>) -> Result<Summary, String> {
    let opts = opts.unwrap_or_default();
    let cancel = Arc::new(AtomicBool::new(false));
    state.jobs.lock().unwrap().insert(job, cancel.clone());
    let to = to.to_lowercase();
    let app2 = app.clone();
    let run = tauri::async_runtime::spawn_blocking(move || {
        let total = paths.len();
        let mut s = Summary { outputs: vec![], errors: vec![], cancelled: false };
        for (done, p) in paths.iter().enumerate() {
            if cancel.load(Ordering::SeqCst) {
                s.cancelled = true;
                break;
            }
            let emit = |fraction| {
                let _ = app2.emit("convert-progress", Progress { job, done, total, current: Some(p.clone()), fraction });
            };
            emit(None);
            match convert_one(Path::new(p), &to, &opts, &cancel, &emit) {
                Ok(outs) => s.outputs.extend(outs.iter().map(|o| o.to_string_lossy().into_owned())),
                Err(_) if cancel.load(Ordering::SeqCst) => s.cancelled = true,
                Err(message) => s.errors.push(Failure { path: p.clone(), message }),
            }
        }
        let _ = app2.emit("convert-progress", Progress { job, done: total, total, current: None, fraction: None });
        s
    });
    let res = run.await.map_err(|e| format!("Falha na conversão: {e}"));
    state.jobs.lock().unwrap().remove(&job);
    let s = res?;
    state.made.lock().unwrap().extend(s.outputs.iter().map(PathBuf::from));
    Ok(s)
}

#[tauri::command]
pub fn cancel_convert(state: State<'_, ConvertState>, job: u32) {
    if let Some(c) = state.jobs.lock().unwrap().get(&job) {
        c.store(true, Ordering::SeqCst);
    }
}

/// Apaga saídas de conversões desta sessão do app (nunca outros arquivos).
#[tauri::command]
pub fn undo_convert(state: State<'_, ConvertState>, outputs: Vec<String>) -> Result<(), String> {
    let mut made = state.made.lock().unwrap();
    let mut failed = vec![];
    for o in outputs {
        let p = PathBuf::from(&o);
        if !made.remove(&p) {
            continue;
        }
        if let Err(e) = std::fs::remove_file(&p)
            && e.kind() != std::io::ErrorKind::NotFound
        {
            failed.push(format!("{o}: {e}"));
        }
    }
    if failed.is_empty() { Ok(()) } else { Err(format!("Não foi possível desfazer: {}", failed.join("; "))) }
}

fn ext_of(p: &Path) -> String {
    p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default()
}

/// "foto.png" → "foto.webp"; se existir, "foto (2).webp", ...
fn output_for(src: &Path, to: &str) -> PathBuf {
    let stem = src.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    free_name(src.parent().unwrap_or(Path::new(".")), &stem, to)
}

pub(crate) fn free_name(dir: &Path, stem: &str, to: &str) -> PathBuf {
    let mut out = dir.join(format!("{stem}.{to}"));
    let mut n = 2;
    while out.exists() {
        out = dir.join(format!("{stem} ({n}).{to}"));
        n += 1;
    }
    out
}

fn convert_one(src: &Path, to: &str, opts: &ConvertOpts, cancel: &AtomicBool, emit: &dyn Fn(Option<f64>)) -> Result<Vec<PathBuf>, String> {
    if !src.is_file() {
        return Err("O arquivo não existe mais.".into());
    }
    let ext = ext_of(src);
    if !targets(&ext).contains(&to) {
        return Err(format!("Não converto .{ext} para {}.", to.to_uppercase()));
    }
    let out = output_for(src, to);
    let mut made = vec![out.clone()];
    let r = if IMAGE_IN.contains(&ext.as_str()) {
        image_to(src, &out, to, opts, cancel)
    } else if VIDEO_IN.contains(&ext.as_str()) || AUDIO_IN.contains(&ext.as_str()) {
        ffmpeg(src, &out, to, opts, cancel, emit)
    } else if SHEET_IN.contains(&ext.as_str()) && to != "pdf" {
        made.clear();
        sheet_to(src, &out, to, &mut made)
    } else {
        office_pdf_from(src, &out)
    };
    if r.is_err() {
        made.iter().for_each(|p| {
            let _ = std::fs::remove_file(p); // não deixa saída pela metade
        });
    }
    r.map(|()| made)
}

// ---------- imagens ----------

pub(crate) fn load_image(src: &Path) -> Result<image::DynamicImage, String> {
    match image::ImageReader::open(src).and_then(|r| r.with_guessed_format()).map_err(|e| e.to_string()).and_then(|r| r.decode().map_err(|e| e.to_string())) {
        Ok(img) => Ok(img),
        // HEIC, AVIF e o que mais o Windows souber ler
        Err(e) => wic::decode(src).map_err(|w| format!("Não consegui ler a imagem ({e}; Windows: {w}). Para HEIC, instale as Extensões de Imagem HEIF da Microsoft Store.")),
    }
}

/// Reduz mantendo a proporção; nunca amplia.
fn resize(img: image::DynamicImage, o: &ConvertOpts) -> image::DynamicImage {
    let w = img.width();
    let scaled = o.scale.map_or(w, |s| (w as f64 * s).round() as u32);
    let target = scaled.min(o.max_width.unwrap_or(w)).max(1);
    if target >= w {
        return img;
    }
    img.resize(target, u32::MAX, image::imageops::FilterType::Lanczos3)
}

/// O `image` só grava WebP sem perdas: com qualidade escolhida, quem grava é o FFmpeg.
fn webp_lossy(img: &image::DynamicImage, out: &Path, quality: u8, cancel: &AtomicBool) -> Result<(), String> {
    let tmp = std::env::temp_dir().join(format!("jupter-webp-{}-{}.png", std::process::id(), out.file_stem().unwrap_or_default().to_string_lossy()));
    img.to_rgba8().save(&tmp).map_err(|e| format!("Falha ao preparar o WEBP: {e}"))?;
    let q = quality.to_string();
    let r = run_ffmpeg(&[], &tmp, &["-c:v", "libwebp", "-quality", &q], out, cancel, &mut |_, _| {}).map(drop);
    let _ = std::fs::remove_file(&tmp);
    r
}

fn image_to(src: &Path, out: &Path, to: &str, o: &ConvertOpts, cancel: &AtomicBool) -> Result<(), String> {
    let img = resize(load_image(src)?, o);
    let quality = o.quality.map(|q| q.clamp(1, 100));
    let create = || std::fs::File::create(out).map(std::io::BufWriter::new).map_err(|e| e.to_string());
    let err = |e: image::ImageError| format!("Falha ao gravar {}: {e}", to.to_uppercase());
    match to {
        // JPG não tem transparência
        "jpg" => match quality {
            Some(q) => image::codecs::jpeg::JpegEncoder::new_with_quality(create()?, q).encode_image(&img.to_rgb8()).map_err(err),
            None => img.to_rgb8().save_with_format(out, image::ImageFormat::Jpeg).map_err(err),
        },
        "png" => img.save_with_format(out, image::ImageFormat::Png).map_err(err),
        "webp" => match quality {
            Some(q) => webp_lossy(&img, out, q, cancel),
            None => img.to_rgba8().save_with_format(out, image::ImageFormat::WebP).map_err(err),
        },
        "avif" => match quality {
            Some(q) => img.to_rgba8().write_with_encoder(image::codecs::avif::AvifEncoder::new_with_speed_quality(create()?, 4, q)).map_err(err),
            None => img.to_rgba8().save_with_format(out, image::ImageFormat::Avif).map_err(err),
        },
        "pdf" => {
            let rgb = img.to_rgb8();
            let mut jpg = Vec::new();
            image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpg, 92).encode_image(&rgb).map_err(err)?;
            std::fs::write(out, pdf_with_jpeg(&jpg, rgb.width(), rgb.height())).map_err(|e| format!("Falha ao gravar o PDF: {e}"))
        }
        _ => unreachable!(),
    }
}

/// PDF de uma página com a imagem JPEG no tamanho dela (96 dpi).
pub(crate) fn pdf_with_jpeg(jpg: &[u8], w: u32, h: u32) -> Vec<u8> {
    let (pw, ph) = (w as f64 * 0.75, h as f64 * 0.75);
    let content = format!("q {pw:.2} 0 0 {ph:.2} 0 0 cm /Im0 Do Q");
    let mut pdf = b"%PDF-1.4\n".to_vec();
    let mut offs = vec![];
    let mut obj = |pdf: &mut Vec<u8>, body: &[u8]| {
        offs.push(pdf.len());
        pdf.extend(format!("{} 0 obj\n", offs.len()).as_bytes());
        pdf.extend(body);
        pdf.extend(b"\nendobj\n");
    };
    obj(&mut pdf, b"<</Type/Catalog/Pages 2 0 R>>");
    obj(&mut pdf, b"<</Type/Pages/Kids[3 0 R]/Count 1>>");
    obj(&mut pdf, format!("<</Type/Page/Parent 2 0 R/MediaBox[0 0 {pw:.2} {ph:.2}]/Resources<</XObject<</Im0 4 0 R>>>>/Contents 5 0 R>>").as_bytes());
    let mut img = format!("<</Type/XObject/Subtype/Image/Width {w}/Height {h}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode/Length {}>>\nstream\n", jpg.len()).into_bytes();
    img.extend(jpg);
    img.extend(b"\nendstream");
    obj(&mut pdf, &img);
    obj(&mut pdf, format!("<</Length {}>>\nstream\n{content}\nendstream", content.len()).as_bytes());
    let xref = pdf.len();
    pdf.extend(format!("xref\n0 {}\n0000000000 65535 f \n", offs.len() + 1).as_bytes());
    for o in &offs {
        pdf.extend(format!("{o:010} 00000 n \n").as_bytes());
    }
    pdf.extend(format!("trailer\n<</Size {}/Root 1 0 R>>\nstartxref\n{xref}\n%%EOF\n", offs.len() + 1).as_bytes());
    pdf
}

mod wic {
    use std::path::Path;
    use windows::Win32::Foundation::GENERIC_READ;
    use windows::Win32::Graphics::Imaging::*;
    use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx};
    use windows::core::HSTRING;

    /// Lê a primeira imagem do arquivo com os codecs do Windows (HEIC/AVIF exigem as extensões da Store).
    pub fn decode(src: &Path) -> windows::core::Result<image::DynamicImage> {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let f: IWICImagingFactory = CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)?;
            let dec = f.CreateDecoderFromFilename(&HSTRING::from(src.as_os_str()), None, GENERIC_READ, WICDecodeMetadataCacheOnDemand)?;
            let frame = dec.GetFrame(0)?;
            let conv = f.CreateFormatConverter()?;
            conv.Initialize(&frame, &GUID_WICPixelFormat32bppRGBA, WICBitmapDitherTypeNone, None, 0.0, WICBitmapPaletteTypeCustom)?;
            let (mut w, mut h) = (0, 0);
            conv.GetSize(&mut w, &mut h)?;
            let mut buf = vec![0u8; w as usize * h as usize * 4];
            conv.CopyPixels(std::ptr::null(), w * 4, &mut buf)?;
            Ok(image::DynamicImage::ImageRgba8(image::RgbaImage::from_raw(w, h, buf).unwrap()))
        }
    }
}

// ---------- áudio e vídeo ----------

/// FFmpeg ao lado do app ou no PATH.
fn find_tool(exe: &str, extra: &[&str]) -> Option<PathBuf> {
    let here = std::env::current_exe().ok()?.with_file_name(exe);
    if here.exists() {
        return Some(here);
    }
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path).map(|d| d.join(exe)).chain(extra.iter().map(PathBuf::from)).find(|p| p.exists())
}

fn ffmpeg(src: &Path, out: &Path, to: &str, o: &ConvertOpts, cancel: &AtomicBool, emit: &dyn Fn(Option<f64>)) -> Result<(), String> {
    let crf = o.crf.map(|c| c.clamp(0, 63).to_string());
    let mut args: Vec<&str> = match to {
        "mp4" => vec!["-c:v", "libx264", "-preset", "veryfast", "-crf", crf.as_deref().unwrap_or("23"), "-pix_fmt", "yuv420p", "-c:a", "aac"],
        "webm" => vec!["-c:v", "libvpx-vp9", "-b:v", "0", "-crf", crf.as_deref().unwrap_or("32"), "-row-mt", "1", "-c:a", "libopus"],
        "gif" => vec!["-an"],
        "mp3" => vec!["-vn", "-c:a", "libmp3lame", "-q:a", "2"],
        "ogg" => vec!["-vn", "-c:a", "libvorbis", "-q:a", "5"],
        _ => vec!["-vn"], // wav, flac
    };
    // -2 e trunc: o H.264 exige lados pares
    let vf = match (to, o.height) {
        ("gif", h) => {
            let limit = h.map(|h| format!(",scale=-2:'min({h},ih)'")).unwrap_or_default();
            Some(format!("fps=12,scale='min(640,iw)':-2:flags=lanczos{limit}"))
        }
        ("mp4" | "webm", Some(h)) => Some(format!("scale=-2:'trunc(min({h},ih)/2)*2'")),
        _ => None,
    };
    if let Some(vf) = &vf {
        args.extend(["-vf", vf]);
    }
    let from = o.start.unwrap_or(0.0).max(0.0);
    if o.end.is_some_and(|end| end <= from) {
        return Err("O fim do trecho precisa ser depois do início.".into());
    }
    let (ss, until) = (from.to_string(), o.end.map(|e| e.to_string()));
    let mut input: Vec<&str> = vec![];
    if o.start.is_some() {
        input.extend(["-ss", &ss]);
    }
    if let Some(e) = &until {
        input.extend(["-to", e]);
    }
    let total = run_ffmpeg(&input, src, &args, out, cancel, &mut |done, duration| {
        let len = o.end.map_or(duration, |e| e.min(duration)) - from;
        if len > 0.0 {
            emit(Some((done / len).clamp(0.0, 1.0)));
        }
    })?;
    // início depois do fim do vídeo: o FFmpeg "dá certo" e grava um arquivo vazio
    if total.is_some_and(|d| from >= d) {
        return Err("O início do trecho passa do fim do vídeo.".into());
    }
    Ok(())
}

/// Roda o FFmpeg; `progress` recebe (segundos já gravados, duração da entrada). Devolve a duração, se houver.
fn run_ffmpeg(input: &[&str], src: &Path, args: &[&str], out: &Path, cancel: &AtomicBool, progress: &mut dyn FnMut(f64, f64)) -> Result<Option<f64>, String> {
    let exe = find_tool("ffmpeg.exe", &[]).ok_or("O FFmpeg não foi encontrado (ffmpeg.exe ao lado do app ou no PATH).")?;
    let mut child = Command::new(exe)
        .args(["-hide_banner", "-nostdin", "-y"])
        .args(input)
        .arg("-i")
        .arg(src)
        .args(args)
        .args(["-progress", "pipe:1", "-nostats"])
        .arg(out)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("Não foi possível iniciar o FFmpeg: {e}"))?;
    // duração vem no stderr ("Duration: 00:01:02.50"); o resto do stderr vira a mensagem de erro
    let duration = Arc::new(Mutex::new(None::<f64>));
    let mut stderr = child.stderr.take().unwrap();
    let d2 = duration.clone();
    let err_thread = std::thread::spawn(move || {
        let mut text = String::new();
        let mut buf = [0u8; 4096];
        while let Ok(n) = stderr.read(&mut buf) {
            if n == 0 {
                break;
            }
            text.push_str(&String::from_utf8_lossy(&buf[..n]));
            if d2.lock().unwrap().is_none()
                && let Some(i) = text.find("Duration: ")
            {
                *d2.lock().unwrap() = parse_hms(&text[i + 10..]);
            }
        }
        text
    });
    for line in BufReader::new(child.stdout.take().unwrap()).lines().map_while(Result::ok) {
        if cancel.load(Ordering::SeqCst) {
            let _ = child.kill();
            break;
        }
        if let Some(us) = line.strip_prefix("out_time_us=").and_then(|v| v.trim().parse::<f64>().ok())
            && let Some(d) = *duration.lock().unwrap()
            && d > 0.0
        {
            progress(us / 1e6, d);
        }
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    let log = err_thread.join().unwrap_or_default();
    if cancel.load(Ordering::SeqCst) {
        return Err("Cancelado.".into());
    }
    if !status.success() {
        let last = log.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("erro desconhecido");
        return Err(format!("O FFmpeg falhou: {last}"));
    }
    let total = *duration.lock().unwrap();
    Ok(total)
}

/// "00:01:02.50, start..." → 62.5
fn parse_hms(s: &str) -> Option<f64> {
    let t = s.split(',').next()?.trim();
    let mut parts = t.split(':').map(|p| p.parse::<f64>().ok());
    Some(parts.next()?? * 3600.0 + parts.next()?? * 60.0 + parts.next()??)
}

// ---------- planilhas e documentos ----------

/// Planilha com uma aba: `out`. Com várias: CSV vira um arquivo por aba ("livro - Aba.csv") e JSON um objeto { "Aba": linhas }.
/// Cada arquivo criado entra em `made`, para quem chama apagar se algo falhar no meio.
fn sheet_to(src: &Path, out: &Path, to: &str, made: &mut Vec<PathBuf>) -> Result<(), String> {
    use calamine::{Data, Reader, open_workbook_auto};
    let mut wb = open_workbook_auto(src).map_err(|e| format!("Não consegui abrir a planilha: {e}"))?;
    let cell = |c: &Data| match c {
        Data::Empty => String::new(),
        c => c.to_string(),
    };
    let mut sheets: Vec<(String, Vec<Vec<String>>)> = vec![];
    for (name, range) in wb.worksheets() {
        sheets.push((name, range.rows().map(|r| r.iter().map(cell).collect()).collect()));
    }
    if sheets.is_empty() {
        return Err("A planilha não tem abas.".into());
    }
    let create = |p: &Path| std::fs::File::create(p).map(std::io::BufWriter::new).map_err(|e| e.to_string());
    let fail = |e: std::io::Error| format!("Falha ao gravar: {e}");
    if to == "csv" {
        // BOM para o Excel abrir com acentos; ";" porque o Excel em pt-BR usa vírgula decimal
        let quote = |s: &String| if s.contains([';', '"', '\n', '\r']) { format!("\"{}\"", s.replace('"', "\"\"")) } else { s.clone() };
        let many = sheets.len() > 1;
        let stem = src.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        for (n, (name, rows)) in sheets.iter().enumerate() {
            let path = if many {
                let clean: String = name.chars().map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { '_' } else { c }).collect();
                let clean = clean.trim_end_matches(['.', ' ']);
                let clean = if clean.is_empty() { format!("Aba {}", n + 1) } else { clean.to_string() };
                free_name(src.parent().unwrap_or(Path::new(".")), &format!("{stem} - {clean}"), to)
            } else {
                out.to_path_buf()
            };
            let mut f = create(&path)?;
            made.push(path);
            f.write_all("\u{feff}".as_bytes())
                .and_then(|()| rows.iter().try_for_each(|r| writeln!(f, "{}\r", r.iter().map(quote).collect::<Vec<_>>().join(";"))))
                .and_then(|()| f.flush())
                .map_err(fail)?;
        }
    } else {
        struct Book<'a>(&'a [(String, Vec<Vec<String>>)]);
        impl serde::Serialize for Book<'_> {
            fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
                use serde::ser::SerializeMap;
                let mut m = s.serialize_map(Some(self.0.len()))?; // mantém a ordem das abas
                self.0.iter().try_for_each(|(k, v)| m.serialize_entry(k, v))?;
                m.end()
            }
        }
        let mut f = create(out)?;
        made.push(out.to_path_buf());
        if let [(_, rows)] = sheets.as_slice() {
            serde_json::to_writer_pretty(&mut f, rows)
        } else {
            serde_json::to_writer_pretty(&mut f, &Book(&sheets))
        }
        .map_err(std::io::Error::other)
        .and_then(|()| f.flush())
        .map_err(fail)?;
    }
    Ok(())
}

/// Exporta para PDF pelo Word, Excel ou PowerPoint via COM. Erro vazio = Office não instalado (tenta o LibreOffice).
pub(crate) fn office_pdf_from(src: &Path, out: &Path) -> Result<(), String> {
    // Microsoft Office primeiro (quem tem costuma preferir), LibreOffice se não houver
    ms_office_to_pdf(src, out).or_else(|ms| office_to_pdf(src, out).map_err(|lo| if ms.is_empty() { lo } else { ms }))
}

fn ms_office_to_pdf(src: &Path, out: &Path) -> Result<(), String> {
    let ext = ext_of(src);
    // caminhos vão por variável de ambiente, nunca dentro do texto do script
    let script = if SHEET_IN.contains(&ext.as_str()) {
        "$a=New-Object -ComObject Excel.Application; $a.DisplayAlerts=$false; $a.AutomationSecurity=3; try { $d=$a.Workbooks.Open($env:JSRC, 0, $true, 5, 'x'); $d.ExportAsFixedFormat(0, $env:JOUT); $d.Close($false) } finally { $a.Quit() }"
    } else if ["pptx", "ppt", "pptm", "ppsx", "pps", "odp"].contains(&ext.as_str()) {
        "$a=New-Object -ComObject PowerPoint.Application; $s=$a.AutomationSecurity; $a.AutomationSecurity=3; try { $d=$a.Presentations.Open($env:JSRC, -1, 0, 0); $d.SaveAs($env:JOUT, 32); $d.Close() } finally { $a.AutomationSecurity=$s; if ($a.Presentations.Count -eq 0) { $a.Quit() } }"
    } else {
        "$a=New-Object -ComObject Word.Application; $a.Visible=$false; $a.DisplayAlerts=0; $a.AutomationSecurity=3; try { $d=$a.Documents.Open($env:JSRC, $false, $true, $false, 'x'); $d.ExportAsFixedFormat($env:JOUT, 17); $d.Close(0) } finally { $a.Quit() }"
    };
    let o = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script])
        .env("JSRC", src)
        .env("JOUT", out)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|_| String::new())?;
    if o.status.success() && out.exists() {
        return Ok(());
    }
    let err = String::from_utf8_lossy(&o.stderr);
    // 80040154 = classe COM não registrada: Office não instalado
    if err.contains("80040154") {
        return Err(String::new());
    }
    Err(format!("O Office não conseguiu gerar o PDF: {}", err.lines().find(|l| !l.trim().is_empty()).unwrap_or("erro desconhecido").trim()))
}

fn office_to_pdf(src: &Path, out: &Path) -> Result<(), String> {
    let exe = find_tool(
        "soffice.exe",
        &[r"C:\Program Files\LibreOffice\program\soffice.exe", r"C:\Program Files (x86)\LibreOffice\program\soffice.exe"],
    )
    .ok_or("Para converter documentos em PDF, instale o Microsoft Office ou o LibreOffice.")?;
    let tmp = std::env::temp_dir().join(format!("jupter-pdf-{}-{}", std::process::id(), out.file_name().unwrap().to_string_lossy()));
    std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    let r = Command::new(exe)
        .args(["--headless", "--norestore", "--convert-to", "pdf", "--outdir"])
        .arg(&tmp)
        .arg(src)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("Não foi possível iniciar o LibreOffice: {e}"));
    let made = tmp.join(src.with_extension("pdf").file_name().unwrap());
    let res = r.and_then(|o| {
        if made.exists() {
            std::fs::copy(&made, out).map(|_| ()).map_err(|e| e.to_string())
        } else {
            Err(format!("O LibreOffice não gerou o PDF: {}", String::from_utf8_lossy(&o.stderr).trim()))
        }
    });
    let _ = std::fs::remove_dir_all(&tmp);
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn alvos_por_tipo() {
        assert_eq!(targets("png"), ["jpg", "webp", "avif", "pdf"]);
        assert_eq!(targets("jpeg"), ["png", "webp", "avif", "pdf"]);
        assert_eq!(targets("mp3"), ["wav", "flac", "ogg"]);
        assert!(targets("exe").is_empty());
        assert_eq!(parse_hms("00:01:02.50, start: 0"), Some(62.5));
    }

    #[test]
    fn converte_imagem_e_planilha() {
        let dir = std::env::temp_dir().join(format!("jupter-conv-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("teste.png");
        image::RgbaImage::from_pixel(40, 30, image::Rgba([200, 10, 10, 255])).save(&src).unwrap();
        let no = AtomicBool::new(false);
        for to in ["jpg", "webp", "pdf"] {
            let out = convert_one(&src, to, &ConvertOpts::default(), &no, &|_| {}).unwrap().remove(0);
            assert!(out.exists(), "{to}");
        }
        // não sobrescreve: segunda conversão vira "teste (2).jpg"
        assert!(convert_one(&src, "jpg", &ConvertOpts::default(), &no, &|_| {}).unwrap()[0].ends_with("teste (2).jpg"));
        assert!(image::open(dir.join("teste.jpg")).is_ok());
        assert!(std::fs::read(dir.join("teste.pdf")).unwrap().starts_with(b"%PDF-1.4"));
        assert!(convert_one(&src, "mp4", &ConvertOpts::default(), &no, &|_| {}).is_err());
        // sem Office nem LibreOffice nesta máquina: mensagem clara, sem PDF pela metade
        let doc = dir.join("nota.txt");
        std::fs::write(&doc, "oi").unwrap();
        match convert_one(&doc, "pdf", &ConvertOpts::default(), &no, &|_| {}) {
            Ok(out) => assert!(out[0].exists()),
            Err(e) => assert!(e.contains("Office") || e.contains("LibreOffice"), "{e}"),
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn opcoes_de_conversao() {
        let dir = std::env::temp_dir().join(format!("jupter-opts-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("ruido.png");
        image::RgbImage::from_fn(200, 100, |x, y| image::Rgb([(x * 37 % 256) as u8, (y * 91 % 256) as u8, ((x * y) % 256) as u8])).save(&src).unwrap();
        let no = AtomicBool::new(false);
        let run = |to: &str, o: ConvertOpts| convert_one(&src, to, &o, &no, &|_| {}).unwrap().remove(0);
        let size = |p: &Path| std::fs::metadata(p).unwrap().len();
        for to in ["jpg", "avif"] {
            let low = run(to, ConvertOpts { quality: Some(10), ..Default::default() });
            let high = run(to, ConvertOpts { quality: Some(95), ..Default::default() });
            assert!(size(&low) < size(&high), "{to}");
        }
        let half = run("jpg", ConvertOpts { scale: Some(0.5), ..Default::default() });
        assert_eq!(image::image_dimensions(half).unwrap(), (100, 50));
        let max = run("webp", ConvertOpts { max_width: Some(80), ..Default::default() });
        assert_eq!(image::image_dimensions(max).unwrap(), (80, 40));
        // largura máxima maior que a imagem não amplia
        let same = run("jpg", ConvertOpts { max_width: Some(4000), ..Default::default() });
        assert_eq!(image::image_dimensions(same).unwrap(), (200, 100));
        // trecho invertido é recusado antes de rodar o FFmpeg, sem deixar arquivo
        let video = dir.join("v.mp4");
        std::fs::write(&video, "x").unwrap();
        let bad = ConvertOpts { start: Some(5.0), end: Some(2.0), ..Default::default() };
        assert!(convert_one(&video, "webm", &bad, &no, &|_| {}).unwrap_err().contains("fim do trecho"));
        assert!(!dir.join("v.webm").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Precisa do FFmpeg: `cargo test -p jupter-explorer -- --include-ignored` com ele no PATH.
    #[test]
    #[ignore]
    fn opcoes_com_ffmpeg() {
        let dir = std::env::temp_dir().join(format!("jupter-ff-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("v.mp4");
        let exe = find_tool("ffmpeg.exe", &[]).expect("ffmpeg");
        let ok = Command::new(&exe).args(["-loglevel", "error", "-f", "lavfi", "-i", "testsrc=duration=4:size=640x480:rate=10"]).arg(&src).status().unwrap();
        assert!(ok.success());
        let no = AtomicBool::new(false);
        let cut = ConvertOpts { start: Some(1.0), end: Some(3.0), height: Some(240), crf: Some(28), ..Default::default() };
        for to in ["webm", "gif"] {
            assert!(convert_one(&src, to, &cut, &no, &|_| {}).unwrap()[0].exists(), "{to}");
        }
        let late = ConvertOpts { start: Some(60.0), ..Default::default() };
        assert!(convert_one(&src, "webm", &late, &no, &|_| {}).is_err());
        let png = dir.join("i.png");
        image::RgbImage::from_pixel(64, 64, image::Rgb([9, 9, 9])).save(&png).unwrap();
        let webp = convert_one(&png, "webp", &ConvertOpts { quality: Some(60), ..Default::default() }, &no, &|_| {}).unwrap().remove(0);
        assert_eq!(image::image_dimensions(webp).unwrap(), (64, 64));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
