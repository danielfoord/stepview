//! Saving an image of the view, a page with it, or a mesh of the model. The user picks the file
//! in a dialog opened here, so the page never decides where anything is written.

use stepview_loader::mesh::{self, Format, Selection, Written};
use stepview_loader::step::{Progress, Quality};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::ipc::{InvokeBody, Request};
use tauri::Emitter;
use tauri_plugin_dialog::DialogExt;

const PNG_MAGIC: &[u8] = b"\x89PNG\r\n\x1a\n";
pub const PDF_MAGIC: &[u8] = b"%PDF-";

/// Asks where to save a PNG and writes it. The body is
/// `u32 name length (little endian) | suggested file name | PNG`.
/// Returns the path, or `None` if the user cancelled.
#[tauri::command]
pub async fn export_image(window: tauri::WebviewWindow, request: Request<'_>) -> Result<Option<String>, String> {
    save(window, request, PNG_MAGIC, "Export Image", "PNG image", "png").await
}

/// As [`export_image`], for a PDF.
#[tauri::command]
pub async fn export_pdf(window: tauri::WebviewWindow, request: Request<'_>) -> Result<Option<String>, String> {
    save(window, request, PDF_MAGIC, "Save PDF", "PDF document", "pdf").await
}

/// The suggested name and the file that the page sent.
pub fn received(request: &Request<'_>, magic: &[u8]) -> Result<(String, Vec<u8>), String> {
    let InvokeBody::Raw(body) = request.body() else {
        return Err("Expected the file as bytes.".into());
    };
    split_body(body, magic).map(|(name, file)| (name.to_string(), file.to_vec()))
}

async fn save(window: tauri::WebviewWindow, request: Request<'_>, magic: &[u8], title: &'static str, kind: &'static str, extension: &'static str) -> Result<Option<String>, String> {
    let (name, file) = received(&request, magic)?;
    tauri::async_runtime::spawn_blocking(move || {
        let picked = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title(title)
            .set_file_name(name)
            .add_filter(kind, &[extension])
            .blocking_save_file();
        let Some(path) = picked else { return Ok(None) };
        let path = path.into_path().map_err(|e| format!("Could not save there: {e}"))?;
        write(&path, &file, extension).map(|p| Some(p.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|e| format!("Export crashed: {e}"))?
}

fn split_body<'a>(body: &'a [u8], magic: &[u8]) -> Result<(&'a str, &'a [u8]), String> {
    let bad = || "Malformed data.".to_string();
    let len = u32::from_le_bytes(body.get(..4).ok_or_else(bad)?.try_into().unwrap()) as usize;
    let rest = &body[4..];
    let name = std::str::from_utf8(rest.get(..len).ok_or_else(bad)?).map_err(|_| bad())?;
    let file = &rest[len..];
    file.starts_with(magic).then_some((name, file)).ok_or_else(bad)
}

/// Writes the file, adding the extension to a name typed without one.
fn write(path: &Path, file: &[u8], extension: &str) -> Result<PathBuf, String> {
    let path = with_extension(path, extension);
    std::fs::write(&path, file).map_err(|e| format!("Could not write {}: {e}", path.display()))?;
    Ok(path)
}

/// Adds the extension to a name typed without one, unless that names an existing
/// file, which the dialog didn't ask about.
fn with_extension(path: &Path, extension: &str) -> PathBuf {
    let full = path.with_extension(extension);
    if path.extension().is_some() || full.exists() {
        path.to_path_buf()
    } else {
        full
    }
}

#[derive(Deserialize)]
pub struct MeshOptions {
    format: Format,
    /// Tessellation quality for STEP files.
    quality: String,
    /// Keep the parts apart instead of merging them into one mesh.
    separate: bool,
    /// The bodies to write, numbered as in the payload.
    bodies: Vec<usize>,
    /// How many bodies the model on screen has.
    total: usize,
    /// What the user says the lengths of a file without units are in.
    units: Option<String>,
}

#[derive(Serialize)]
pub struct MeshExport {
    path: String,
    #[serde(flatten)]
    written: Written,
}

/// Asks where to save, then loads the model again at the given quality and
/// writes the chosen bodies. Returns `None` if the user cancelled.
#[tauri::command]
pub async fn export_mesh(window: tauri::WebviewWindow, path: String, name: String, options: MeshOptions) -> Result<Option<MeshExport>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let extension = options.format.extension();
        let picked = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("Export Mesh")
            .set_file_name(name)
            .add_filter(extension.to_ascii_uppercase(), &[extension])
            .blocking_save_file();
        let Some(target) = picked else { return Ok(None) };
        let target = target.into_path().map_err(|e| format!("Could not save there: {e}"))?;
        let target = with_extension(&target, extension);
        let emit = |p: Progress| {
            let _ = window.emit("export-progress", p);
        };
        convert(Path::new(&path), &target, options, &emit).map(Some)
    })
    .await
    .map_err(|e| format!("Export crashed: {e}"))?
}

