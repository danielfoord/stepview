//! What to open: a file, and optionally which parts of it to show. Other apps ask
//! for that with a link: `stepview://open?file=/path/frame.step&part=bracket&part=clamp`.

use serde::Serialize;
use std::path::Path;
#[cfg(any(target_os = "macos", target_os = "ios"))]
use tauri::Url;

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Request {
    pub path: String,
    /// Names of parts to select. Empty for the whole model.
    pub parts: Vec<String>,
}

impl Request {
    pub fn file(path: &Path) -> Self {
        Request { path: path.to_string_lossy().into_owned(), parts: vec![] }
    }

    /// Of a `file:` URL or a `stepview:` link. A link needs a full path: there is
    /// no folder that a shorter one could start from.
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    pub fn from_url(url: &Url) -> Option<Self> {
        match url.scheme() {
            "file" => url.to_file_path().ok().map(|p| Self::file(&p)),
            "stepview" if url.host_str() == Some("open") => {
                let all = |name: &str| url.query_pairs().filter(|(k, _)| k == name).map(|(_, v)| v.into_owned()).collect::<Vec<_>>();
                let path = all("file").into_iter().next().filter(|p| Path::new(p).is_absolute())?;
                Some(Request { path, parts: all("part").into_iter().filter(|p| !p.trim().is_empty()).collect() })
            }
            _ => None,
        }
    }
}

// Links only arrive on macOS, whose full paths these are.
#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    fn of(url: &str) -> Option<Request> {
        Request::from_url(&Url::parse(url).unwrap())
    }

    #[test]
    fn a_link_names_a_file_and_its_parts() {
        let found = of("stepview://open?file=/a%20b/frame%20%231.step&part=bracket%20black&part=bolt%20A%2FB&part=").unwrap();
        assert_eq!(found, Request { path: "/a b/frame #1.step".into(), parts: vec!["bracket black".into(), "bolt A/B".into()] });
        assert_eq!(of("stepview://open?file=/x.stl").unwrap().parts, Vec::<String>::new());
    }

    #[test]
    fn a_file_url_is_the_whole_file() {
        assert_eq!(of("file:///a%20b/x.step"), Some(Request::file(Path::new("/a b/x.step"))));
    }

    #[test]
    fn other_links_open_nothing() {
        for url in ["stepview://open", "stepview://open?file=x.step", "stepview://delete?file=/x.step", "https://open/?file=/x.step"] {
            assert_eq!(of(url), None, "{url}");
        }
    }
}
