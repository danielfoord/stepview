//! Recently opened files: kept on disk, shown in File ▸ Open Recent and on the
//! empty screen, and passed on to macOS for the Dock menu.

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};

const MAX: usize = 10;

/// Newest first.
#[derive(Default)]
pub struct Recent {
    files: Mutex<Vec<PathBuf>>,
    /// Held while showing the list, so that an older list never replaces a newer one.
    showing: Mutex<()>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Entry {
    path: String,
    name: String,
    folder: String,
    /// Missing files stay listed: their drive may only be unplugged.
    exists: bool,
}

/// Loads the list saved by an earlier run.
pub fn init(app: &AppHandle) {
    if let Some(file) = store(app) {
        *app.state::<Recent>().files.lock().unwrap() = read(&file);
    }
    refresh(app);
}

/// Puts a file that was opened at the top.
pub fn add(app: &AppHandle, path: &Path) {
    change(app, |files| push(files, path));
    #[cfg(target_os = "macos")]
    {
        let path = path.to_path_buf();
        let _ = app.run_on_main_thread(move || system::add(&path));
    }
}

pub fn clear(app: &AppHandle) {
    change(app, Vec::clear);
    #[cfg(target_os = "macos")]
    let _ = app.run_on_main_thread(system::clear);
}

fn change(app: &AppHandle, edit: impl FnOnce(&mut Vec<PathBuf>)) {
    {
        let state = app.state::<Recent>();
        let mut files = state.files.lock().unwrap();
        edit(&mut files);
        if let Some(file) = store(app) {
            if let Err(e) = write(&file, &files) {
                eprintln!("[stepview] could not save recent files: {e}");
            }
        }
    }
    refresh(app);
}

/// Shows the list again, after looking which files exist. Doesn't wait for it:
/// that can take a while for files on a network drive.
pub fn refresh(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Recent>();
        let _showing = state.showing.lock().unwrap();
        let entries = entries(&app);
        #[cfg(target_os = "macos")]
        if let Err(e) = menu::show(&app, &entries) {
            eprintln!("[stepview] could not update Open Recent: {e}");
        }
        let _ = app.emit("recent-files", entries);
    });
}

#[tauri::command]
pub async fn recent_files(app: AppHandle) -> Result<Vec<Entry>, String> {
    tauri::async_runtime::spawn_blocking(move || entries(&app)).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn clear_recent_files(app: AppHandle, _recent: State<'_, Recent>) -> Result<(), String> {
    clear(&app);
    Ok(())
}

fn entries(app: &AppHandle) -> Vec<Entry> {
    let files = app.state::<Recent>().files.lock().unwrap().clone();
    let home = app.path().home_dir().ok();
    files.iter().map(|p| entry(p, home.as_deref())).collect()
}

fn entry(path: &Path, home: Option<&Path>) -> Entry {
    let folder = path.parent().unwrap_or(Path::new(""));
    let folder = match home.and_then(|h| folder.strip_prefix(h).ok()) {
        Some(rest) if rest.as_os_str().is_empty() => "~".into(),
        Some(rest) => Path::new("~").join(rest).to_string_lossy().into_owned(),
        None => folder.to_string_lossy().into_owned(),
    };
    Entry {
        path: path.to_string_lossy().into_owned(),
        name: path.file_name().unwrap_or(path.as_os_str()).to_string_lossy().into_owned(),
        folder,
        exists: path.is_file(),
    }
}

fn push(files: &mut Vec<PathBuf>, path: &Path) {
    files.retain(|f| f != path);
    files.insert(0, path.to_path_buf());
    files.truncate(MAX);
}

fn store(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_config_dir().ok()?.join("recent-files.json"))
}

/// An unreadable list is an empty one.
fn read(file: &Path) -> Vec<PathBuf> {
    let text = std::fs::read(file).unwrap_or_default();
    let mut files: Vec<PathBuf> = serde_json::from_slice(&text).unwrap_or_default();
    files.truncate(MAX);
    files
}

/// Replaces the list in one step, so a crash can't leave half of it.
fn write(file: &Path, files: &[PathBuf]) -> std::io::Result<()> {
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let new = file.with_extension("json.new");
    std::fs::write(&new, serde_json::to_vec_pretty(files)?)?;
    std::fs::rename(&new, file)
}

#[cfg(target_os = "macos")]
pub mod menu {
    use super::Entry;
    use tauri::menu::{MenuItem, PredefinedMenuItem, Submenu};
    use tauri::{AppHandle, Manager, Wry};

    /// Ids of the items: this, then the path.
    pub const ITEM: &str = "recent:";
    pub const CLEAR: &str = "clear-recent";

    struct OpenRecent(Submenu<Wry>);

