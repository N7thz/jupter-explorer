mod compare;
mod content;
mod convert;
mod custom;
mod dialogs;
mod doctext;
mod dragout;
mod drives;
mod fileops;
mod fs;
mod git;
mod mtp;
mod nav;
mod preview;
mod props;
mod quick;
mod recycle;
mod search;
mod shellmenu;
mod shellopt;
mod sftp;
mod space;
mod tagid;
mod vfs;
mod watch;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // um Jupter só: abrir outra pasta (Win+E, outro programa) vira uma aba na janela que já existe
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            use tauri::{Emitter, Manager};
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
            let _ = app.emit("open-folder", shellopt::folder_arg(&args));
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(watch::WatchState::default())
        .manage(search::SearchState::default())
        .manage(convert::ConvertState::default())
        .manage(fileops::OpsState::default())
        // janela fechada (aba arrastada para fora): para de observar a pasta dela
        .on_window_event(|w, e| {
            if let tauri::WindowEvent::Destroyed = e {
                use tauri::Manager;
                w.state::<watch::WatchState>().forget(w.label());
            }
        })
        .setup(|app| {
            search::start(app.handle());
            content::start(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            fs::list_dir,
            git::git_status,
            nav::expand_path,
            nav::open_terminal,
            drives::list_drives,
            drives::known_folders,
            drives::open_path,
            drives::show_properties,
            dragout::drag_out,
            fileops::rename_item,
            fileops::trash_items,
            fileops::restore_items,
            fileops::transfer,
            fileops::cancel_transfer,
            fileops::create_folder,
            fileops::extract,
            fileops::compress,
            fileops::dir_size,
            shellopt::default_explorer_state,
            shellopt::set_default_explorer,
            shellopt::startup_folder,
            watch::watch_dir,
            watch::unwatch_dir,
            convert::convert_targets,
            convert::convert,
            convert::cancel_convert,
            convert::undo_convert,
            search::search,
            search::content_matches,
            search::index_status,
            search::install_service,
            search::reveal_in_explorer,
            preview::file_info,
            preview::read_head,
            preview::list_archive,
            preview::read_sheet,
            preview::thumbnail,
            preview::office_pdf,
            preview::open_with,
            shellmenu::shell_menu,
            shellmenu::open_handlers,
            shellmenu::open_with_handler,
            preview::allow_asset,
            dialogs::pick_image,
            dialogs::save_theme,
            quick::rotate_images,
            quick::merge_pdfs,
            quick::images_to_pdf,
            quick::set_wallpaper,
            quick::file_hash,
            quick::compare_files,
            compare::compare_dirs,
            compare::watch_inbox,
            content::content_folders,
            content::set_content_folder,
            dialogs::pick_folder,
            doctext::image_text,
            space::space_scan,
            space::find_duplicates,
            space::find_empty,
            props::item_props,
            custom::run_custom,
            tagid::file_ids,
            tagid::find_moved,
            recycle::recycle_list,
            recycle::recycle_find,
            recycle::recycle_restore,
            recycle::recycle_purge,
            vfs::vfs_devices,
            vfs::vfs_download,
            vfs::vfs_transfer,
            vfs::vfs_mkdir,
            vfs::vfs_rename,
            vfs::vfs_delete,
            sftp::sftp_connect,
            sftp::sftp_register,
            sftp::sftp_forget
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
