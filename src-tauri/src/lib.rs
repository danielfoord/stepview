mod boardview;
mod export;
mod jobview;
mod link;
pub mod print;
mod recent;
mod theme;
mod updates;
mod watch;

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use stepview_loader::{is_model, load_model, step};
use tauri::ipc::Response;
use tauri::{AppHandle, Emitter, Manager, State};

use link::Request;

/// StepView keeps nothing that a newer version could spoil.
fn before_update(_: &AppHandle, _: &str) -> Result<(), String> {
    Ok(())
}

/// Files the OS asked us to open; the frontend takes them when it is ready.
struct PendingOpen(Mutex<Vec<Request>>);

/// Loads a model file, returning the packed binary model. `reload` is for a
/// file that is open already.
#[tauri::command]
async fn open_model(app: AppHandle, path: String, quality: Option<String>, reload: Option<bool>) -> Result<Response, String> {
    let quality = step::Quality::parse(quality.as_deref());
    let started = std::time::Instant::now();
    let handle = app.clone();
    let file = PathBuf::from(&path);
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        let emit = |p: step::Progress| {
            let _ = app.emit("load-progress", p);
        };
        watch::start(&app, Path::new(&path));
        let model = load_model(Path::new(&path), quality, &emit)?;
        emit(step::Progress::Packing);
        Ok::<_, String>(step::pack(&model))
    })
    .await
    .map_err(|e| format!("Loader crashed: {e}"))
    .and_then(|r| r);
    match &bytes {
        Ok(_) if reload == Some(true) => {} // not opened by the user, so not more recent
        Ok(_) => recent::add(&handle, &file),
        Err(_) => recent::refresh(&handle), // it may be gone
    }
    let bytes = bytes?;
    eprintln!(
        "[stepview] loaded in {:.2}s ({:.1} MB payload)",
        started.elapsed().as_secs_f64(),
        bytes.len() as f64 / 1e6
    );
    Ok(Response::new(bytes))
}

/// Takes the files queued by the command line or "Open With…", oldest first.
#[tauri::command]
fn take_pending_files(pending: State<'_, PendingOpen>) -> Vec<Request> {
    std::mem::take(&mut *pending.0.lock().unwrap())
}

/// Has the frontend open these files, now or once it is ready.
#[cfg(any(target_os = "macos", target_os = "ios"))]
fn open_files(app: &AppHandle, files: Vec<Request>) {
    app.state::<PendingOpen>().0.lock().unwrap().extend(files);
    let _ = app.emit("open-file", ());
}

fn cli_files() -> Vec<Request> {
    // An AppImage starts the app in a folder of its own, and says where the user was.
    let folder = std::env::var_os("APPIMAGE").and_then(|_| std::env::var_os("OWD")).map(PathBuf::from);
    model_files(std::env::args_os().skip(1).map(PathBuf::from), folder.as_deref())
}

/// The models among the paths. Relative ones are looked up in the folder, or else in the current one.
fn model_files(paths: impl Iterator<Item = PathBuf>, folder: Option<&Path>) -> Vec<Request> {
    paths
        .map(|p| folder.map_or(p.clone(), |f| f.join(&p)))
        .filter(|p| is_model(p) && p.is_file())
        // Recent files outlive the folder the app was started in.
        .map(|p| std::path::absolute(&p).unwrap_or(p))
        .map(|p| Request::file(&p))
        .collect()
}

