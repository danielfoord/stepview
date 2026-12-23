//! Loads STEP, STL, OBJ and 3MF files as meshes with their assembly tree, and
//! packs them for the page ([`step::pack`]) or writes them as a mesh ([`mesh`]).

pub mod mass;
pub mod mesh;
pub mod obj;
pub mod step;
pub mod stl;
pub mod threemf;
pub mod weld;

use std::path::Path;

fn extension(p: &Path) -> Option<String> {
    p.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase())
}

/// A file that [`load_model`] reads. Mirrored in src/formats.ts.
pub fn is_model(p: &Path) -> bool {
    matches!(extension(p).as_deref(), Some("step" | "stp" | "stl" | "obj" | "3mf"))
}

/// Loads a model file, by its extension. `quality` applies to STEP tessellation
/// only; the other formats are meshes already.
pub fn load_model(
    path: &Path,
    quality: step::Quality,
    progress: &(dyn Fn(step::Progress) + Sync),
) -> Result<step::Model, String> {
    match extension(path).as_deref() {
        Some("stl") => stl::load(path, progress),
        Some("obj") => obj::load(path, progress),
        Some("3mf") => threemf::load(path, progress),
        _ => step::load(path, quality, progress),
    }
}
