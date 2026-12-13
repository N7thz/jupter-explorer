//! Ações rápidas (Fase 7): girar imagem, juntar PDFs, imagens num PDF, papel de parede, hash e comparar.
//! Como na conversão, o original nunca muda: o resultado é um arquivo novo ao lado (Desfazer o manda
//! para a Lixeira). Os trabalhos longos usam os jobs do `fileops` (cancelar = `cancel_transfer`).

use crate::convert::{free_name, load_image, pdf_with_jpeg};
use crate::fileops::{OpsState, job};
use lopdf::{Dictionary, Document, Object, ObjectId};
use serde::Serialize;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter, State};

const CANCELLED: &str = "Cancelado.";
/// o que dá para girar sem perder nada além da recompressão (GIF animado perderia os quadros)
const ROTATABLE: &[&str] = &["png", "jpg", "jpeg", "jfif", "webp", "bmp", "tif", "tiff", "ico"];
/// o que o Windows aceita como papel de parede
const WALLPAPER: &[&str] = &["jpg", "jpeg", "jfif", "png", "bmp", "gif", "tif", "tiff"];

fn ext_of(p: &Path) -> String {
    p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default()
}

fn stem_of(p: &Path) -> String {
    p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default()
}

fn tick(app: &AppHandle, job: u32, done: usize, total: usize, current: &Path) {
    let _ = app.emit("ops-progress", serde_json::json!({ "job": job, "done": done, "total": total, "current": current.to_string_lossy() }));
}

/// Roda `f` para cada caminho; falhou ou cancelou: apaga o que já tinha feito (tudo ou nada).
fn each(app: &AppHandle, job: u32, paths: &[String], stop: &AtomicBool, f: impl Fn(&Path) -> Result<PathBuf, String>) -> Result<Vec<String>, String> {
    let mut made = vec![];
    let r = (|| {
        for (i, p) in paths.iter().enumerate() {
            if stop.load(Ordering::Relaxed) {
                return Err(CANCELLED.to_string());
            }
            tick(app, job, i, paths.len(), Path::new(p));
            made.push(f(Path::new(p)).map_err(|e| format!("{}: {e}", Path::new(p).file_name().unwrap_or_default().to_string_lossy()))?);
        }
        Ok(())
    })();
    if let Err(e) = r {
        made.iter().for_each(|m| drop(std::fs::remove_file(m)));
        return Err(e);
    }
    Ok(made.iter().map(|m| m.to_string_lossy().into_owned()).collect())
}

// ---------- girar ----------

/// Grava "foto (girada).jpg" ao lado, já com a orientação do EXIF aplicada.
fn rotate(src: &Path, left: bool) -> Result<PathBuf, String> {
    let ext = ext_of(src);
    if !ROTATABLE.contains(&ext.as_str()) {
        return Err(format!("Não sei girar .{ext} sem perder conteúdo."));
    }
    let dec = image::ImageReader::open(src).and_then(|r| r.with_guessed_format()).map_err(|e| e.to_string())?;
    let mut dec = dec.into_decoder().map_err(|e| e.to_string())?;
    let orient = image::ImageDecoder::orientation(&mut dec).unwrap_or(image::metadata::Orientation::NoTransforms);
    let mut img = image::DynamicImage::from_decoder(dec).map_err(|e| e.to_string())?;
    img.apply_orientation(orient);
    let img = if left { img.rotate270() } else { img.rotate90() };
    let out = free_name(src.parent().ok_or("Arquivo sem pasta.")?, &format!("{} (girada)", stem_of(src)), &ext);
    let err = |e: image::ImageError| format!("Falha ao gravar: {e}");
    let r = match ext.as_str() {
        "jpg" | "jpeg" | "jfif" => {
            let f = std::fs::File::create(&out).map(std::io::BufWriter::new).map_err(|e| e.to_string())?;
            image::codecs::jpeg::JpegEncoder::new_with_quality(f, 95).encode_image(&img.to_rgb8()).map_err(err)
        }
        _ => img.save_with_format(&out, image::ImageFormat::from_extension(&ext).ok_or("Formato desconhecido.")?).map_err(err),
    };
    if r.is_err() {
        let _ = std::fs::remove_file(&out);
    }
    r.map(|()| out)
}

