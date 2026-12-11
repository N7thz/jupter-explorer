mod convert;
mod dragout;
mod drives;
mod fs;
mod preview;
mod search;
mod watch;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(watch::WatchState::default())
        .manage(search::SearchState::default())
        .manage(convert::ConvertState::default())
        .setup(|app| {
            search::start(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            fs::list_dir,
            drives::list_drives,
            drives::known_folders,
            drives::open_path,
            drives::show_properties,
            dragout::drag_out,
            watch::watch_dir,
            watch::unwatch_dir,
            convert::convert_targets,
            convert::convert,
            convert::cancel_convert,
            convert::undo_convert,
            search::search,
            search::index_status,
            search::install_service,
            search::reveal_in_explorer,
            preview::file_info,
            preview::read_head,
            preview::list_archive,
            preview::read_sheet,
            preview::thumbnail,
            preview::open_with,
            preview::allow_asset
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