fn convert(source: &Path, target: &Path, options: MeshOptions, progress: &(dyn Fn(Progress) + Sync)) -> Result<MeshExport, String> {
    let mut model = stepview_loader::load_model(source, Quality::parse(Some(&options.quality)), progress)?;
    if model.units.is_none() {
        model.units = options.units;
    }
    progress(Progress::Packing);
    let selection = Selection { bodies: options.bodies.into_iter().collect(), total: options.total };
    let written = mesh::write_file(target, &model, &selection, options.format, options.separate)?;
    Ok(MeshExport { path: target.to_string_lossy().into_owned(), written })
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
        assert_eq!(split_body(&body("Träger 2.png", &png()), PNG_MAGIC), Ok(("Träger 2.png", &png()[..])));
        assert_eq!(split_body(&body("a.pdf", b"%PDF-1.4"), PDF_MAGIC), Ok(("a.pdf", &b"%PDF-1.4"[..])));
    }

    #[test]
    fn rejects_anything_but_the_kind_of_file_it_is_for() {
        assert!(split_body(&body("a.pdf", &png()), PDF_MAGIC).is_err());
        assert!(split_body(&body("a.png", b"#!/bin/sh"), PNG_MAGIC).is_err());
        assert!(split_body(&[1, 0], PNG_MAGIC).is_err());
        assert!(split_body(&[255, 255, 255, 255, 0], PNG_MAGIC).is_err());
    }

    #[test]
    fn writes_the_image_and_adds_a_missing_extension() {
        let d = dir("export");
        let p = write(&d.join("view"), &png(), "png").unwrap();
        assert_eq!(p, d.join("view.png"));
        assert_eq!(std::fs::read(&p).unwrap(), png());
        assert_eq!(write(&d.join("other.PNG"), &png(), "png").unwrap(), d.join("other.PNG"));
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn added_extension_never_overwrites_another_file() {
        let d = dir("export-keep");
        std::fs::write(d.join("view.png"), "mine").unwrap();
        assert_eq!(write(&d.join("view"), &png(), "png").unwrap(), d.join("view"));
        assert_eq!(std::fs::read(d.join("view.png")).unwrap(), b"mine");
        std::fs::remove_dir_all(d).unwrap();
    }

    /// With the options as the page sends them (src/export-mesh.ts).
    #[test]
    fn exports_a_mesh_at_the_chosen_quality() {
        let d = dir("export-mesh");
        let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("loader/tests/data/hollow-box-and-rod.step");
        let run = |quality: &str, format: &str| {
            let options = serde_json::json!({ "format": format, "quality": quality, "separate": false, "bodies": [0, 1, 2], "total": 3 });
            let target = d.join(format!("{quality}.{format}"));
            let done = convert(&source, &target, serde_json::from_value(options).unwrap(), &|_| {}).unwrap();
            assert!(std::fs::metadata(&target).unwrap().len() > 1000);
            let done = serde_json::to_value(done).unwrap();
            assert_eq!((&done["path"], &done["parts"], &done["missing"]), (&target.to_string_lossy().into(), &2.into(), &0.into()));
            done["triangles"].as_u64().unwrap()
        };
        assert!(run("draft", "stl") < run("fine", "obj"));
        assert_eq!(run("fine", "glb"), run("fine", "stl"));
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn stl_units_chosen_by_the_user_are_converted() {
        let d = dir("export-units");
        let run = |source: &Path, units: Option<&str>| {
            let options = serde_json::json!({ "format": "stl", "quality": "normal", "separate": false, "bodies": [0], "total": 1, "units": units });
            let target = d.join(format!("{}.stl", units.unwrap_or("none")));
            convert(source, &target, serde_json::from_value(options).unwrap(), &|_| {}).unwrap();
            stepview_loader::load_model(&target, Quality::Normal, &|_| {}).unwrap().shells[0].1.as_ref().unwrap().bbox
        };
        let source = d.join("source.stl");
        std::fs::write(&source, "solid s\nfacet\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 2 3\nendloop\nendfacet\nendsolid").unwrap();
        assert_eq!(run(&source, None), [0.0, 0.0, 0.0, 1.0, 2.0, 3.0]);
        assert_eq!(run(&source, Some("in")), [0.0, 0.0, 0.0, 25.4, 50.8, 76.2]);
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn reports_a_folder_that_cannot_be_written() {
        assert!(write(Path::new("/nonexistent-stepview/x.png"), &png(), "png").unwrap_err().contains("Could not write"));
    }
}
