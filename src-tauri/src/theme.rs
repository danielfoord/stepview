//! The theme of what the page can't draw: the title bar, menus and dialogs.
//!
//! The page has the setting and passes it on. It is also kept here, to have the
//! window start in the right theme before the page has loaded.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::{window::Color, AppHandle, Manager, Theme, WebviewWindow, WindowEvent};

#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Choice {
    #[default]
    System,
    Light,
    Dark,
}

impl Choice {
    fn theme(self) -> Option<Theme> {
        match self {
            Choice::System => None,
            Choice::Light => Some(Theme::Light),
            Choice::Dark => Some(Theme::Dark),
        }
    }
}

/// Applies the theme of the last run.
pub fn init(app: &AppHandle) {
    let choice = store(app).map(|f| read(&f)).unwrap_or_default();
    apply(app, choice);
    if let Some(w) = app.get_webview_window("main") {
        // The system's theme can change while the app runs, by itself in the evening for one. A change that the app
        // makes itself isn't told here.
        let window = w.clone();
        w.on_window_event(move |event| {
            if let WindowEvent::ThemeChanged(theme) = event {
                paint(&window, Some(*theme));
            }
        });
    }
}

/// The window's own colour, `--bg` in styles.css. It shows until the page has loaded, and on macOS through the title
/// bar for as long as the window is open.
fn paint(window: &WebviewWindow, theme: Option<Theme>) {
    let color = match theme {
        Some(Theme::Light) => Color(0xec, 0xef, 0xf4, 0xff),
        _ => Color(0x14, 0x17, 0x1e, 0xff),
    };
    let _ = window.set_background_color(Some(color));
}

#[tauri::command]
pub fn set_theme(app: AppHandle, theme: Choice) {
    apply(&app, theme);
    if let Some(Err(e)) = store(&app).map(|f| write(&f, theme)) {
        eprintln!("[stepview] could not save the theme: {e}");
    }
}

fn apply(app: &AppHandle, choice: Choice) {
    app.set_theme(choice.theme());
    if let Some(w) = app.get_webview_window("main") {
        paint(&w, choice.theme().or(w.theme().ok()));
    }
    #[cfg(target_os = "macos")]
    menu::show(app, choice);
}

fn store(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_config_dir().ok()?.join("theme.json"))
}

fn read(file: &Path) -> Choice {
    std::fs::read(file).ok().and_then(|t| serde_json::from_slice(&t).ok()).unwrap_or_default()
}

fn write(file: &Path, choice: Choice) -> std::io::Result<()> {
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(file, serde_json::to_vec(&choice)?)
}

#[cfg(target_os = "macos")]
pub mod menu {
    use super::Choice;
    use tauri::menu::{CheckMenuItem, Submenu};
    use tauri::{AppHandle, Manager, Wry};

    /// Ids of the items, which the page gets when one is chosen.
    const ITEMS: [(Choice, &str, &str); 3] = [
        (Choice::System, "theme-system", "System"),
        (Choice::Light, "theme-light", "Light"),
        (Choice::Dark, "theme-dark", "Dark"),
    ];

    struct Items(Vec<(Choice, CheckMenuItem<Wry>)>);

    pub fn create(app: &AppHandle) -> tauri::Result<Submenu<Wry>> {
        let menu = Submenu::new(app, "Theme", true)?;
        let mut items = Vec::new();
        for (choice, id, label) in ITEMS {
            let item = CheckMenuItem::with_id(app, id, label, true, choice == Choice::System, None::<&str>)?;
            menu.append(&item)?;
            items.push((choice, item));
        }
        app.manage(Items(items));
        Ok(menu)
    }

    /// Ticks the current one only.
    pub(super) fn show(app: &AppHandle, current: Choice) {
        let Some(items) = app.try_state::<Items>() else { return };
        for (choice, item) in &items.0 {
            let _ = item.set_checked(*choice == current);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saved_theme_is_read_back_and_anything_else_is_system() {
        let dir = std::env::temp_dir().join(format!("stepview-theme-{}", std::process::id()));
        let file = dir.join("new/theme.json");
        assert_eq!(read(&file), Choice::System);
        for choice in [Choice::Light, Choice::Dark, Choice::System] {
            write(&file, choice).unwrap();
            assert_eq!(read(&file), choice);
        }
        std::fs::write(&file, "\"blue\"").unwrap();
        assert_eq!(read(&file), Choice::System);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn page_names_of_the_themes_are_understood() {
        // As in src/theme.ts.
        let all: Vec<Choice> = serde_json::from_str(r#"["system", "light", "dark"]"#).unwrap();
        assert_eq!(all, [Choice::System, Choice::Light, Choice::Dark]);
    }
}
