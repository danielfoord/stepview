pub mod step;

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::ipc::Response;
use tauri::{AppHandle, Emitter, Manager, State};

/// A file the OS asked us to open; the frontend takes it when it is ready.
struct PendingOpen(Mutex<Option<String>>);

fn is_step(p: &Path) -> bool {
    matches!(
        p.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()).as_deref(),
        Some("step" | "stp")
    )
}

/// Parses and tessellates a STEP file, returning the packed binary model.
#[tauri::command]
async fn open_step(app: AppHandle, path: String, quality: Option<String>) -> Result<Response, String> {
    let quality = step::Quality::parse(quality.as_deref());
    let started = std::time::Instant::now();
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        let emit = |p: step::Progress| {
            let _ = app.emit("load-progress", p);
        };
        let model = step::load(Path::new(&path), quality, &emit)?;
        emit(step::Progress::Packing);
        Ok::<_, String>(step::pack(&model))
    })
    .await
    .map_err(|e| format!("Loader crashed: {e}"))??;
    eprintln!(
        "[stepview] loaded in {:.2}s ({:.1} MB payload)",
        started.elapsed().as_secs_f64(),
        bytes.len() as f64 / 1e6
    );
    Ok(Response::new(bytes))
}

/// Takes the file queued by the command line or "Open With…", if any.
#[tauri::command]
fn take_pending_file(pending: State<'_, PendingOpen>) -> Option<String> {
    pending.0.lock().unwrap().take()
}

fn cli_file() -> Option<String> {
    std::env::args_os()
        .skip(1)
        .map(PathBuf::from)
        .find(|p| is_step(p) && p.is_file())
        .map(|p| p.to_string_lossy().into_owned())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(PendingOpen(Mutex::new(cli_file())))
        .invoke_handler(tauri::generate_handler![open_step, take_pending_file])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|_handle, _event| {
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        if let tauri::RunEvent::Opened { urls } = &_event {
            let path = urls
                .iter()
                .filter_map(|u| u.to_file_path().ok())
                .find(|p| is_step(p))
                .map(|p| p.to_string_lossy().into_owned());
            if let Some(path) = path {
                *_handle.state::<PendingOpen>().0.lock().unwrap() = Some(path);
                let _ = _handle.emit("open-file", ());
            }
        }
    });
}
