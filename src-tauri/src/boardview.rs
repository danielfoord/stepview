//! Opens the circuit board of a STEP file in BoardView, another app: <https://github.com/danielfoord/boardview>.

use std::path::{Path, PathBuf};

/// The KiCad board that a STEP file was exported from: it has the same name, and is in the same folder or the one above.
fn find(step: &Path) -> Option<PathBuf> {
    let ending = step.extension()?.to_str()?;
    if !["step", "stp"].iter().any(|e| ending.eq_ignore_ascii_case(e)) {
        return None;
    }
    // Not `with_extension`: that would cut "lamp-1.2" short.
    let mut name = step.file_stem()?.to_os_string();
    name.push(".kicad_pcb");
    step.ancestors().skip(1).take(2).map(|folder| folder.join(&name)).find(|board| board.is_file())
}

/// `boardview://open?file=/path/lamp.kicad_pcb&part=J1&part=U3`
#[cfg(any(test, target_os = "macos"))]
fn link(board: &Path, parts: &[String]) -> String {
    let mut url = tauri::Url::parse("boardview://open").expect("a fixed link");
    url.query_pairs_mut().append_pair("file", &board.to_string_lossy()).extend_pairs(parts.iter().map(|p| ("part", p)));
    // A space is written as "+", which not everything reads as one. A plus itself is "%2B".
    url.as_str().replace('+', "%20")
}

#[cfg(target_os = "macos")]
fn show(board: &Path, parts: &[String]) -> bool {
    std::process::Command::new("open").arg(link(board, parts)).output().is_ok_and(|o| o.status.success())
}

/// Apps get links only on macOS. Elsewhere the board opens in the app that the system has for it.
#[cfg(target_os = "windows")]
fn show(board: &Path, _: &[String]) -> bool {
    // Its exit code says nothing. Without an app for the file, Windows asks for one.
    std::process::Command::new("explorer").arg(board).spawn().is_ok()
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn show(board: &Path, _: &[String]) -> bool {
    std::process::Command::new("xdg-open").arg(board).output().is_ok_and(|o| o.status.success())
}

#[tauri::command]
pub fn board_of(path: PathBuf) -> Option<PathBuf> {
    find(&path)
}

/// Opens the board of this STEP file, with these parts selected.
#[tauri::command]
pub async fn show_board(path: PathBuf, parts: Vec<String>) -> Result<(), String> {
    let board = find(&path).ok_or("The circuit board of this file isn't there any more.")?;
    if show(&board, &parts) {
        Ok(())
    } else {
        Err("Can't open BoardView. Is it installed? It is at github.com/danielfoord/boardview.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_board_is_beside_its_step_file_or_one_folder_up() {
        let root = std::env::temp_dir().join(format!("stepview-board-{}", std::process::id()));
        let made = root.join("lamp").join("fab").join("old");
        std::fs::create_dir_all(&made).unwrap();
        let (lamp, fab) = (root.join("lamp"), root.join("lamp").join("fab"));
        let above = lamp.join("lamp-1.2 ü.kicad_pcb");
        std::fs::write(&above, "").unwrap();

        assert_eq!(find(&lamp.join("lamp-1.2 ü.step")), Some(above.clone()));
        assert_eq!(find(&fab.join("lamp-1.2 ü.STP")), Some(above));
        assert_eq!(find(&made.join("lamp-1.2 ü.step")), None, "two folders up is too far");
        assert_eq!(find(&fab.join("lamp-1.step")), None, "another name");
        assert_eq!(find(&fab.join("lamp-1.2 ü.stl")), None, "not a STEP file");

        let beside = fab.join("lamp-1.2 ü.kicad_pcb");
        std::fs::write(&beside, "").unwrap();
        assert_eq!(find(&fab.join("lamp-1.2 ü.step")), Some(beside), "the nearest one");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_link_names_the_board_and_the_parts() {
        let link = link(Path::new("/a b/R&D #1/Gerät+.kicad_pcb"), &["J1".into(), "U3".into()]);
        assert_eq!(link, "boardview://open?file=%2Fa%20b%2FR%26D%20%231%2FGer%C3%A4t%2B.kicad_pcb&part=J1&part=U3");
        let read: Vec<_> = tauri::Url::parse(&link).unwrap().query_pairs().into_owned().collect();
        let pair = |k: &str, v: &str| (k.to_string(), v.to_string());
        assert_eq!(read, [pair("file", "/a b/R&D #1/Gerät+.kicad_pcb"), pair("part", "J1"), pair("part", "U3")]);
        assert_eq!(super::link(Path::new("/x.kicad_pcb"), &[]), "boardview://open?file=%2Fx.kicad_pcb");
    }
}