#[tauri::command]
pub async fn rotate_images(app: AppHandle, ops: State<'_, OpsState>, job: u32, paths: Vec<String>, left: bool) -> Result<Vec<String>, String> {
    self::job(&ops, job, move |stop| each(&app, job, &paths, &stop, |p| rotate(p, left))).await
}

// ---------- PDF ----------

/// Junta os documentos na ordem dada. Atributos herdados da árvore de páginas (tamanho, recursos)
/// passam para cada página, que ganha um pai novo.
// shortcut: marcadores, formulários e links entre documentos se perdem; usar um merge completo se pedirem.
fn merge(docs: Vec<Document>) -> Result<Document, String> {
    let mut out = Document::with_version("1.5");
    let mut kids: Vec<ObjectId> = vec![];
    let mut next = 1;
    for mut d in docs {
        d.renumber_objects_with(next);
        for (_, pid) in d.get_pages() {
            let mut add: Vec<(&[u8], Object)> = vec![];
            let page = d.get_dictionary(pid).map_err(|e| e.to_string())?;
            let mut up = page.get(b"Parent").and_then(Object::as_reference).ok();
            while let Some(par) = up {
                let Ok(pd) = d.get_dictionary(par) else { break };
                for k in [&b"MediaBox"[..], b"CropBox", b"Resources", b"Rotate"] {
                    if !page.has(k) && !add.iter().any(|(a, _)| *a == k) {
                        if let Ok(v) = pd.get(k) {
                            add.push((k, v.clone()));
                        }
                    }
                }
                up = pd.get(b"Parent").and_then(Object::as_reference).ok();
            }
            let page = d.get_object_mut(pid).and_then(Object::as_dict_mut).map_err(|e| e.to_string())?;
            for (k, v) in add {
                page.set(k, v);
            }
            kids.push(pid);
        }
        next = d.max_id + 1;
        out.objects.extend(d.objects);
    }
    if kids.is_empty() {
        return Err("Nenhuma página para juntar.".into());
    }
    let (pages, catalog) = ((next, 0), (next + 1, 0));
    for k in &kids {
        if let Ok(p) = out.get_object_mut(*k).and_then(Object::as_dict_mut) {
            p.set("Parent", pages);
        }
    }
    let mut pd = Dictionary::new();
    pd.set("Type", "Pages");
    pd.set("Count", kids.len() as i64);
    pd.set("Kids", kids.into_iter().map(Object::Reference).collect::<Vec<_>>());
    out.objects.insert(pages, Object::Dictionary(pd));
    let mut cd = Dictionary::new();
    cd.set("Type", "Catalog");
    cd.set("Pages", pages);
    out.objects.insert(catalog, Object::Dictionary(cd));
    out.trailer.set("Root", catalog);
    out.max_id = next + 1;
    // os catálogos e árvores antigos ficam sem referência: saem
    out.prune_objects();
    Ok(out)
}

fn load_pdf(p: &Path) -> Result<Document, String> {
    let d = Document::load(p).map_err(|e| format!("não é um PDF legível ({e})"))?;
    if d.is_encrypted() {
        return Err("PDF protegido por senha.".into());
    }
    Ok(d)
}

/// Uma página por imagem, no tamanho dela (igual à conversão para PDF).
fn image_pdf(p: &Path) -> Result<Document, String> {
    let rgb = load_image(p)?.to_rgb8();
    let mut jpg = vec![];
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpg, 92).encode_image(&rgb).map_err(|e| e.to_string())?;
    Document::load_mem(&pdf_with_jpeg(&jpg, rgb.width(), rgb.height())).map_err(|e| e.to_string())
}

