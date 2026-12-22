//! STL loading: binary or ASCII triangle soup -> welded meshes with smooth
//! normals inside surfaces, hard normals and edge lines at creases.

use crate::step::graph::{BodyInstance, Node};
use crate::step::xform::Xform;
use crate::step::{Model, Progress, ShellMesh};
use rayon::prelude::*;
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Instant;

/// Faces meeting at more than this angle keep separate normals and get an edge line.
const CREASE_DEGREES: f32 = 30.0;

/// One `solid … endsolid` block (binary files have exactly one).
#[derive(Debug, Default)]
struct Solid {
    name: Option<String>,
    /// Triangle corners: x0 y0 z0 x1 y1 z1 x2 y2 z2.
    tris: Vec<[f32; 9]>,
}

#[derive(Debug, PartialEq, Eq)]
enum Encoding {
    Binary,
    Ascii,
}

#[derive(Debug)]
struct Parsed {
    encoding: Encoding,
    /// Printable text of a binary file's 80-byte header, if any.
    header: Option<String>,
    solids: Vec<Solid>,
}

pub fn load(path: &Path, progress: &(dyn Fn(Progress) + Sync)) -> Result<Model, String> {
    let t0 = Instant::now();
    progress(Progress::Reading);
    let bytes = std::fs::read(path).map_err(|e| format!("Could not read file: {e}"))?;
    progress(Progress::Parsing);
    let parsed = parse(&bytes)?;
    let parse_ms = t0.elapsed().as_millis();

    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "model".into());
    let solids: Vec<Solid> = parsed.solids.into_iter().filter(|s| !s.tris.is_empty()).collect();
    if solids.is_empty() {
        return Err("The STL file contains no triangles.".into());
    }

    let t1 = Instant::now();
    let total = solids.len();
    let done = AtomicUsize::new(0);
    progress(Progress::Meshing { done: 0, total });
    let meshes: Vec<Option<ShellMesh>> = solids
        .par_iter()
        .map(|s| {
            let m = build_mesh(&s.tris);
            progress(Progress::Meshing { done: done.fetch_add(1, Ordering::Relaxed) + 1, total });
            m
        })
        .collect();
    let mesh_ms = t1.elapsed().as_millis();

    let stem = path
        .file_stem()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "Solid".into());
    let bodies = solids
        .iter()
        .enumerate()
        .map(|(i, s)| {
            let id = i as u64 + 1;
            let name = match &s.name {
                Some(n) => n.clone(),
                None if total == 1 => stem.clone(),
                None => format!("Solid {}", i + 1),
            };
            BodyInstance { shell: id, body: id, name, xform: Xform::IDENTITY }
        })
        .collect();

    Ok(Model {
        format: "stl",
        file_name: file_name.clone(),
        units: None,
        schema: Some(match parsed.encoding {
            Encoding::Binary => "STL (binary)".into(),
            Encoding::Ascii => "STL (ASCII)".into(),
        }),
        originating_system: parsed.header,
        tree: Node { name: file_name, children: Vec::new(), bodies, product: None },
        shells: meshes.into_iter().enumerate().map(|(i, m)| (i as u64 + 1, m)).collect(),
        cavities: Vec::new(),
        meta: Default::default(),
        parse_ms,
        mesh_ms,
    })
}

// ------------------------------------------------------------------ parsing

fn parse(bytes: &[u8]) -> Result<Parsed, String> {
    // A binary file's size is fixed by its triangle count. Check that first:
    // some binary exporters also begin the header with "solid".
    let declared = (bytes.len() >= 84).then(|| u32::from_le_bytes(bytes[80..84].try_into().unwrap()) as u64);
    let binary_len = declared.map(|n| 84 + 50 * n);
    if binary_len == Some(bytes.len() as u64) {
        return parse_binary(bytes);
    }
    if looks_ascii(bytes) {
        return parse_ascii(bytes);
    }
    match binary_len {
        // Some writers append padding or metadata after the triangles.
        Some(len) if (bytes.len() as u64) > len => parse_binary(bytes),
        Some(len) => Err(format!(
            "Truncated binary STL: the header declares {} triangles ({len} bytes) but the file has {} bytes.",
            declared.unwrap_or(0),
            bytes.len()
        )),
        None => Err("Not an STL file (too short for binary STL, and no ASCII `solid` header).".into()),
    }
}

