//! Saving an image of the view. The user picks the file in a dialog opened
//! here, so the page never decides where anything is written.

use std::path::{Path, PathBuf};
use tauri::ipc::{InvokeBody, Request};
use tauri_plugin_dialog::DialogExt;

const PNG_MAGIC: &[u8] = b"\x89PNG\r\n\x1a\n";

/// Asks where to save a PNG and writes it. The body is
/// `u32 name length (little endian) | suggested file name | PNG`.
/// Returns the path, or `None` if the user cancelled.
#[tauri::command]
pub async fn export_image(window: tauri::WebviewWindow, request: Request<'_>) -> Result<Option<String>, String> {
    let InvokeBody::Raw(body) = request.body() else {
        return Err("Expected the image as bytes.".into());
    };
    let (name, png) = split_body(body)?;
    let (name, png) = (name.to_string(), png.to_vec());
    tauri::async_runtime::spawn_blocking(move || {
        let picked = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("Export Image")
            .set_file_name(name)
            .add_filter("PNG image", &["png"])
            .blocking_save_file();
        let Some(path) = picked else { return Ok(None) };
        let path = path.into_path().map_err(|e| format!("Could not save there: {e}"))?;
        write_png(&path, &png).map(|p| Some(p.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|e| format!("Export crashed: {e}"))?
}

fn split_body(body: &[u8]) -> Result<(&str, &[u8]), String> {
    let bad = || "Malformed image data.".to_string();
    let len = u32::from_le_bytes(body.get(..4).ok_or_else(bad)?.try_into().unwrap()) as usize;
    let rest = &body[4..];
    let name = std::str::from_utf8(rest.get(..len).ok_or_else(bad)?).map_err(|_| bad())?;
    let png = &rest[len..];
    png.starts_with(PNG_MAGIC).then_some((name, png)).ok_or_else(bad)
}

/// Writes the image, adding `.png` to a name typed without an extension.
fn write_png(path: &Path, png: &[u8]) -> Result<PathBuf, String> {
    let mut path = path.to_path_buf();
    // Not if that names an existing file, which the dialog didn't ask about.
    if path.extension().is_none() && !path.with_extension("png").exists() {
        path.set_extension("png");
    }
    std::fs::write(&path, png).map_err(|e| format!("Could not write {}: {e}", path.display()))?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn body(name: &str, png: &[u8]) -> Vec<u8> {
        [&(name.len() as u32).to_le_bytes(), name.as_bytes(), png].concat()
    }

    fn png() -> Vec<u8> {
        [PNG_MAGIC, b"rest"].concat()
    }

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("stepview-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn splits_name_and_image() {
        assert_eq!(split_body(&body("Träger 2.png", &png())), Ok(("Träger 2.png", &png()[..])));
    }

    #[test]
    fn rejects_anything_but_a_png() {
        assert!(split_body(&body("a.png", b"#!/bin/sh")).is_err());
        assert!(split_body(&[1, 0]).is_err());
        assert!(split_body(&[255, 255, 255, 255, 0]).is_err());
    }

    #[test]
    fn writes_the_image_and_adds_a_missing_extension() {
        let d = dir("export");
        let p = write_png(&d.join("view"), &png()).unwrap();
        assert_eq!(p, d.join("view.png"));
        assert_eq!(std::fs::read(&p).unwrap(), png());
        assert_eq!(write_png(&d.join("other.PNG"), &png()).unwrap(), d.join("other.PNG"));
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn added_extension_never_overwrites_another_file() {
        let d = dir("export-keep");
        std::fs::write(d.join("view.png"), "mine").unwrap();
        assert_eq!(write_png(&d.join("view"), &png()).unwrap(), d.join("view"));
        assert_eq!(std::fs::read(d.join("view.png")).unwrap(), b"mine");
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn reports_a_folder_that_cannot_be_written() {
        assert!(write_png(Path::new("/nonexistent-stepview/x.png"), &png()).unwrap_err().contains("Could not write"));
    }
}
