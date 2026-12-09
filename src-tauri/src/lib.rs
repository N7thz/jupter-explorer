mod drives;
mod fs;
mod watch;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(watch::WatchState::default())
        .invoke_handler(tauri::generate_handler![
            fs::list_dir,
            drives::list_drives,
            drives::known_folders,
            drives::open_path,
            watch::watch_dir,
            watch::unwatch_dir
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
