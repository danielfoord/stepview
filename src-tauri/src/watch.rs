//! Notices when an open file changes on disk.
//!
//! Looks at the open files once a second rather than using the system's change
//! events: those don't arrive for most network drives, and many programs save by
//! replacing the file, which ends a watch on the old one.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Emitter, Manager, State};

const INTERVAL: Duration = Duration::from_secs(1);

#[derive(Default)]
pub struct Watch(Mutex<HashMap<PathBuf, Seen>>);

/// Tells versions of a file apart without reading it.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Stamp {
    modified: SystemTime,
    len: u64,
}

struct Seen {
    /// The version that is shown, or was last reported.
    known: Option<Stamp>,
    /// What the last look found.
    last: Option<Stamp>,
}

impl Seen {
    fn new(now: Option<Stamp>) -> Self {
        Seen { known: now, last: now }
    }

    /// Whether there is a new version, complete as far as one can tell: it has to
    /// look the same twice, so a file that is still being written is left alone.
    fn look(&mut self, now: Option<Stamp>) -> bool {
        let settled = now.is_some_and(|s| s.len > 0) && now == self.last;
        self.last = now;
        let new = settled && now != self.known;
        if new {
            self.known = now;
        }
        new
    }
}

fn stamp(path: &Path) -> Option<Stamp> {
    let meta = std::fs::metadata(path).ok().filter(|m| m.is_file())?;
    Some(Stamp { modified: meta.modified().ok()?, len: meta.len() })
}

/// Call just before reading the file, so that a change while reading counts.
pub fn start(app: &AppHandle, path: &Path) {
    let seen = Seen::new(stamp(path));
    app.state::<Watch>().0.lock().unwrap().insert(path.to_path_buf(), seen);
}

#[tauri::command]
pub fn unwatch(path: String, watch: State<'_, Watch>) {
    watch.0.lock().unwrap().remove(Path::new(&path));
}

/// Emits `file-changed` with the path of each file that has a new version.
pub fn run(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(INTERVAL);
        for path in changes(&app.state::<Watch>()) {
            let _ = app.emit("file-changed", path.to_string_lossy());
        }
    });
}

fn changes(watch: &Watch) -> Vec<PathBuf> {
    // Not locked while looking: a network drive can take long to answer.
    let paths: Vec<PathBuf> = watch.0.lock().unwrap().keys().cloned().collect();
    let found: Vec<_> = paths.into_iter().map(|p| (stamp(&p), p)).collect();
    let mut files = watch.0.lock().unwrap();
    found.into_iter().filter(|(now, p)| files.get_mut(p).is_some_and(|s| s.look(*now))).map(|(_, p)| p).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(secs: u64, len: u64) -> Option<Stamp> {
        Some(Stamp { modified: SystemTime::UNIX_EPOCH + Duration::from_secs(secs), len })
    }

    fn looks(seen: &mut Seen, stamps: &[Option<Stamp>]) -> Vec<bool> {
        stamps.iter().map(|s| seen.look(*s)).collect()
    }

    #[test]
    fn unchanged_file_is_not_reported() {
        assert_eq!(looks(&mut Seen::new(at(1, 10)), &[at(1, 10), at(1, 10)]), [false, false]);
    }

    #[test]
    fn file_being_written_is_reported_once_when_it_settles() {
        let mut seen = Seen::new(at(1, 10));
        let writing = [at(2, 0), at(2, 0), at(3, 4), at(4, 8), at(5, 12), at(5, 12), at(5, 12)];
        assert_eq!(looks(&mut seen, &writing), [false, false, false, false, false, true, false]);
    }

    #[test]
    fn replaced_file_is_reported_after_it_was_missing() {
        let mut seen = Seen::new(at(1, 10));
        assert_eq!(looks(&mut seen, &[None, None, at(2, 10), at(2, 10)]), [false, false, false, true]);
        // Back as it was: nothing new to load.
        assert_eq!(looks(&mut seen, &[None, at(2, 10), at(2, 10)]), [false, false, false]);
    }

    #[test]
    fn older_version_put_back_is_a_change() {
        assert_eq!(looks(&mut Seen::new(at(5, 10)), &[at(1, 10), at(1, 10)]), [false, true]);
    }

    #[test]
    fn reports_real_files_until_they_are_closed() {
        let file = std::env::temp_dir().join(format!("stepview-watch-{}.stl", std::process::id()));
        std::fs::write(&file, "one").unwrap();
        let watch = Watch::default();
        watch.0.lock().unwrap().insert(file.clone(), Seen::new(stamp(&file)));
        assert!(changes(&watch).is_empty());
        // Saved the way many programs do: a new file takes the old one's place.
        let new = file.with_extension("tmp");
        std::fs::write(&new, "three").unwrap();
        std::fs::rename(&new, &file).unwrap();
        assert!(changes(&watch).is_empty());
        assert_eq!(changes(&watch), [file.clone()]);
        assert!(changes(&watch).is_empty());
        watch.0.lock().unwrap().remove(&file);
        std::fs::write(&file, "seven!!").unwrap();
        assert!(changes(&watch).is_empty() && changes(&watch).is_empty());
        std::fs::remove_file(&file).unwrap();
    }
}