fn looks_ascii(bytes: &[u8]) -> bool {
    let head = &bytes[..bytes.len().min(1024)];
    let text = String::from_utf8_lossy(head).to_ascii_lowercase();
    let t = text.trim_start();
    t.starts_with("solid") && (t.contains("facet") || t.contains("endsolid") || bytes.len() < 1024)
}

fn parse_binary(bytes: &[u8]) -> Result<Parsed, String> {
    let n = u32::from_le_bytes(bytes[80..84].try_into().unwrap()) as usize;
    let f = |o: usize| f32::from_le_bytes(bytes[o..o + 4].try_into().unwrap());
    let tris = (0..n)
        .map(|i| {
            // 12 bytes of normal (ignored: recomputed from the winding), 3 corners, 2 attribute bytes.
            let o = 84 + 50 * i + 12;
            std::array::from_fn(|k| f(o + 4 * k))
        })
        .collect();
    Ok(Parsed {
        encoding: Encoding::Binary,
        header: header_text(&bytes[..80]),
        solids: vec![Solid { name: None, tris }],
    })
}

/// The header's text, when it is printable (it is often zeros or binary junk).
fn header_text(h: &[u8]) -> Option<String> {
    let end = h.iter().position(|&b| b == 0).unwrap_or(h.len());
    let s = std::str::from_utf8(&h[..end]).ok()?.trim();
    let printable = s.chars().all(|c| c.is_ascii_graphic() || c == ' ');
    (printable && !s.is_empty()).then(|| s.to_string())
}

fn parse_ascii(bytes: &[u8]) -> Result<Parsed, String> {
    let text = String::from_utf8_lossy(bytes);
    let mut tokens = text.split_ascii_whitespace().peekable();
    let mut solids: Vec<Solid> = Vec::new();
    let mut current: Option<Solid> = None;
    let mut corners: Vec<[f32; 3]> = Vec::new();

    let coord = |t: Option<&str>| -> Result<f32, String> {
        let t = t.ok_or("ASCII STL ends in the middle of a vertex.")?;
        t.parse::<f32>().map_err(|_| format!("ASCII STL has a bad vertex coordinate: `{t}`."))
    };

    while let Some(tok) = tokens.next() {
        match tok.to_ascii_lowercase().as_str() {
            "solid" => {
                if let Some(s) = current.take() {
                    solids.push(s); // missing `endsolid`
                }
                let mut name = Vec::new();
                while let Some(t) = tokens.peek() {
                    if t.eq_ignore_ascii_case("facet") || t.eq_ignore_ascii_case("endsolid") {
                        break;
                    }
                    name.push(tokens.next().unwrap());
                }
                let name = name.join(" ");
                current = Some(Solid { name: (!name.is_empty()).then_some(name), tris: Vec::new() });
            }
            "endsolid" => {
                // The rest of the line repeats the name; skip it up to the next keyword.
                while let Some(t) = tokens.peek() {
                    if t.eq_ignore_ascii_case("solid") {
                        break;
                    }
                    tokens.next();
                }
                if let Some(s) = current.take() {
                    solids.push(s);
                }
            }
            "outer" | "loop" => corners.clear(),
            "vertex" => {
                let p = [coord(tokens.next())?, coord(tokens.next())?, coord(tokens.next())?];
                corners.push(p);
            }
            "endloop" => {
                // Triangles normally; fan anything larger.
                let solid = current.get_or_insert_with(Solid::default);
                for i in 1..corners.len().saturating_sub(1) {
                    let (a, b, c) = (corners[0], corners[i], corners[i + 1]);
                    solid.tris.push([a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]]);
                }
                corners.clear();
            }
            // `facet normal nx ny nz`: the normal is recomputed, skip its numbers.
            "normal" => {
                for _ in 0..3 {
                    tokens.next();
                }
            }
            _ => {}
        }
    }
    if let Some(s) = current.take() {
        solids.push(s);
    }
    Ok(Parsed { encoding: Encoding::Ascii, header: None, solids })
}

// ------------------------------------------------------------------ meshing

type V3 = [f32; 3];

