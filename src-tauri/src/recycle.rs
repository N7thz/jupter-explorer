//! A Lixeira do Windows dentro do app: listar, restaurar e apagar de vez.
//! Os itens são identificados pelo id do Shell (o mesmo nome repetido pode estar lá várias vezes).

use serde::Serialize;
use std::ffi::OsString;
use std::path::Path;
use trash::os_limited as bin;
use trash::{TrashItem, TrashItemSize};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecycleItem {
    id: String,
    name: String,
    /// caminho de onde saiu
    original: String,
    /// ms desde epoch
    deleted: i64,
    /// bytes; null para pasta
    size: Option<u64>,
    is_dir: bool,
}

/// Thread própria: o crate trash inicia COM como STA e entra em pânico numa thread do pool que outro módulo (convert, quick) já iniciou como MTA.
pub(crate) async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || std::thread::spawn(f).join().map_err(|_| "A Lixeira do Windows falhou.".to_string())?)
        .await
        .map_err(|e| e.to_string())?
}

fn pick(ids: &[String]) -> Result<Vec<TrashItem>, String> {
    let all = bin::list().map_err(|e| format!("Não deu para ler a Lixeira: {e}"))?;
    let want: Vec<OsString> = ids.iter().map(OsString::from).collect();
    let found: Vec<TrashItem> = all.into_iter().filter(|it| want.contains(&it.id)).collect();
    if found.len() < ids.len() {
        return Err("Algum item não está mais na Lixeira.".into());
    }
    Ok(found)
}

#[tauri::command]
pub async fn recycle_list() -> Result<Vec<RecycleItem>, String> {
    blocking(|| {
        let all = bin::list().map_err(|e| format!("Não deu para ler a Lixeira: {e}"))?;
        Ok(all
            .into_iter()
            .map(|it| {
                let size = bin::metadata(&it).ok().map(|m| m.size);
                RecycleItem {
                    id: it.id.to_string_lossy().into_owned(),
                    name: it.name.to_string_lossy().into_owned(),
                    original: it.original_path().to_string_lossy().into_owned(),
                    deleted: it.time_deleted * 1000,
                    size: match size {
                        Some(TrashItemSize::Bytes(b)) => Some(b),
                        _ => None,
                    },
                    is_dir: matches!(size, Some(TrashItemSize::Entries(_))),
                }
            })
            .collect())
    })
    .await
}

/// Ids dos itens que saíram desses caminhos por último (para desfazer "substituir" sem confundir com outro de mesmo nome).
#[tauri::command]
pub async fn recycle_find(paths: Vec<String>) -> Result<Vec<String>, String> {
    blocking(move || {
        let all = bin::list().map_err(|e| e.to_string())?;
        Ok(paths
            .iter()
            .filter_map(|p| {
                all.iter()
                    .filter(|it| it.original_path().to_string_lossy().eq_ignore_ascii_case(p))
                    .max_by_key(|it| it.time_deleted)
                    .map(|it| it.id.to_string_lossy().into_owned())
            })
            .collect())
    })
    .await
}

/// Devolve à pasta de origem. Recusa se já houver outro item no lugar.
#[tauri::command]
pub async fn recycle_restore(ids: Vec<String>) -> Result<(), String> {
    blocking(move || {
        let items = pick(&ids)?;
        if let Some(it) = items.iter().find(|it| Path::new(&it.original_path()).exists()) {
            return Err(format!("Já existe outro item em {}; renomeie ou mova antes de restaurar.", it.original_path().display()));
        }
        bin::restore_all(items).map_err(|e| format!("Não deu para restaurar: {e}"))
    })
    .await
}

/// Apaga de vez (não tem volta).
#[tauri::command]
pub async fn recycle_purge(ids: Vec<String>) -> Result<(), String> {
    blocking(move || bin::purge_all(pick(&ids)?).map_err(|e| format!("Não deu para apagar: {e}"))).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn acha_restaura_pelo_id() {
        let dir = std::env::temp_dir().join(format!("jupter-recycle-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("lixo.txt");
        std::fs::write(&f, "a").unwrap();
        trash::delete(&f).unwrap();
        let p = f.to_string_lossy().into_owned();
        let ids = tauri::async_runtime::block_on(recycle_find(vec![p.clone()])).unwrap();
        assert_eq!(ids.len(), 1);
        let list = tauri::async_runtime::block_on(recycle_list()).unwrap();
        let it = list.iter().find(|i| i.id == ids[0]).unwrap();
        assert_eq!(it.name, "lixo.txt");
        assert_eq!(it.size, Some(1));
        tauri::async_runtime::block_on(recycle_restore(ids)).unwrap();
        assert!(f.exists());
        // de novo para a Lixeira e de lá apagado de vez
        trash::delete(&f).unwrap();
        let ids = tauri::async_runtime::block_on(recycle_find(vec![p])).unwrap();
        tauri::async_runtime::block_on(recycle_purge(ids.clone())).unwrap();
        assert!(tauri::async_runtime::block_on(recycle_restore(ids)).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