/// Grava "<primeiro> (junto).pdf" na pasta do primeiro arquivo.
fn write_merged(app: &AppHandle, job: u32, paths: &[String], stop: &AtomicBool, load: fn(&Path) -> Result<Document, String>) -> Result<String, String> {
    let first = Path::new(paths.first().ok_or("Nada para juntar.")?);
    let mut docs = vec![];
    for (i, p) in paths.iter().enumerate() {
        if stop.load(Ordering::Relaxed) {
            return Err(CANCELLED.into());
        }
        tick(app, job, i, paths.len(), Path::new(p));
        docs.push(load(Path::new(p)).map_err(|e| format!("{}: {e}", Path::new(p).file_name().unwrap_or_default().to_string_lossy()))?);
    }
    let mut doc = merge(docs)?;
    doc.compress();
    let out = free_name(first.parent().ok_or("Arquivo sem pasta.")?, &format!("{} (junto)", stem_of(first)), "pdf");
    doc.save(&out).map_err(|e| {
        let _ = std::fs::remove_file(&out);
        format!("Falha ao gravar o PDF: {e}")
    })?;
    Ok(out.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn merge_pdfs(app: AppHandle, ops: State<'_, OpsState>, job: u32, paths: Vec<String>) -> Result<String, String> {
    self::job(&ops, job, move |stop| write_merged(&app, job, &paths, &stop, load_pdf)).await
}

#[tauri::command]
pub async fn images_to_pdf(app: AppHandle, ops: State<'_, OpsState>, job: u32, paths: Vec<String>) -> Result<String, String> {
    self::job(&ops, job, move |stop| write_merged(&app, job, &paths, &stop, image_pdf)).await
}

// ---------- papel de parede ----------

#[tauri::command]
pub async fn set_wallpaper(path: String) -> Result<(), String> {
    if !WALLPAPER.contains(&ext_of(Path::new(&path)).as_str()) {
        return Err("O Windows só usa JPG, PNG, BMP, GIF ou TIFF como papel de parede.".into());
    }
    tauri::async_runtime::spawn_blocking(move || unsafe {
        use windows::Win32::System::Com::{CLSCTX_ALL, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx};
        use windows::Win32::UI::Shell::{DesktopWallpaper, IDesktopWallpaper};
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let w: IDesktopWallpaper = CoCreateInstance(&DesktopWallpaper, None, CLSCTX_ALL).map_err(|e| e.message())?;
        // monitor nulo = todos os monitores
        w.SetWallpaper(windows::core::PCWSTR::null(), &windows::core::HSTRING::from(path.as_str())).map_err(|e| format!("O Windows recusou: {}", e.message()))
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---------- hash e comparar ----------

#[derive(Serialize)]
pub struct Hashes {
    pub(crate) sha256: String,
    md5: String,
}

const CHUNK: usize = 1 << 20;

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

pub(crate) fn hash_file(p: &Path, stop: &AtomicBool, progress: &dyn Fn(f64)) -> Result<Hashes, String> {
    use md5::Digest;
    let mut f = std::fs::File::open(p).map_err(|e| e.to_string())?;
    let len = f.metadata().map(|m| m.len()).unwrap_or(0).max(1) as f64;
    let (mut s, mut m) = (sha2::Sha256::new(), md5::Md5::new());
    let mut buf = vec![0; CHUNK];
    let mut read = 0u64;
    loop {
        if stop.load(Ordering::Relaxed) {
            return Err(CANCELLED.into());
        }
        let n = f.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        s.update(&buf[..n]);
        m.update(&buf[..n]);
        read += n as u64;
        progress(read as f64 / len);
    }
    Ok(Hashes { sha256: hex(&s.finalize()), md5: hex(&m.finalize()) })
}

/// SHA-256 e MD5; progresso em "hash-progress" ({job, fraction}); cancela com `cancel_transfer`.
#[tauri::command]
pub async fn file_hash(app: AppHandle, ops: State<'_, OpsState>, job: u32, path: String) -> Result<Hashes, String> {
    self::job(&ops, job, move |stop| {
        hash_file(Path::new(&path), &stop, &|fraction| drop(app.emit("hash-progress", serde_json::json!({ "job": job, "fraction": fraction }))))
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Compared {
    same: bool,
    /// os dois textos, quando ambos são texto pequeno (o diff é feito na tela)
    texts: Option<(String, String)>,
}

const TEXT_MAX: u64 = 2 << 20;

fn as_text(p: &Path) -> Option<String> {
    let b = std::fs::read(p).ok()?;
    (!b.contains(&0)).then(|| String::from_utf8_lossy(b.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(&b)).into_owned())
}

fn compare(a: &Path, b: &Path, stop: &AtomicBool) -> Result<Compared, String> {
    let (la, lb) = (std::fs::metadata(a).map_err(|e| e.to_string())?.len(), std::fs::metadata(b).map_err(|e| e.to_string())?.len());
    let mut same = la == lb;
    if same {
        let (mut fa, mut fb) = (std::fs::File::open(a).map_err(|e| e.to_string())?, std::fs::File::open(b).map_err(|e| e.to_string())?);
        let (mut ba, mut bb) = (vec![0; CHUNK], vec![0; CHUNK]);
        loop {
            if stop.load(Ordering::Relaxed) {
                return Err(CANCELLED.into());
            }
            let n = fa.read(&mut ba).map_err(|e| e.to_string())?;
            fb.read_exact(&mut bb[..n]).map_err(|e| e.to_string())?;
            if ba[..n] != bb[..n] {
                same = false;
                break;
            }
            if n == 0 {
                break;
            }
        }
    }
    let texts = if !same && la <= TEXT_MAX && lb <= TEXT_MAX { as_text(a).zip(as_text(b)) } else { None };
    Ok(Compared { same, texts })
}

/// Diz se os dois arquivos têm o mesmo conteúdo; cancela com `cancel_transfer`.
#[tauri::command]
pub async fn compare_files(ops: State<'_, OpsState>, job: u32, a: String, b: String) -> Result<Compared, String> {
    self::job(&ops, job, move |stop| compare(Path::new(&a), Path::new(&b), &stop)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("jupter-quick-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn gira_sem_tocar_no_original() {
        let d = tmp("gira");
        let src = d.join("a.png");
        image::RgbImage::from_fn(3, 2, |x, _| image::Rgb([x as u8 * 80, 0, 0])).save(&src).unwrap();
        let before = std::fs::read(&src).unwrap();
        let out = rotate(&src, false).unwrap();
        assert_eq!(out, d.join("a (girada).png"));
        let img = image::open(&out).unwrap().to_rgb8();
        assert_eq!((img.width(), img.height()), (2, 3));
        // girar à direita: a primeira coluna da original vira a primeira linha
        assert_eq!(img.get_pixel(1, 0)[0], 0);
        assert_eq!(std::fs::read(&src).unwrap(), before);
        assert_eq!(rotate(&src, true).unwrap(), d.join("a (girada) (2).png"));
        assert!(rotate(&d.join("x.gif"), true).is_err());
    }

    #[test]
    fn junta_pdfs_e_imagens() {
        let d = tmp("pdf");
        let img = d.join("i.png");
        image::RgbImage::new(40, 20).save(&img).unwrap();
        let one = merge(vec![image_pdf(&img).unwrap(), image_pdf(&img).unwrap()]).unwrap();
        assert_eq!(one.get_pages().len(), 2);
        let p = d.join("dois.pdf");
        let mut one = one;
        one.save(&p).unwrap();
        let three = merge(vec![load_pdf(&p).unwrap(), image_pdf(&img).unwrap()]).unwrap();
        assert_eq!(three.get_pages().len(), 3);
        // cada página tem o tamanho dela, mesmo vindo de árvores diferentes
        for (_, id) in three.get_pages() {
            assert!(three.get_dictionary(id).unwrap().has(b"MediaBox"));
        }
    }

    #[test]
    fn hash_e_comparacao() {
        let d = tmp("hash");
        let (a, b, c) = (d.join("a.txt"), d.join("b.txt"), d.join("c.txt"));
        std::fs::write(&a, "abc").unwrap();
        std::fs::write(&b, "abc").unwrap();
        std::fs::write(&c, "abd\n").unwrap();
        let no = AtomicBool::new(false);
        let h = hash_file(&a, &no, &|_| {}).unwrap();
        assert_eq!(h.sha256, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        assert_eq!(h.md5, "900150983cd24fb0d6963f7d28e17f72");
        assert!(compare(&a, &b, &no).unwrap().same);
        let r = compare(&a, &c, &no).unwrap();
        assert!(!r.same);
        assert_eq!(r.texts, Some(("abc".into(), "abd\n".into())));
        assert!(hash_file(&a, &AtomicBool::new(true), &|_| {}).is_err());
    }
}