/// The standard macOS menu, except that ⌘W closes the current tab (handled by the
/// frontend) instead of the window, which moves to ⇧⌘W.
#[cfg(target_os = "macos")]
fn app_menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem as P, Submenu, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID};

    let name = app.package_info().name.clone();
    let about = tauri::menu::AboutMetadata {
        name: Some(name.clone()),
        version: Some(app.package_info().version.to_string()),
        ..Default::default()
    };
    Menu::with_items(
        app,
        &[
            &Submenu::with_items(
                app,
                name,
                true,
                &[
                    &P::about(app, None, Some(about))?,
                    &MenuItem::with_id(app, "updates", "Check for Updates…", true, None::<&str>)?,
                    &P::separator(app)?,
                    &P::services(app, None)?,
                    &P::separator(app)?,
                    &P::hide(app, None)?,
                    &P::hide_others(app, None)?,
                    &P::separator(app)?,
                    &P::quit(app, None)?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "File",
                true,
                &[
                    &MenuItem::with_id(app, "open", "Open…", true, Some("CmdOrCtrl+O"))?,
                    &recent::menu::create(app)?,
                    &MenuItem::with_id(app, "reload", "Reload", true, Some("CmdOrCtrl+R"))?,
                    &P::separator(app)?,
                    &MenuItem::with_id(app, "export-image", "Export Image…", true, Some("Shift+CmdOrCtrl+S"))?,
                    &MenuItem::with_id(app, "export-mesh", "Export Mesh…", true, Some("Shift+CmdOrCtrl+E"))?,
                    &P::separator(app)?,
                    &MenuItem::with_id(app, "print", "Print or Save as PDF…", true, Some("CmdOrCtrl+P"))?,
                    &P::separator(app)?,
                    &MenuItem::with_id(app, "close-tab", "Close Tab", true, Some("CmdOrCtrl+W"))?,
                    &MenuItem::with_id(app, "close-window", "Close Window", true, Some("Shift+CmdOrCtrl+W"))?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "Edit",
                true,
                &[
                    &P::undo(app, None)?,
                    &P::redo(app, None)?,
                    &P::separator(app)?,
                    &P::cut(app, None)?,
                    &P::copy(app, None)?,
                    &P::paste(app, None)?,
                    &P::select_all(app, None)?,
                    &P::separator(app)?,
                    &MenuItem::with_id(app, "find", "Find in Model Tree…", true, Some("CmdOrCtrl+F"))?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "View",
                true,
                &[&theme::menu::create(app)?, &P::separator(app)?, &P::fullscreen(app, None)?],
            )?,
            &Submenu::with_id_and_items(
                app,
                WINDOW_SUBMENU_ID,
                "Window",
                true,
                &[&P::minimize(app, None)?, &P::maximize(app, None)?],
            )?,
            &Submenu::with_id_and_items(app, HELP_SUBMENU_ID, "Help", true, &[])?,
        ],
    )
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(PendingOpen(Mutex::new(cli_files())))
        .manage(recent::Recent::default())
        .manage(watch::Watch::default())
        .manage(jobview::Projects::default())
        .manage(updates::Offer::default())
        .setup(|app| {
            theme::init(app.handle());
            app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
            recent::init(app.handle());
            watch::run(app.handle().clone());
            jobview::run(app.handle().clone());
            Ok(())
        })
        // Files may have come or gone while another app was in front.
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Focused(true) = event {
                recent::refresh(window.app_handle());
            }
        })
        .invoke_handler(tauri::generate_handler![
            open_model,
            boardview::board_of,
            boardview::show_board,
            jobview::jobview_part,
            jobview::show_in_jobview,
            take_pending_files,
            export::export_image,
            export::export_mesh,
            export::export_pdf,
            print::print_pdf,
            recent::recent_files,
            recent::clear_recent_files,
            watch::unwatch,
            theme::set_theme,
            updates::about_updates,
            updates::set_auto_update,
            updates::check_update,
            updates::install_update
        ]);

    #[cfg(target_os = "macos")]
    let builder = builder.menu(app_menu).on_menu_event(|app, event| match event.id().0.as_str() {
        "open" | "export-image" | "export-mesh" | "print" | "close-tab" | "find" | "reload" | "updates" | "theme-system" | "theme-light" | "theme-dark" => {
            let _ = app.emit("menu", event.id().0.as_str());
        }
        "close-window" => {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.close();
            }
        }
        recent::menu::CLEAR => recent::clear(app),
        id => {
            if let Some(path) = id.strip_prefix(recent::menu::ITEM) {
                open_files(app, vec![Request::file(Path::new(path))]);
            }
        }
    });

    let app = builder
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|_handle, _event| {
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        if let tauri::RunEvent::Opened { urls } = &_event {
            let files: Vec<Request> = urls.iter().filter_map(Request::from_url).filter(|r| is_model(Path::new(&r.path))).collect();
            if !files.is_empty() {
                open_files(_handle, files);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_are_looked_up_where_the_user_was() {
        let folder = std::env::temp_dir().join(format!("stepview-cli-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let file = folder.join("part.step");
        std::fs::write(&file, "").unwrap();
        let full = file.to_string_lossy().into_owned();
        let find = |paths: &[&str], folder| -> Vec<String> {
            model_files(paths.iter().map(PathBuf::from), folder).into_iter().map(|r| r.path).collect()
        };
        assert_eq!(find(&["part.step", "missing.step", "--flag"], Some(&folder)), [full.clone()]);
        assert_eq!(find(&[&full], Some(Path::new("/"))), [full.clone()]);
        assert_eq!(find(&[&full], None), [full]);
        assert!(find(&["part.step"], None).is_empty());
        std::fs::remove_dir_all(folder).unwrap();
    }
}
