//! OBJ loading: polygons with their groups and colours.

use crate::step::graph::{BodyInstance, Node};
use crate::step::xform::Xform;
use crate::step::{Model, Progress};
use crate::weld::{self, Rgb8, Soup, GREY};
use std::collections::HashMap;
use std::path::Path;
use std::time::Instant;

type V3 = [f32; 3];

/// Material libraries larger than this aren't read; they are a few lines per material.
const MAX_LIBRARY: u64 = 64 << 20;

#[derive(Debug, Default, Clone)]
struct Body {
    name: Option<String>,
    tris: Vec<[f32; 9]>,
    colors: Vec<[Option<Rgb8>; 3]>,
}

#[derive(Debug, Default)]
struct Parsed {
    comment: Option<String>,
    bodies: Vec<Body>,
}

pub fn load(path: &Path, progress: &(dyn Fn(Progress) + Sync)) -> Result<Model, String> {
    let t0 = Instant::now();
    progress(Progress::Reading);
    let bytes = std::fs::read(path).map_err(|e| format!("Could not read file: {e}"))?;
    progress(Progress::Parsing);
    let parsed = parse(&String::from_utf8_lossy(&bytes), &|library| read_library(path, library))?;
    let parse_ms = t0.elapsed().as_millis();
    if parsed.bodies.is_empty() {
        return Err("The OBJ file contains no faces.".into());
    }

    let t1 = Instant::now();
    let total = parsed.bodies.len();
    let colors: Vec<Vec<[Rgb8; 3]>> = parsed
        .bodies
        .iter()
        .map(|b| {
            let any = b.colors.iter().flatten().any(Option::is_some);
            if any { b.colors.iter().map(|c| c.map(|c| c.unwrap_or(GREY))).collect() } else { Vec::new() }
        })
        .collect();
    let soups: Vec<Soup> = parsed.bodies.iter().zip(&colors).map(|(b, colors)| Soup { tris: &b.tris, colors }).collect();
    let shells = weld::meshes(&soups, progress);
    let mesh_ms = t1.elapsed().as_millis();

    let text = |s: Option<&std::ffi::OsStr>| s.map_or_else(|| "model".into(), |n| n.to_string_lossy().into_owned());
    let file_name = text(path.file_name());
    let bodies = parsed
        .bodies
        .iter()
        .enumerate()
        .map(|(i, b)| {
            let id = i as u64 + 1;
            let name = match &b.name {
                Some(n) => n.clone(),
                None if total == 1 => text(path.file_stem()),
                None => format!("Object {id}"),
            };
            BodyInstance { shell: id, body: id, name, xform: Xform::IDENTITY }
        })
        .collect();
    Ok(Model {
        format: "obj",
        file_name: file_name.clone(),
        units: None,
        schema: Some("OBJ".into()),
        originating_system: parsed.comment,
        tree: Node { name: file_name, children: Vec::new(), bodies, product: None },
        shells,
        cavities: Vec::new(),
        meta: Default::default(),
        parse_ms,
        mesh_ms,
    })
}

/// A material library next to the OBJ file. Without it the model has no colours.
fn read_library(obj: &Path, name: &str) -> Option<String> {
    let folder = obj.parent()?;
    // Some exporters write the path it had on their computer.
    let last = name.rsplit(['/', '\\']).next()?;
    let file = [folder.join(name), folder.join(last)].into_iter().find(|f| f.is_file())?;
    if file.metadata().ok()?.len() > MAX_LIBRARY {
        return None;
    }
    Some(String::from_utf8_lossy(&std::fs::read(file).ok()?).into_owned())
}

/// Diffuse colour of each material.
fn parse_library(text: &str, out: &mut HashMap<String, Rgb8>) {
    let mut name = None;
    for line in text.lines() {
        let (key, rest) = split(line);
        match key {
            "newmtl" => name = Some(rest.to_string()),
            "Kd" => {
                let c: Vec<f32> = rest.split_whitespace().map_while(|t| t.parse().ok()).collect();
                if let (Some(name), &[r, g, b]) = (&name, &c[..]) {
                    out.insert(name.clone(), [r, g, b].map(to_u8));
                }
            }
            _ => {}
        }
    }
}

