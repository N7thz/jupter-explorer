use serde::Serialize;
use std::{fs, io::ErrorKind, os::windows::fs::MetadataExt, path::Path, time::UNIX_EPOCH};

const HIDDEN: u32 = 0x2;
const SYSTEM: u32 = 0x4;
const DIRECTORY: u32 = 0x10;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub(crate) name: String,
    pub(crate) path: String,
    pub(crate) is_dir: bool,
    pub(crate) size: u64,
    pub(crate) modified: Option<u64>,
    pub(crate) ext: String,
    pub(crate) hidden: bool,
}

#[tauri::command]
pub async fn list_dir(path: String) -> Result<Vec<Entry>, String> {
    tauri::async_runtime::spawn_blocking(move || if crate::vfs::parse(&path).is_some() { crate::vfs::list(&path) } else { read_entries(&path) })
        .await
        .map_err(|e| format!("Falha ao listar a pasta: {e}"))?
}

fn read_entries(path: &str) -> Result<Vec<Entry>, String> {
    let dir = fs::read_dir(path).map_err(|e| match e.kind() {
        ErrorKind::NotFound => format!("A pasta não existe: {path}"),
        ErrorKind::PermissionDenied => format!("Sem permissão para abrir: {path}"),
        ErrorKind::NotADirectory => format!("Não é uma pasta: {path}"),
        _ => format!("Não foi possível abrir {path}: {e}"),
    })?;
    Ok(dir
        .flatten()
        .filter_map(|entry| {
            let meta = entry.metadata().ok()?;
            let attrs = meta.file_attributes();
            // pelo atributo: meta.is_dir() é false em junções e links para pasta
            let is_dir = attrs & DIRECTORY != 0;
            // shortcut: nome com UTF-16 inválido vira U+FFFD e não reabre; mandar OsString se aparecer
            let name = entry.file_name().to_string_lossy().into_owned();
            let ext = match Path::new(&name).extension() {
                Some(e) if !is_dir => e.to_string_lossy().to_lowercase(),
                _ => String::new(),
            };
            Some(Entry {
                path: entry.path().to_string_lossy().into_owned(),
                is_dir,
                size: if is_dir { 0 } else { meta.len() },
                modified: meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64),
                ext,
                hidden: attrs & (HIDDEN | SYSTEM) != 0,
                name,
            })
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lista_arquivos_subpasta_e_erros() {
        let tmp = std::env::temp_dir().join(format!("jupter-list-dir-{}", std::process::id()));
        fs::create_dir_all(tmp.join("sub.d")).unwrap();
        fs::write(tmp.join("Foto.JPG"), b"12345").unwrap();
        fs::write(tmp.join(".gitignore"), b"").unwrap();

        let list = read_entries(tmp.to_str().unwrap()).unwrap();
        assert_eq!(list.len(), 3);
        let get = |n: &str| list.iter().find(|e| e.name == n).unwrap();

        let foto = get("Foto.JPG");
        assert_eq!((foto.is_dir, foto.size, foto.ext.as_str()), (false, 5, "jpg"));
        assert!(foto.modified.unwrap() > 0 && !foto.hidden);
        assert_eq!(Path::new(&foto.path), tmp.join("Foto.JPG"));
        let sub = get("sub.d");
        assert_eq!((sub.is_dir, sub.size, sub.ext.as_str()), (true, 0, ""));
        assert_eq!(get(".gitignore").ext, "");

        let err = |p: &Path| read_entries(p.to_str().unwrap()).err().unwrap();
        assert!(err(&tmp.join("nao-existe")).starts_with("A pasta não existe"));
        assert!(err(&tmp.join("Foto.JPG")).starts_with("Não é uma pasta"));

        fs::remove_dir_all(&tmp).unwrap();
    }

    #[test]
    fn raiz_do_disco() {
        let root = std::env::var("SystemDrive").unwrap() + "\\";
        assert!(!read_entries(&root).unwrap().is_empty());
    }

    // cargo test mede_system32 -- --ignored --nocapture
    #[test]
    #[ignore]
    fn mede_system32() {
        for _ in 0..3 {
            let start = std::time::Instant::now();
            let n = read_entries(r"C:\Windows\System32").unwrap().len();
            println!("System32: {n} entradas em {:?}", start.elapsed());
        }
    }
}