fn sub(a: V3, b: V3) -> V3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn cross(a: V3, b: V3) -> V3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
fn dot(a: V3, b: V3) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn normalize(a: V3) -> V3 {
    let l = dot(a, a).sqrt();
    if l > 0.0 {
        [a[0] / l, a[1] / l, a[2] / l]
    } else {
        a
    }
}

/// Welds corners into shared vertices, gives each corner the area-weighted
/// normal of the faces around it that are within the crease angle, and
/// collects crease, boundary and non-manifold edges as lines.
fn build_mesh(tris: &[[f32; 9]]) -> Option<ShellMesh> {
    let cos_crease = CREASE_DEGREES.to_radians().cos();

    // Weld identical positions (-0.0 and 0.0 count as the same).
    let key = |p: V3| p.map(|c| if c == 0.0 { 0u32 } else { c.to_bits() });
    let mut welded: Vec<V3> = Vec::new();
    let mut index_of: HashMap<[u32; 3], u32> = HashMap::new();
    let mut faces: Vec<[u32; 3]> = Vec::with_capacity(tris.len());
    let mut area_normals: Vec<V3> = Vec::with_capacity(tris.len());
    for t in tris {
        if !t.iter().all(|c| c.is_finite()) {
            continue;
        }
        let corners = [[t[0], t[1], t[2]], [t[3], t[4], t[5]], [t[6], t[7], t[8]]];
        let ids = corners.map(|p| {
            *index_of.entry(key(p)).or_insert_with(|| {
                welded.push(p);
                welded.len() as u32 - 1
            })
        });
        if ids[0] == ids[1] || ids[1] == ids[2] || ids[0] == ids[2] {
            continue;
        }
        let n = cross(sub(corners[1], corners[0]), sub(corners[2], corners[0]));
        if dot(n, n) == 0.0 {
            continue; // zero area
        }
        faces.push(ids);
        area_normals.push(n);
    }
    if faces.is_empty() {
        return None;
    }
    let unit: Vec<V3> = area_normals.iter().map(|&n| normalize(n)).collect();

    // Faces around each welded vertex (CSR).
    let mut start = vec![0u32; welded.len() + 1];
    for f in &faces {
        for &v in f {
            start[v as usize + 1] += 1;
        }
    }
    for i in 0..welded.len() {
        start[i + 1] += start[i];
    }
    let mut fill = start.clone();
    let mut around = vec![0u32; faces.len() * 3];
    for (fi, f) in faces.iter().enumerate() {
        for &v in f {
            around[fill[v as usize] as usize] = fi as u32;
            fill[v as usize] += 1;
        }
    }

    // Output vertices: one per (welded position, smoothed normal).
    let mut out = ShellMesh::default();
    let mut vertex_of: HashMap<(u32, [u32; 3]), u32> = HashMap::new();
    for (fi, f) in faces.iter().enumerate() {
        for &v in f {
            let mut n = [0.0f32; 3];
            for &g in &around[start[v as usize] as usize..start[v as usize + 1] as usize] {
                if dot(unit[fi], unit[g as usize]) >= cos_crease {
                    let a = area_normals[g as usize];
                    n = [n[0] + a[0], n[1] + a[1], n[2] + a[2]];
                }
            }
            let n = normalize(n);
            let id = *vertex_of.entry((v, n.map(f32::to_bits))).or_insert_with(|| {
                out.positions.extend_from_slice(&welded[v as usize]);
                out.normals.extend_from_slice(&n);
                (out.positions.len() / 3 - 1) as u32
            });
            out.indices.push(id);
        }
    }

    // Edges: boundary (1 face), non-manifold (3+) or sharper than the crease.
    let mut edge_faces: HashMap<(u32, u32), (u32, u32, u32)> = HashMap::new(); // first, second, count
    for (fi, f) in faces.iter().enumerate() {
        for k in 0..3 {
            let (a, b) = (f[k], f[(k + 1) % 3]);
            let e = edge_faces.entry((a.min(b), a.max(b))).or_insert((fi as u32, u32::MAX, 0));
            if e.2 == 1 {
                e.1 = fi as u32;
            }
            e.2 += 1;
        }
    }
    let mut edges: Vec<_> = edge_faces
        .into_iter()
        .filter(|&(_, (f1, f2, count))| {
            count != 2 || dot(unit[f1 as usize], unit[f2 as usize]) < cos_crease
        })
        .map(|(e, _)| e)
        .collect();
    edges.sort_unstable(); // deterministic output
    for (a, b) in edges {
        out.edges.extend_from_slice(&welded[a as usize]);
        out.edges.extend_from_slice(&welded[b as usize]);
    }

    let mut min = [f32::INFINITY; 3];
    let mut max = [f32::NEG_INFINITY; 3];
    for p in &welded {
        for k in 0..3 {
            min[k] = min[k].min(p[k]);
            max[k] = max[k].max(p[k]);
        }
    }
    out.bbox = [min[0], min[1], min[2], max[0], max[1], max[2]];
    (out.mass, out.check) = crate::mass::inspect(&out.positions, &out.indices);
    out.check.dropped = tris.len() - faces.len();
    out.mass.exact = true; // an STL is its triangles
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A unit cube as 12 outward-facing triangles.
    fn cube() -> Vec<[f32; 9]> {
        let v = |i: usize| [(i & 1) as f32, ((i >> 1) & 1) as f32, ((i >> 2) & 1) as f32];
        let quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
        let mut tris = Vec::new();
        for q in quads {
            for (a, b, c) in [(q[0], q[1], q[2]), (q[0], q[2], q[3])] {
                let (a, b, c) = (v(a), v(b), v(c));
                tris.push([a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]]);
            }
        }
        tris
    }

    fn binary(header: &[u8], tris: &[[f32; 9]]) -> Vec<u8> {
        let mut b = vec![0u8; 80];
        b[..header.len()].copy_from_slice(header);
        b.extend_from_slice(&(tris.len() as u32).to_le_bytes());
        for t in tris {
            b.extend_from_slice(&[0u8; 12]);
            for c in t {
                b.extend_from_slice(&c.to_le_bytes());
            }
            b.extend_from_slice(&[0u8; 2]);
        }
        b
    }

    fn ascii(solids: &[(&str, &[[f32; 9]])]) -> String {
        let mut s = String::new();
        for (name, tris) in solids {
            s += &format!("solid {name}\n");
            for t in *tris {
                s += "  facet normal 0 0 0\n    outer loop\n";
                for k in 0..3 {
                    s += &format!("      vertex {:e} {} {}\n", t[3 * k], t[3 * k + 1], t[3 * k + 2]);
                }
                s += "    endloop\n  endfacet\n";
            }
            s += &format!("endsolid {name}\n");
        }
        s
    }

    #[test]
    fn cube_welds_and_keeps_hard_edges() {
        let m = build_mesh(&cube()).unwrap();
        assert_eq!(m.indices.len(), 36);
        // 8 corners x 3 faces meeting at 90 degrees = 24 vertices with flat normals.
        assert_eq!(m.positions.len() / 3, 24);
        // The 12 cube edges are creases; the 6 face diagonals are not.
        assert_eq!(m.edges.len() / 6, 12);
        assert_eq!(m.bbox, [0.0, 0.0, 0.0, 1.0, 1.0, 1.0]);
        assert_eq!((m.mass.volume, m.mass.area), (Some(1.0), 6.0));
    }

    #[test]
    fn normals_point_outwards_and_are_unit() {
        let m = build_mesh(&cube()).unwrap();
        for (p, n) in m.positions.chunks(3).zip(m.normals.chunks(3)) {
            let len = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
            assert!((len - 1.0).abs() < 1e-5);
            let out = [p[0] - 0.5, p[1] - 0.5, p[2] - 0.5];
            assert!(out[0] * n[0] + out[1] * n[1] + out[2] * n[2] > 0.0, "normal {n:?} at {p:?}");
        }
    }

    #[test]
    fn gentle_curve_is_smooth() {
        // Two triangles folded by about 10 degrees along their shared diagonal:
        // the diagonal's vertices are shared and it draws no line.
        let h = 0.12; // normal (-h, -h, 1): atan(h * sqrt 2) = 9.6 degrees from +z
        let tris = [
            [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0],
            [1.0, 0.0, 0.0, 1.0, 1.0, h, 0.0, 1.0, 0.0],
        ];
        let m = build_mesh(&tris).unwrap();
        assert_eq!(m.positions.len() / 3, 4);
        // Only the 4 boundary edges remain.
        assert_eq!(m.edges.len() / 6, 4);
    }

    #[test]
    fn skips_degenerate_and_non_finite_triangles() {
        let mut tris = cube();
        tris.push([0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0]); // repeated corner
        tris.push([0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 2.0, 2.0, 2.0]); // collinear
        tris.push([f32::NAN, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0]);
        let m = build_mesh(&tris).unwrap();
        assert_eq!((m.indices.len(), m.check.dropped, m.check.open), (36, 3, 0));
        assert!(build_mesh(&tris[12..]).is_none());
    }

    #[test]
    fn parses_binary() {
        let p = parse(&binary(b"Exported from TestCAD", &cube())).unwrap();
        assert_eq!(p.encoding, Encoding::Binary);
        assert_eq!(p.header.as_deref(), Some("Exported from TestCAD"));
        assert_eq!(p.solids.len(), 1);
        assert_eq!(p.solids[0].tris, cube());
    }

    #[test]
    fn binary_whose_header_starts_with_solid_is_still_binary() {
        let p = parse(&binary(b"solid facet endsolid", &cube())).unwrap();
        assert_eq!(p.encoding, Encoding::Binary);
        assert_eq!(p.solids[0].tris.len(), 12);
    }

    #[test]
    fn binary_header_junk_is_dropped() {
        let p = parse(&binary(&[0xff, 0x01, 0x80], &cube())).unwrap();
        assert_eq!(p.header, None);
    }

    #[test]
    fn binary_with_trailing_bytes_is_accepted() {
        let mut b = binary(b"", &cube());
        b.extend_from_slice(b"trailing metadata");
        assert_eq!(parse(&b).unwrap().solids[0].tris.len(), 12);
    }

    #[test]
    fn truncated_binary_is_an_error() {
        let b = binary(b"", &cube());
        let err = parse(&b[..b.len() - 10]).unwrap_err();
        assert!(err.contains("Truncated"), "{err}");
    }

    #[test]
    fn parses_ascii_with_several_solids() {
        let c = cube();
        let text = ascii(&[("left part", &c[..6]), ("right", &c[6..])]);
        let p = parse(text.as_bytes()).unwrap();
        assert_eq!(p.encoding, Encoding::Ascii);
        let names: Vec<_> = p.solids.iter().map(|s| s.name.as_deref()).collect();
        assert_eq!(names, [Some("left part"), Some("right")]);
        assert_eq!(p.solids[0].tris, c[..6]);
        assert_eq!(p.solids[1].tris, c[6..]);
    }

    #[test]
    fn ascii_tolerates_missing_endsolid_and_upper_case() {
        let text = ascii(&[("a", &cube())]).to_uppercase().replace("ENDSOLID A\n", "");
        let p = parse(text.as_bytes()).unwrap();
        assert_eq!(p.solids.len(), 1);
        assert_eq!(p.solids[0].tris.len(), 12);
    }

    #[test]
    fn ascii_bad_number_is_an_error() {
        let text = "solid x\nfacet normal 0 0 1\nouter loop\nvertex 0 0 zero\n";
        assert!(parse(text.as_bytes()).unwrap_err().contains("zero"));
    }

    #[test]
    fn not_stl_is_an_error() {
        assert!(parse(b"hello").is_err());
    }

    #[test]
    fn load_builds_one_body_per_solid() {
        let dir = std::env::temp_dir().join(format!("stepview-stl-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let c = cube();
        let path = dir.join("two.stl");
        std::fs::write(&path, ascii(&[("left", &c[..6]), ("right", &c[6..])])).unwrap();
        let m = load(&path, &|_| {}).unwrap();
        let names: Vec<_> = m.tree.bodies.iter().map(|b| b.name.as_str()).collect();
        assert_eq!(names, ["left", "right"]);
        assert_eq!(m.shells.len(), 2);
        assert_eq!(m.schema.as_deref(), Some("STL (ASCII)"));

        let path = dir.join("cube.stl");
        std::fs::write(&path, binary(b"", &c)).unwrap();
        let m = load(&path, &|_| {}).unwrap();
        assert_eq!(m.tree.bodies[0].name, "cube");
        assert_eq!(m.format, "stl");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
