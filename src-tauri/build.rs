fn main() {
    skip_locked_indexer();
    tauri_build::build()
}

/// O serviço instalado no dev roda de target\debug e trava o jupter-indexer.exe; o Tauri tenta trocá-lo e a compilação para.
/// Só em debug, e só com o exe travado, ele fica fora da cópia: vale o que já está lá.
fn skip_locked_indexer() {
    if std::env::var("PROFILE").as_deref() != Ok("debug") || std::env::var_os("TAURI_CONFIG").is_some() {
        return;
    }
    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
    let Some(dir) = out.ancestors().find(|p| p.ends_with("debug")) else { return };
    let exe = dir.join("jupter-indexer.exe");
    if exe.exists() && std::fs::OpenOptions::new().write(true).open(&exe).is_err() {
        println!("cargo:warning=jupter-indexer.exe em uso pelo serviço: seguindo com o já compilado");
        // SAFETY: o build script tem uma thread só
        unsafe { std::env::set_var("TAURI_CONFIG", r#"{"bundle":{"externalBin":["binaries/ffmpeg"]}}"#) };
    }
}