fn to_u8(c: f32) -> u8 {
    (c.clamp(0.0, 1.0) * 255.0).round() as u8
}

/// A line's keyword and the rest of it.
fn split(line: &str) -> (&str, &str) {
    let line = line.trim();
    line.split_once(char::is_whitespace).map_or((line, ""), |(k, r)| (k, r.trim()))
}

fn parse(text: &str, library: &dyn Fn(&str) -> Option<String>) -> Result<Parsed, String> {
    let mut points: Vec<V3> = Vec::new();
    // As long as `points` once there is a colour.
    let mut point_colors: Vec<Option<Rgb8>> = Vec::new();
    let mut materials: HashMap<String, Rgb8> = HashMap::new();
    let mut material: Option<Rgb8> = None;
    let (mut object, mut group) = (None::<String>, None::<String>);
    // Bodies by object and group; which of the two count is known only at the end.
    let mut bodies: Vec<((Option<String>, Option<String>), Body)> = Vec::new();
    let mut index: HashMap<(Option<String>, Option<String>), usize> = HashMap::new();
    let mut current: Option<usize> = None;
    let mut comment = None;
    let mut started = false;
    let mut corners: Vec<usize> = Vec::new();
    let mut joined = String::new();

    for (i, raw) in text.lines().enumerate() {
        // A backslash at the end continues the line.
        let line = if raw.trim_end().ends_with('\\') {
            joined.push_str(raw.trim_end().trim_end_matches('\\'));
            joined.push(' ');
            continue;
        } else if joined.is_empty() {
            std::borrow::Cow::Borrowed(raw)
        } else {
            joined.push_str(raw);
            std::borrow::Cow::Owned(std::mem::take(&mut joined))
        };
        let at = i + 1;
        if let Some(c) = line.trim_start().strip_prefix('#') {
            let c = c.trim_matches(|c: char| c == '#' || c.is_whitespace());
            if !started && comment.is_none() && c.chars().any(char::is_alphanumeric) {
                comment = Some(c.to_string());
            }
            continue;
        }
        let line = line.split_once(" #").map_or(&*line, |(l, _)| l);
        let (key, rest) = split(line);
        started |= !key.is_empty();
        match key {
            "v" => {
                let mut n = [0.0f32; 7];
                let mut count = 0;
                for t in rest.split_whitespace().take(7) {
                    n[count] = t.parse().map_err(|_| format!("OBJ line {at}: bad number `{t}`."))?;
                    count += 1;
                }
                if count < 3 {
                    return Err(format!("OBJ line {at}: a vertex needs three coordinates."));
                }
                // x y z, x y z w, x y z r g b, or x y z w r g b.
                let color = match count {
                    6 => Some([n[3], n[4], n[5]].map(to_u8)),
                    7 => Some([n[4], n[5], n[6]].map(to_u8)),
                    _ => None,
                };
                if color.is_some() || !point_colors.is_empty() {
                    point_colors.resize(points.len(), None);
                    point_colors.push(color);
                }
                points.push([n[0], n[1], n[2]]);
            }
            "f" => {
                corners.clear();
                for t in rest.split_whitespace() {
                    let first = t.split('/').next().unwrap_or("");
                    let k: i64 = first.parse().map_err(|_| format!("OBJ line {at}: bad face corner `{t}`."))?;
                    // Counted from 1, or back from the latest vertex.
                    let k = if k < 0 { points.len() as i64 + k } else { k - 1 };
                    if k < 0 || k >= points.len() as i64 {
                        return Err(format!("OBJ line {at}: face corner `{t}` is not one of the {} vertices so far.", points.len()));
                    }
                    corners.push(k as usize);
                }
                if corners.len() < 3 {
                    continue;
                }
                let b = *current.get_or_insert_with(|| {
                    let key = (object.clone(), group.clone());
                    *index.entry(key.clone()).or_insert_with(|| {
                        bodies.push((key, Body::default()));
                        bodies.len() - 1
                    })
                });
                let body = &mut bodies[b].1;
                let shape: Vec<V3> = corners.iter().map(|&c| points[c]).collect();
                for t in triangulate(&shape) {
                    let p = t.map(|k| shape[k]);
                    body.tris.push(std::array::from_fn(|k| p[k / 3][k % 3]));
                    body.colors.push(t.map(|k| point_colors.get(corners[k]).copied().flatten().or(material)));
                }
            }
            "o" | "g" => {
                let name = Some(rest).filter(|r| !r.is_empty() && *r != "default" && *r != "(null)").map(str::to_string);
                if key == "o" {
                    (object, group) = (name, None);
                } else {
                    group = name;
                }
                current = None;
            }
            "usemtl" => material = materials.get(rest).copied(),
            "mtllib" => {
                // One name, which may have spaces in it, or several.
                let texts = match library(rest) {
                    Some(t) => vec![t],
                    None => rest.split_whitespace().filter_map(library).collect(),
                };
                texts.iter().for_each(|t| parse_library(t, &mut materials));
            }
            _ => {}
        }
    }
    Ok(Parsed { comment, bodies: by_part(bodies) })
}

