//! Which part a body is in JobView, another app: <https://github.com/danielfoord/jobview>. It keeps the parts and works
//! orders of a build in a folder beside the design. That is only read here, by JobView's own library.

use jobview_project::{near, Find, Folder, PartView, State, Status};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

const INTERVAL: Duration = Duration::from_secs(1);

/// The project that was read last.
#[derive(Default)]
pub struct Projects(Mutex<Option<Known>>);

struct Known {
    folder: PathBuf,
    /// Other once its files have changed.
    stamp: i64,
    state: Result<Arc<State>, String>,
}

impl Projects {
    fn read(&self, folder: PathBuf) -> Result<Arc<State>, String> {
        let stamp = Folder(folder.clone()).stamp();
        let mut known = self.0.lock().unwrap();
        if let Some(k) = known.as_ref().filter(|k| k.folder == folder && k.stamp == stamp) {
            return k.state.clone();
        }
        let state = jobview_project::read(&folder).map(Arc::new);
        *known = Some(Known { folder, stamp, state: state.clone() });
        state
    }

    /// The stamp of the project's files now, if it isn't the one of what was read.
    fn changed(&self) -> Option<i64> {
        // Not locked while looking: a network drive can take long to answer.
        let (folder, stamp) = self.0.lock().unwrap().as_ref().map(|k| (k.folder.clone(), k.stamp))?;
        Some(Folder(folder).stamp()).filter(|now| *now != stamp)
    }
}

/// Emits `jobview-changed` when the project that was read last has changed.
pub fn run(app: AppHandle) {
    std::thread::spawn(move || {
        let (mut last, mut told) = (None, None);
        loop {
            std::thread::sleep(INTERVAL);
            let now = app.state::<Projects>().changed();
            // The same twice, so that files that are still being written are left alone.
            if now.is_some() && now == last && now != told {
                let _ = app.emit("jobview-changed", ());
                told = now;
            }
            last = now;
        }
    });
}

/// A part as the page shows it.
#[derive(Debug, PartialEq, Serialize)]
pub struct Part {
    project: PathBuf,
    key: String,
    name: String,
    /// Such as "to make". None if nothing takes it.
    state: Option<String>,
    /// The works order that makes it, and how far that is.
    order: Option<(String, &'static str)>,
}

/// `names`: of the body, and of what it is in, the nearest first.
fn find<'a>(state: &'a State, file: &Path, names: &[String]) -> Option<&'a PartView> {
    // A part that names nothing in the file is all of it, which every name leads to. Another says more.
    let whole = state.part_of(file, "");
    let is_whole = |p: &PartView| whole.is_some_and(|w| w.part.key == p.part.key);
    names.iter().filter_map(|n| state.part_of(file, n)).find(|p| !is_whole(p)).or(whole)
}

fn part(state: &State, project: PathBuf, file: &Path, names: &[String]) -> Option<Part> {
    let part = find(state, file, names)?;
    let mut makers: Vec<_> = state.makers(&part.part.key).collect();
    let at = makers.iter().position(|o| o.status != Status::Done).unwrap_or(makers.len().saturating_sub(1));
    let order = (at < makers.len()).then(|| makers.swap_remove(at)).map(|o| {
        let is = match o.status {
            Status::Waiting => "waiting",
            Status::Ready => "ready",
            Status::Started => "started",
            Status::Done => "done",
        };
        (o.title(), is)
    });
    Some(Part { project, key: part.part.key.clone(), name: part.part.name.clone(), state: state.progress(part).map(|p| p.to_string()), order })
}

/// None if the file belongs to no project, or the project doesn't know it. The error is that the project can't be read.
#[tauri::command(async)]
pub fn jobview_part(app: AppHandle, path: PathBuf, names: Vec<String>) -> Result<Option<Part>, String> {
    let Some(project) = near(&path) else { return Ok(None) };
    let state = app.state::<Projects>().read(project.clone())?;
    Ok(part(&state, project, &path, &names))
}

/// `jobview://open?project=/path/workshop&part=mouse`
#[cfg(any(test, target_os = "macos"))]
fn link(project: &Path, part: &str) -> String {
    let mut url = tauri::Url::parse("jobview://open").expect("a fixed link");
    url.query_pairs_mut().append_pair("project", &project.to_string_lossy()).append_pair("part", part);
    // A space is written as "+", which not everything reads as one. A plus itself is "%2B".
    url.as_str().replace('+', "%20")
}

#[cfg(target_os = "macos")]
fn show(project: &Path, part: &str) -> bool {
    std::process::Command::new("open").arg(link(project, part)).output().is_ok_and(|o| o.status.success())
}

/// Apps get links only on macOS, and the page has no button elsewhere.
#[cfg(not(target_os = "macos"))]
fn show(_: &Path, _: &str) -> bool {
    false
}