    pub fn create(app: &AppHandle) -> tauri::Result<Submenu<Wry>> {
        let menu = Submenu::with_items(app, "Open Recent", true, &[&clear_item(app, false)?])?;
        app.manage(OpenRecent(menu.clone()));
        Ok(menu)
    }

    fn clear_item(app: &AppHandle, enabled: bool) -> tauri::Result<MenuItem<Wry>> {
        MenuItem::with_id(app, CLEAR, "Clear Menu", enabled, None::<&str>)
    }

    pub(super) fn show(app: &AppHandle, entries: &[Entry]) -> tauri::Result<()> {
        let Some(menu) = app.try_state::<OpenRecent>() else { return Ok(()) };
        let menu = &menu.0;
        while menu.remove_at(0)?.is_some() {}
        for (e, label) in entries.iter().zip(labels(entries)) {
            menu.append(&MenuItem::with_id(app, format!("{ITEM}{}", e.path), label, e.exists, None::<&str>)?)?;
        }
        if !entries.is_empty() {
            menu.append(&PredefinedMenuItem::separator(app)?)?;
        }
        menu.append(&clear_item(app, !entries.is_empty())?)
    }

    /// File names, with the folder where two are the same.
    pub(super) fn labels(entries: &[Entry]) -> Vec<String> {
        let label = |e: &Entry| {
            let same = entries.iter().filter(|o| o.name == e.name).count() > 1;
            let text = if same { format!("{} — {}", e.name, e.folder) } else { e.name.clone() };
            text.replace('&', "&&") // a single one would mark a shortcut letter
        };
        entries.iter().map(label).collect()
    }
}

/// The system's own list of recent documents, shown in the Dock menu.
#[cfg(target_os = "macos")]
mod system {
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSDocumentController;
    use objc2_foundation::{NSString, NSURL};
    use std::path::Path;

    pub fn add(path: &Path) {
        let (Some(main), Some(path)) = (MainThreadMarker::new(), path.to_str()) else { return };
        let url = NSURL::fileURLWithPath(&NSString::from_str(path));
        NSDocumentController::sharedDocumentController(main).noteNewRecentDocumentURL(&url);
    }

    pub fn clear() {
        let Some(main) = MainThreadMarker::new() else { return };
        unsafe { NSDocumentController::sharedDocumentController(main).clearRecentDocuments(None) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paths(names: &[&str]) -> Vec<PathBuf> {
        names.iter().map(PathBuf::from).collect()
    }

    #[test]
    fn newest_first_without_repeats_and_at_most_ten() {
        let mut files = Vec::new();
        for i in 0..12 {
            push(&mut files, Path::new(&format!("/{i}.stl")));
        }
        push(&mut files, Path::new("/5.stl"));
        assert_eq!(files.len(), MAX);
        assert_eq!(files[..3], paths(&["/5.stl", "/11.stl", "/10.stl"]));
        assert_eq!(files.iter().filter(|f| **f == PathBuf::from("/5.stl")).count(), 1);
    }

    #[test]
    fn saved_list_is_read_back_and_a_damaged_one_is_empty() {
        let dir = std::env::temp_dir().join(format!("stepview-recent-{}", std::process::id()));
        let file = dir.join("not/there/yet/recent-files.json");
        assert!(read(&file).is_empty());
        let files = paths(&["/a b/Größe & \"x\".step", "/c.stl"]);
        write(&file, &files).unwrap();
        assert_eq!(read(&file), files);
        write(&file, &files[1..]).unwrap();
        assert_eq!(read(&file), files[1..]);
        std::fs::write(&file, "[\"/a.st").unwrap();
        assert!(read(&file).is_empty());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn entry_shortens_the_home_folder_and_reports_missing_files() {
        let home = Path::new("/Users/me");
        let e = entry(Path::new("/Users/me/cad/a.step"), Some(home));
        assert_eq!((e.name.as_str(), e.folder.as_str(), e.exists), ("a.step", format!("~{}cad", std::path::MAIN_SEPARATOR).as_str(), false));
        assert_eq!(entry(Path::new("/Users/me/a.step"), Some(home)).folder, "~");
        assert_eq!(entry(Path::new("/Users/mean/a.step"), Some(home)).folder, "/Users/mean");
        let here = Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml");
        assert!(entry(&here, None).exists);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn menu_labels_tell_files_with_the_same_name_apart() {
        let list: Vec<Entry> = ["/x/a.stl", "/y/a.stl", "/x/nuts & bolts.stl"].iter().map(|p| entry(Path::new(p), None)).collect();
        assert_eq!(menu::labels(&list), ["a.stl — /x", "a.stl — /y", "nuts && bolts.stl"]);
    }
}