/// Parts are the objects of the file, or its groups if it has at most one object.
fn by_part(bodies: Vec<((Option<String>, Option<String>), Body)>) -> Vec<Body> {
    let by_object = bodies.iter().any(|(k, _)| k.0 != bodies[0].0 .0);
    let mut index: HashMap<Option<String>, usize> = HashMap::new();
    let mut out: Vec<Body> = Vec::new();
    let single = bodies.len() == 1;
    for ((object, group), mut body) in bodies {
        let name = if by_object || (single && object.is_some()) { object } else { group.or(object) };
        let i = *index.entry(name.clone()).or_insert_with(|| {
            out.push(Body { name, ..Default::default() });
            out.len() - 1
        });
        out[i].tris.append(&mut body.tris);
        out[i].colors.append(&mut body.colors);
    }
    out
}

/// Splits a polygon into triangles by cutting off its ears, so that hollow
/// outlines stay hollow. Returns indices into `p`.
fn triangulate(p: &[V3]) -> Vec<[usize; 3]> {
    let n = p.len();
    if n == 3 {
        return vec![[0, 1, 2]];
    }
    // Seen along its normal (Newell), dropping the largest axis.
    let mut normal = [0.0f64; 3];
    for i in 0..n {
        let (a, b) = (p[i].map(f64::from), p[(i + 1) % n].map(f64::from));
        for k in 0..3 {
            let (u, v) = ((k + 1) % 3, (k + 2) % 3);
            normal[k] += (a[u] - b[u]) * (a[v] + b[v]);
        }
    }
    let k = (0..3).max_by(|&a, &b| normal[a].abs().total_cmp(&normal[b].abs())).unwrap();
    let (u, v) = if normal[k] < 0.0 { ((k + 2) % 3, (k + 1) % 3) } else { ((k + 1) % 3, (k + 2) % 3) };
    let flat: Vec<[f64; 2]> = p.iter().map(|q| [q[u] as f64, q[v] as f64]).collect();
    let turn = |a: usize, b: usize, c: usize| {
        let (a, b, c) = (flat[a], flat[b], flat[c]);
        (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    };

    let mut left: Vec<usize> = (0..n).collect();
    let mut out = Vec::with_capacity(n - 2);
    while left.len() > 3 {
        let m = left.len();
        let ear = (0..m).find(|&i| {
            let (a, b, c) = (left[(i + m - 1) % m], left[i], left[(i + 1) % m]);
            turn(a, b, c) > 0.0
                && left.iter().all(|&q| {
                    flat[q] == flat[a] || flat[q] == flat[b] || flat[q] == flat[c]
                        || !(turn(a, b, q) >= 0.0 && turn(b, c, q) >= 0.0 && turn(c, a, q) >= 0.0)
                })
        });
        // None on broken outlines: cut anywhere rather than leave a hole.
        let i = ear.unwrap_or(1);
        out.push([left[(i + m - 1) % m], left[i], left[(i + 1) % m]]);
        left.remove(i);
    }
    out.push([left[0], left[1], left[2]]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const CUBE: &str = "v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nv 0 0 1\nv 1 0 1\nv 1 1 1\nv 0 1 1\n";
    const SIDES: &str = "f 4 3 2 1\nf 5 6 7 8\nf 1 2 6 5\nf 2 3 7 6\nf 3 4 8 7\nf 4 1 5 8\n";

    fn read(text: &str) -> Parsed {
        parse(text, &|_| None).unwrap()
    }

    fn names(p: &Parsed) -> Vec<Option<&str>> {
        p.bodies.iter().map(|b| b.name.as_deref()).collect()
    }

    fn area(tris: &[[f32; 9]]) -> f32 {
        // Signed, seen from +z.
        tris.iter().map(|t| ((t[3] - t[0]) * (t[7] - t[1]) - (t[4] - t[1]) * (t[6] - t[0])) / 2.0).sum()
    }

    struct Dir(std::path::PathBuf);
    impl Dir {
        fn new(name: &str) -> Self {
            let d = std::env::temp_dir().join(format!("stepview-obj-{name}-{}", std::process::id()));
            std::fs::create_dir_all(d.join("sub")).unwrap();
            Dir(d)
        }
    }
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn a_cube_of_quads_is_a_closed_solid() {
        let d = Dir::new("cube");
        let file = d.0.join("box.obj");
        std::fs::write(&file, format!("# Made by TestCAD\n{CUBE}{SIDES}")).unwrap();
        let m = load(&file, &|_| {}).unwrap();
        assert_eq!((m.format, m.units, m.originating_system.as_deref()), ("obj", None, Some("Made by TestCAD")));
        assert_eq!(m.tree.bodies[0].name, "box");
        let mesh = m.shells[0].1.as_ref().unwrap();
        assert_eq!((mesh.indices.len() / 3, mesh.edges.len() / 6, mesh.check.open), (12, 12, 0));
        assert_eq!((mesh.mass.volume, mesh.check.inside_out, mesh.color), (Some(1.0), false, None));
    }

    #[test]
    fn corners_with_textures_normals_and_counted_backwards() {
        let p = read("v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nvn 0 0 1\nf 1/1/1 2/1/1 3/1/1\nf 1//1 2//1 3//1\nf 1/1 2/1 3/1\nf -3 -2 -1\n");
        let tri = [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
        assert_eq!(p.bodies[0].tris, [tri; 4]);
    }

    #[test]
    fn hollow_outlines_stay_hollow() {
        // An L, whose first corner sees across the notch, both ways round.
        let l = [[0.0, 0.0], [3.0, 0.0], [3.0, 1.0], [1.0, 1.0], [1.0, 3.0], [0.0, 3.0]];
        for start in 0..6 {
            for back in [false, true] {
                let mut p: Vec<V3> = (0..6).map(|i| l[(start + i) % 6]).map(|[x, y]| [x, y, 7.0]).collect();
                if back {
                    p.reverse();
                }
                let tris: Vec<[f32; 9]> = triangulate(&p).iter().map(|t| std::array::from_fn(|k| p[t[k / 3]][k % 3])).collect();
                assert_eq!(tris.len(), 4);
                let whole = area(&tris);
                assert_eq!(whole, if back { -5.0 } else { 5.0 });
                assert!(tris.iter().all(|t| area(&[*t]) * whole >= 0.0), "{start} {back}: {tris:?}");
            }
        }
        // Without an area: still all of its triangles.
        assert_eq!(triangulate(&[[0.0; 3]; 5]).len(), 3);
    }

    #[test]
    fn parts_are_the_objects() {
        let p = read(&format!("{CUBE}o left part\ng a\nf 1 2 3\ng b\nf 1 3 4\no right\nf 5 6 7\no left part\nf 5 7 8\n"));
        assert_eq!(names(&p), [Some("left part"), Some("right")]);
        assert_eq!(p.bodies[0].tris.len(), 3);
    }

    #[test]
    fn parts_are_the_groups_if_there_is_one_object() {
        let p = read(&format!("{CUBE}o all\ng plate\nf 1 2 3\ng bolt\nf 1 3 4\ng plate\nf 5 6 7\n"));
        assert_eq!(names(&p), [Some("plate"), Some("bolt")]);
        assert_eq!(names(&read(&format!("{CUBE}o all\ng plate\nf 1 2 3\n"))), [Some("all")]);
        assert_eq!(names(&read(&format!("{CUBE}g default\nf 1 2 3\n"))), [None]);
    }

    #[test]
    fn colours_come_from_the_material_library() {
        let d = Dir::new("mtl");
        std::fs::write(d.0.join("my parts.mtl"), "newmtl red paint\nKa 1 1 1\nKd 1 0 0\nnewmtl blue\nKd 0 0 0.5\n").unwrap();
        for library in ["my parts.mtl", "./my parts.mtl", "C:\\Users\\x\\my parts.mtl"] {
            let file = d.0.join("a.obj");
            let faces = "o a\nusemtl red paint\nf 1 2 3\no b\nf 1 2 3\nusemtl blue\nf 1 3 4\nusemtl gone\nf 5 6 7\n";
            std::fs::write(&file, format!("mtllib {library}\n{CUBE}{faces}")).unwrap();
            let m = load(&file, &|_| {}).unwrap();
            let [a, b] = [0, 1].map(|i| m.shells[i].1.as_ref().unwrap());
            assert_eq!((a.color, a.colors.is_some()), (Some([1.0, 0.0, 0.0]), false), "{library}");
            let c = b.colors.as_ref().unwrap();
            let of = |corner: usize| &c[b.indices[corner] as usize * 3..][..3];
            assert_eq!([of(0), of(3), of(6)], [&[255, 0, 0][..], &[0, 0, 128], &GREY]);
        }
    }

    #[test]
    fn colours_on_the_vertices() {
        let p = read("v 0 0 0 1 0 0\nv 1 0 0 0 1 0\nv 0 1 0 1.0\nf 1 2 3\n");
        assert_eq!(p.bodies[0].colors, [[Some([255, 0, 0]), Some([0, 255, 0]), None]]);
    }

    #[test]
    fn continued_lines_comments_and_other_statements() {
        let p = read("v 0 0 0\r\nv 1 0 0 # corner\r\nv 0 1 \\\r\n 0\r\ns off\r\nl 1 2\r\nf 1 2 \\\r\n 3\r\n");
        assert_eq!(p.bodies[0].tris, [[0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0]]);
    }

    #[test]
    fn errors_name_the_line() {
        let err = |t: &str| parse(t, &|_| None).unwrap_err();
        assert!(err("v 0 0 zero\n").contains("line 1: bad number `zero`"));
        assert!(err("v 0 0\n").contains("three coordinates"));
        assert!(err("v 0 0 0\nf 1 2 3\n").contains("line 2: face corner `2`"));
        assert!(err("v 0 0 0\nf 0 1 1\n").contains("`0`"));
        let d = Dir::new("empty");
        std::fs::write(d.0.join("a.obj"), CUBE).unwrap();
        assert!(load(&d.0.join("a.obj"), &|_| {}).err().unwrap().contains("no faces"));
    }

    /// What this viewer exports, it can open.
    #[test]
    fn reads_an_exported_obj() {
        use crate::mesh::{write_file, Format, Selection};
        let sample = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/data/hollow-box-and-rod.step");
        let m = crate::load_model(&sample, crate::step::Quality::Normal, &|_| {}).unwrap();
        let d = Dir::new("export");
        let file = d.0.join("out.obj");
        let written = write_file(&file, &m, &Selection::all(&m), Format::Obj, true).unwrap();
        let back = load(&file, &|_| {}).unwrap();
        let meshes: Vec<_> = back.shells.iter().map(|s| s.1.as_ref().unwrap()).collect();
        assert_eq!(back.tree.bodies.iter().map(|b| b.name.as_str()).collect::<Vec<_>>(), ["hollow box", "rod"]);
        assert_eq!(meshes.iter().map(|m| m.indices.len() / 3).sum::<usize>(), written.triangles);
        assert!((meshes[0].mass.volume.unwrap() - 23_000.0).abs() < 0.1);
        assert!(meshes.iter().all(|m| m.check.open == 0));
    }
}
