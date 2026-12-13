//! Ações personalizadas do clique direito: roda o programa com os argumentos já separados, sem passar por shell.

use std::process::Command;
use std::time::{Duration, Instant};

/// Roda `program` com `args` na pasta `dir`. Espera um instante: se o programa terminar logo com erro, avisa;
/// se continuar aberto (um editor, por exemplo), segue sem esperar.
#[tauri::command]
pub async fn run_custom(program: String, args: Vec<String>, dir: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || run(&program, &args, &dir)).await.map_err(|e| e.to_string())?
}

fn run(program: &str, args: &[String], dir: &str) -> Result<(), String> {
    let mut cmd = Command::new(program);
    cmd.args(args);
    if std::path::Path::new(dir).is_dir() {
        cmd.current_dir(dir);
    }
    let mut child = cmd.spawn().map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => format!("Programa não encontrado: {program}"),
        _ => format!("Não deu para rodar {program}: {e}"),
    })?;
    let start = Instant::now();
    while start.elapsed() < Duration::from_millis(1500) {
        match child.try_wait() {
            Ok(Some(st)) if st.success() => return Ok(()),
            Ok(Some(st)) => return Err(format!("{program} terminou com erro (código {}).", st.code().unwrap_or(-1))),
            Ok(None) => std::thread::sleep(Duration::from_millis(100)),
            Err(e) => return Err(e.to_string()),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn erro_de_programa_e_codigo_de_saida() {
        assert!(run("programa-que-nao-existe-jupter", &[], ".").unwrap_err().contains("não encontrado"));
        assert!(run("cmd", &["/c".into(), "exit".into(), "3".into()], ".").unwrap_err().contains("código 3"));
        assert!(run("cmd", &["/c".into(), "exit".into(), "0".into()], ".").is_ok());
    }
}
