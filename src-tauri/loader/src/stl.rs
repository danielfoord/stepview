//! STL loading: binary or ASCII triangle soup.

use crate::step::graph::{BodyInstance, Node};
use crate::step::xform::Xform;
use crate::step::{Model, Progress};
use crate::weld::{self, Soup};
use std::path::Path;
use std::time::Instant;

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
    let soups: Vec<Soup> = solids.iter().map(|s| Soup { tris: &s.tris, colors: &[] }).collect();
    let shells = weld::meshes(&soups, progress);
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
        shells,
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::weld::tests::cube;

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
