//! Looks for a newer version of the app on GitHub and installs it when the user says so. The same file is in
//! StepView and JobView.
//!
//! Only what is signed with our own key is installed: `plugins.updater` in tauri.conf.json has the public half. A
//! build without one, or one that runs from the sources, can't update itself.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};

const DAY: u64 = 24 * 60 * 60;

/// The version on offer.
#[derive(Default)]
pub struct Offer(Mutex<Option<Update>>);

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(default)]
struct Kept {
    /// Look without being asked.
    auto: bool,
    /// When it last looked, in seconds since 1970.
    looked: u64,
    /// It found something then, which the user hasn't installed.
    found: bool,
}

impl Default for Kept {
    fn default() -> Self {
        Self { auto: true, looked: 0, found: false }
    }
}

impl Kept {
    /// At most once a day, unless there is something to offer. A clock that was set back doesn't stop it for long.
    fn due(&self, now: u64) -> bool {
        self.auto && (self.found || now.abs_diff(self.looked) >= DAY)
    }
}

#[derive(Serialize)]
pub struct About {
    version: String,
    /// Whether this build can update itself.
    able: bool,
    auto: bool,
}

#[derive(Serialize)]
pub struct Found {
    version: String,
    notes: String,
}

fn able(app: &AppHandle) -> bool {
    let key = app.config().plugins.0.get("updater").and_then(|u| u["pubkey"].as_str()).unwrap_or_default();
    !tauri::is_dev() && !key.is_empty()
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |t| t.as_secs())
}

fn file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_config_dir().map_err(|e| e.to_string())?.join("updates.json"))
}

fn read(file: &Path) -> Kept {
    std::fs::read(file).ok().and_then(|t| serde_json::from_slice(&t).ok()).unwrap_or_default()
}

fn write(file: &Path, kept: &Kept) -> Result<(), String> {
    let write = || {
        std::fs::create_dir_all(file.parent().unwrap_or(file))?;
        std::fs::write(file, serde_json::to_vec(kept)?)
    };
    write().map_err(|e: std::io::Error| format!("Can't write {}: {e}", file.display()))
}

#[tauri::command]
pub fn about_updates(app: AppHandle) -> Result<About, String> {
    Ok(About { version: app.package_info().version.to_string(), able: able(&app), auto: read(&file(&app)?).auto })
}

#[tauri::command]
pub fn set_auto_update(app: AppHandle, auto: bool) -> Result<(), String> {
    let file = file(&app)?;
    write(&file, &Kept { auto, ..read(&file) })
}

/// Nothing if this is the newest version. If the user hasn't `asked`, it only looks when it is time to.
#[tauri::command]
pub async fn check_update(app: AppHandle, offer: State<'_, Offer>, asked: bool) -> Result<Option<Found>, String> {
    let file = file(&app)?;
    let kept = read(&file);
    if !able(&app) || !(asked || kept.due(now())) {
        return Ok(None);
    }
    let updater = app.updater_builder().timeout(Duration::from_secs(20)).build().map_err(|e| e.to_string())?;
    let update = updater.check().await.map_err(|e| format!("Can't look for updates: {e}"))?;
    let _ = write(&file, &Kept { looked: now(), found: update.is_some(), ..read(&file) });
    let found = update.as_ref().map(|u| Found { version: u.version.clone(), notes: u.body.clone().unwrap_or_default() });
    *offer.0.lock().map_err(|e| e.to_string())? = update;
    Ok(found)
}

/// Downloads and installs what was found, and starts the app again. Tells the page how far it is, in percent.
#[tauri::command]
pub async fn install_update(app: AppHandle, offer: State<'_, Offer>) -> Result<(), String> {
    let update = offer.0.lock().map_err(|e| e.to_string())?.clone().ok_or("There is no update to install.")?;
    let (mut had, mut said) = (0, None);
    let progress = |chunk: usize, size: Option<u64>| {
        had += chunk as u64;
        let percent = size.filter(|s| *s > 0).map(|s| had * 100 / s);
        if percent != said {
            said = percent;
            let _ = app.emit("update-progress", percent);
        }
    };
    // Refuses anything that isn't signed with our key.
    let package = update.download(progress, || ()).await.map_err(|e| format!("The update wasn't installed: {e}"))?;
    crate::before_update(&app, &update.version)?;
    // On Windows the installer takes over from here, and starts the app itself.
    let install = move || update.install(package).map_err(|e| format!("The update wasn't installed: {e}"));
    tauri::async_runtime::spawn_blocking(install).await.map_err(|e| e.to_string())??;
    app.restart()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_looks_once_a_day() {
        let day = 100 * DAY;
        assert!(Kept::default().due(day));
        let looked = Kept { looked: day, ..Kept::default() };
        assert!(!looked.due(day + DAY - 1));
        assert!(looked.due(day + DAY));
        assert!(looked.due(day - 2 * DAY));
        assert!(Kept { found: true, ..looked.clone() }.due(day + 1));
        assert!(!Kept { auto: false, found: true, ..looked }.due(day + 9 * DAY));
    }

    #[test]
    fn what_is_kept_is_read_back() {
        let dir = std::env::temp_dir().join(format!("{}-updates-{}", env!("CARGO_PKG_NAME"), std::process::id()));
        let file = dir.join("new/updates.json");
        assert_eq!(read(&file), Kept::default());
        let kept = Kept { auto: false, looked: 5, found: true };
        write(&file, &kept).unwrap();
        assert_eq!(read(&file), kept);
        std::fs::write(&file, r#"{"auto":false}"#).unwrap();
        assert!(!read(&file).auto);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