/// Shows a part in JobView.
#[tauri::command(async)]
pub fn show_in_jobview(project: PathBuf, part: String) -> Result<(), String> {
    let missing = "Can't open JobView. Is version 0.7 or later installed? It is at github.com/danielfoord/jobview.";
    show(&project, &part).then_some(()).ok_or(missing.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::write;

    /// A lamp of a shade and a foot, both printed, beside its design.
    struct Lamp(PathBuf);

    impl Lamp {
        fn new(name: &str) -> Self {
            let root = std::env::temp_dir().join(format!("stepview-jobview-{name}-{}", std::process::id()));
            for folder in [".git", "work/orders", "other"] {
                std::fs::create_dir_all(root.join(folder)).unwrap();
            }
            let lamp = Self(root);
            lamp.write("work/jobview.toml", "format = 1\nname = \"Lamp\"\nroot = \"lamp\"\nstages = [\"Build\"]\nlast_order = 2\n");
            let part = |key: &str, names: &str| format!("[[parts]]\nkey = \"{key}\"\nname = \"The {key}\"\nmade = true\ncategory = \"Build\"\ndesign_files = [{{ file = \"lamp.step\"{names} }}]\n");
            lamp.write("work/parts.toml", &(part("lamp", "") + &part("shade", ", parts = [\"shade\"]")));
            lamp.write("work/orders/WO-001.toml", "name = \"Print the shade\"\nstage = \"Build\"\nmakes = \"shade\"\n[[steps]]\ntext = \"Print it.\"\n");
            lamp.write("work/orders/WO-002.toml", "name = \"Put it together\"\nstage = \"Build\"\nmakes = \"lamp\"\n[parts]\nshade = 1\n[[steps]]\ntext = \"Do it.\"\n");
            for file in ["lamp.step", "other/lamp.step"] {
                lamp.write(file, "");
            }
            lamp
        }

        fn write(&self, name: &str, text: &str) {
            write(self.0.join(name), text).unwrap();
        }

        /// What the page would get for a body.
        fn ask(&self, projects: &Projects, file: &str, names: &[&str]) -> Option<Part> {
            let file = self.0.join(file);
            let project = near(&file)?;
            let state = projects.read(project.clone()).unwrap();
            part(&state, project, &file, &names.iter().map(|n| n.to_string()).collect::<Vec<_>>())
        }
    }

    impl Drop for Lamp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn a_body_is_its_print_rather_than_the_whole() {
        let (lamp, projects) = (Lamp::new("body"), Projects::default());
        let shade = lamp.ask(&projects, "lamp.step", &["shade left", "lamp"]).unwrap();
        let made = Part { project: lamp.0.join("work"), key: "shade".into(), name: "The shade".into(), state: Some("to make".into()), order: Some(("WO-001 Print the shade".into(), "ready")) };
        assert_eq!(shade, made);
        assert_eq!(lamp.ask(&projects, "lamp.step", &["Body 2", "shade", "lamp"]).unwrap().key, "shade", "a body in the print");
        let whole = lamp.ask(&projects, "lamp.step", &["screw", "lamp"]).unwrap();
        assert_eq!((whole.key.as_str(), whole.order), ("lamp", Some(("WO-002 Put it together".into(), "waiting"))));
    }

    #[test]
    fn a_file_that_no_project_knows_is_nothing() {
        let (lamp, projects) = (Lamp::new("none"), Projects::default());
        assert_eq!(lamp.ask(&projects, "other/lamp.step", &["shade"]), None);
        std::fs::remove_file(lamp.0.join("work/jobview.toml")).unwrap();
        assert_eq!(near(&lamp.0.join("lamp.step")), None);
    }

    #[test]
    fn it_follows_the_project() {
        let (lamp, projects) = (Lamp::new("follow"), Projects::default());
        assert_eq!(projects.changed(), None, "nothing was read yet");
        lamp.ask(&projects, "lamp.step", &["shade"]);
        assert_eq!(projects.changed(), None);
        lamp.write("work/orders/WO-001.toml", "name = \"Print the shade\"\nstage = \"Build\"\nmakes = \"shade\"\nstatus = \"done\"\n[[steps]]\ntext = \"Print it.\"\ndone = true\n");
        assert!(projects.changed().is_some());
        let shade = lamp.ask(&projects, "lamp.step", &["shade"]).unwrap();
        assert_eq!((shade.state.as_deref(), shade.order.unwrap().1), (Some("made"), "done"));
        assert_eq!(projects.changed(), None);
        lamp.write("work/parts.toml", "key =");
        assert!(projects.read(lamp.0.join("work")).unwrap_err().contains("parts.toml"));
    }

    #[test]
    fn a_project_with_a_design_is_read() {
        let (lamp, projects) = (Lamp::new("design"), Projects::default());
        std::fs::create_dir_all(lamp.0.join("work/designs")).unwrap();
        lamp.write("work/jobview.toml", "format = 6\nname = \"Lamp\"\nroot = \"lamp\"\nstages = [\"Build\"]\nlast_order = 2\nprinter = { name = \"Small\", size = [180, 180, 180] }\n");
        lamp.write("work/designs/shade.toml", "[[requirements]]\nkey = \"R1\"\ntext = \"It lets light through\"\n[[revisions]]\nnumber = 1\nmade_on = \"2026-12-25\"\nwhat = \"The first\"\nverdict = \"approved\"\n[[revisions.files]]\nfile = \"lamp.step\"\ndigest = \"0000000000000000000000000000000000000000000000000000000000000000\"\n[[revisions.checks]]\ntest = \"opens\"\noutcome = \"passed\"\nby = \"jobview\"\nsays = \"One body\"\n[[revisions.checks]]\ntest = \"closed\"\noutcome = \"assumed\"\nby = \"claude\"\nsays = \"The gap is meant\"\ndespite = \"An edge is open\"\n[revisions.trial]\noutcome = \"failed\"\non = \"2026-12-27\"\nsays = \"Too tight\"\n");
        assert_eq!(lamp.ask(&projects, "lamp.step", &["shade"]).unwrap().key, "shade");
    }

    #[test]
    fn a_link_names_the_project_and_the_part() {
        let link = link(Path::new("/a b/R&D #1/work"), "M3 × 10+");
        assert_eq!(link, "jobview://open?project=%2Fa%20b%2FR%26D%20%231%2Fwork&part=M3%20%C3%97%2010%2B");
    }
}
