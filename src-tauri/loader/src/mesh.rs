//! Writing (part of) a model as a mesh file: STL, OBJ or GLB.
//!
//! STL and OBJ have no units, and the programs that read them take millimetres,
//! so lengths are converted to millimetres. GLB is in metres with +Y up, as
//! glTF requires.

use crate::mass;
use crate::step::graph::Node;
use crate::step::xform::Xform;
use crate::step::{Model, ShellMesh};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::File;
use std::io::{self, BufWriter, Seek, SeekFrom, Write};
use std::path::Path;
use std::rc::Rc;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    Stl,
    Obj,
    Glb,
}

impl Format {
    pub fn extension(self) -> &'static str {
        match self {
            Format::Stl => "stl",
            Format::Obj => "obj",
            Format::Glb => "glb",
        }
    }
}

/// What to write. Bodies are numbered as in [`Node::for_each_body`].
pub struct Selection {
    pub bodies: HashSet<usize>,
    /// How many bodies the model has, to notice that the file is another one now.
    pub total: usize,
}

impl Selection {
    pub fn all(model: &Model) -> Self {
        let mut total = 0;
        model.tree.for_each_body(&mut |_| total += 1);
        Selection { bodies: (0..total).collect(), total }
    }
}

#[derive(Debug, Default, PartialEq, Serialize)]
pub struct Written {
    pub parts: usize,
    pub triangles: usize,
    /// Bodies left out because they could not be tessellated.
    pub missing: usize,
}

type Rgb8 = [u8; 3];
const GREY: Rgb8 = [184, 189, 199];

/// A solid with its cavities, or a body on its own.
struct Part<'a> {
    name: &'a str,
    xform: Xform,
    shells: Vec<Shell<'a>>,
}

struct Shell<'a> {
    id: u64,
    mesh: &'a ShellMesh,
    /// The mesh's, without hairline gaps between its faces.
    positions: Rc<Vec<f32>>,
    /// Its triangles face the wrong way.
    flip: bool,
}

/// Writes the selected bodies to `path`, which is replaced only once all is written.
/// `separate` keeps the parts apart instead of merging them into one mesh.
pub fn write_file(path: &Path, model: &Model, selection: &Selection, format: Format, separate: bool) -> Result<Written, String> {
    let (parts, missing) = parts(model, selection)?;
    if parts.is_empty() {
        return Err("There is nothing to export: none of these parts has a mesh.".into());
    }
    let mut name = std::ffi::OsString::from(".");
    name.push(path.file_name().unwrap_or_default());
    name.push(".partial");
    let partial = path.with_file_name(name);
    let write = || -> io::Result<usize> {
        let mut out = BufWriter::new(File::create(&partial)?);
        let triangles = match format {
            Format::Stl if separate => write_stl_text(&mut out, &parts, to_mm(model))?,
            Format::Stl => write_stl(&mut out, &parts, to_mm(model))?,
            Format::Obj => write_obj(&mut out, &parts, to_mm(model), (!separate).then_some(&model.file_name))?,
            Format::Glb => write_glb(&mut out, &parts, to_mm(model) / 1000.0, separate, &model.file_name)?,
        };
        out.into_inner().map_err(|e| e.into_error())?.sync_all()?;
        std::fs::rename(&partial, path)?;
        Ok(triangles)
    };
    match write() {
        Ok(triangles) => Ok(Written { parts: parts.len(), triangles, missing }),
        Err(e) => {
            let _ = std::fs::remove_file(&partial);
            Err(format!("Could not write {}: {e}", path.display()))
        }
    }
}

/// Millimetres per unit of the model; 1 if its unit is unknown.
fn to_mm(model: &Model) -> f64 {
    match model.units.as_deref().unwrap_or("") {
        "nm" => 1e-6,
        "µm" => 1e-3,
        "cm" | "centimetre" | "centimeter" => 10.0,
        "dm" => 100.0,
        "m" | "metre" | "meter" => 1000.0,
        "km" => 1e6,
        "in" => 25.4,
        "ft" => 304.8,
        _ => 1.0,
    }
}

/// The selected bodies as parts, and how many of them have no mesh.
fn parts<'a>(model: &'a Model, selection: &Selection) -> Result<(Vec<Part<'a>>, usize), String> {
    let mut total = 0;
    model.tree.for_each_body(&mut |_| total += 1);
    if total != selection.total {
        return Err("The file has changed on disk since it was opened. Reload it, then export again.".into());
    }
    let meshes: HashMap<u64, &ShellMesh> = model.shells.iter().filter_map(|(id, m)| Some((*id, m.as_ref()?))).collect();
    let cavities: HashSet<u64> = model.cavities.iter().flat_map(|(_, voids)| voids).copied().collect();
    let voids: HashMap<u64, &Vec<u64>> = model.cavities.iter().map(|(outer, voids)| (*outer, voids)).collect();
    // The triangles of a mesh file are kept as they are.
    let orient = model.format == "step";

    let mut closed: HashMap<u64, Rc<Vec<f32>>> = HashMap::new();
    let mut shell = |id: u64, mesh: &'a ShellMesh, void: bool| {
        let positions = closed.entry(id).or_insert_with(|| {
            Rc::new(if orient { mass::close_seams(&mesh.positions, &mesh.indices) } else { mesh.positions.clone() })
        });
        Shell { id, mesh, positions: positions.clone(), flip: orient && faces(mesh, void) }
    };

    let mut parts = Vec::new();
    let mut missing = 0;
    let mut first = 0;
    for_each_node(&model.tree, &mut |node| {
        let chosen: Vec<_> = node.bodies.iter().enumerate().filter(|(i, _)| selection.bodies.contains(&(first + i))).map(|(_, b)| b).collect();
        first += node.bodies.len();
        // Without its cavities a solid would be another shape, so they always go with it.
        let with_solid: HashSet<u64> = chosen.iter().filter_map(|b| voids.get(&b.shell)).flat_map(|v| v.iter().copied()).collect();
        for body in chosen {
            if cavities.contains(&body.shell) && with_solid.contains(&body.shell) {
                continue;
            }
            let Some(&mesh) = meshes.get(&body.shell) else {
                missing += 1;
                continue;
            };
            let mut shells = vec![shell(body.shell, mesh, false)];
            for id in voids.get(&body.shell).into_iter().flat_map(|v| v.iter()) {
                match meshes.get(id) {
                    Some(&mesh) => shells.push(shell(*id, mesh, true)),
                    None => missing += 1,
                }
            }
            parts.push(Part { name: &body.name, xform: body.xform, shells });
        }
    });
    Ok((parts, missing))
}

fn for_each_node<'a>(node: &'a Node, f: &mut impl FnMut(&'a Node)) {
    f(node);
    for c in &node.children {
        for_each_node(c, f);
    }
}

/// Whether a closed mesh faces outwards (or inwards). Neither, if it is open.
fn faces(mesh: &ShellMesh, outwards: bool) -> bool {
    if mesh.mass.open_edges + mesh.mass.flipped_edges > 0 {
        return false;
    }
    let p = |i: u32| [0, 1, 2].map(|k| mesh.positions[i as usize * 3 + k] as f64 - mesh.bbox[k] as f64);
    let volume: f64 = mesh
        .indices
        .chunks_exact(3)
        .map(|t| {
            let (a, b, c) = (p(t[0]), p(t[1]), p(t[2]));
            a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])
        })
        .sum();
    if outwards { volume > 0.0 } else { volume < 0.0 }
}

fn scaled(s: f64) -> Xform {
    let mut x = Xform::IDENTITY;
    (0..3).for_each(|i| x.m[i][i] = s);
    x
}

fn mirrors(x: &Xform) -> bool {
    let m = &x.m;
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
        + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
        < 0.0
}

/// A shell's vertices, moved to where they are placed.
struct Placed {
    positions: Vec<[f32; 3]>,
    normals: Vec<[f32; 3]>,
    /// Facing out, and without those that collapsed to a line.
    triangles: Vec<[u32; 3]>,
}

fn place(shell: &Shell, x: &Xform) -> Placed {
    let three = |v: &[f32]| [v[0] as f64, v[1] as f64, v[2] as f64];
    let positions: Vec<[f32; 3]> =
        // Adding 0.0 turns -0.0 into 0.0, so that equal points are written equal.
        shell.positions.chunks_exact(3).map(|p| x.apply(three(p)).map(|c| c as f32 + 0.0)).collect();
    // Normals go with the inverse transpose; for a mirror that keeps them facing out.
    let inverse = x.inverse().m;
    let sign = if shell.flip { -1.0 } else { 1.0 };
    let normals = shell
        .mesh
        .normals
        .chunks_exact(3)
        .map(|n| {
            let n = three(n);
            let r = [0, 1, 2].map(|c| sign * (inverse[0][c] * n[0] + inverse[1][c] * n[1] + inverse[2][c] * n[2]));
            let len = (r[0] * r[0] + r[1] * r[1] + r[2] * r[2]).sqrt();
            if len > 0.0 { r.map(|c| (c / len) as f32 + 0.0) } else { [0.0, 0.0, 1.0] }
        })
        .collect();
    let turn = shell.flip != mirrors(x);
    let at = |i: u32| positions[i as usize];
    let triangles = shell
        .mesh
        .indices
        .chunks_exact(3)
        .map(|t| if turn { [t[0], t[2], t[1]] } else { [t[0], t[1], t[2]] })
        .filter(|t| at(t[0]) != at(t[1]) && at(t[1]) != at(t[2]) && at(t[0]) != at(t[2]))
        .collect();
    Placed { positions, normals, triangles }
}

impl Shell<'_> {
    fn has_colour(&self) -> bool {
        self.mesh.color.is_some() || self.mesh.colors.is_some()
    }

    fn colour(&self, vertex: u32) -> Rgb8 {
        match (&self.mesh.colors, self.mesh.color) {
            (Some(c), _) => std::array::from_fn(|k| c[vertex as usize * 3 + k]),
            (None, Some(c)) => c.map(|v| (v * 255.0).round() as u8),
            _ => GREY,
        }
    }
}

/// A name on one line.
fn one_line(name: &str) -> String {
    name.split(|c: char| c.is_whitespace() || c.is_control()).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ")
}

// --------------------------------------------------------------------- STL

fn facet_normal([a, b, c]: [[f32; 3]; 3]) -> [f32; 3] {
    let sub = |p: [f32; 3], q: [f32; 3]| [0, 1, 2].map(|k| p[k] as f64 - q[k] as f64);
    let (u, v) = (sub(b, a), sub(c, a));
    let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    let len = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
    if len > 0.0 { n.map(|c| (c / len) as f32) } else { [0.0; 3] }
}

/// Calls `f` with the corners of each triangle of a part; returns how many there were.
fn facets(part: &Part, scale: f64, mut f: impl FnMut([[f32; 3]; 3]) -> io::Result<()>) -> io::Result<usize> {
    let x = scaled(scale).mul(&part.xform);
    let mut count = 0;
    for shell in &part.shells {
        let placed = place(shell, &x);
        for t in &placed.triangles {
            f(t.map(|i| placed.positions[i as usize]))?;
        }
        count += placed.triangles.len();
    }
    Ok(count)
}

fn write_stl(out: &mut (impl Write + Seek), parts: &[Part], scale: f64) -> io::Result<usize> {
    // Must not begin with "solid", which marks a text file.
    let mut header = [b' '; 80];
    let text = b"Exported by StepView, units: mm";
    header[..text.len()].copy_from_slice(text);
    out.write_all(&header)?;
    out.write_all(&[0; 4])?;
    let mut count = 0;
    for part in parts {
        count += facets(part, scale, |t| {
            let mut record = [0u8; 50]; // the last two bytes are unused
            let numbers = facet_normal(t).into_iter().chain(t.into_iter().flatten());
            for (bytes, n) in record.chunks_exact_mut(4).zip(numbers) {
                bytes.copy_from_slice(&n.to_le_bytes());
            }
            out.write_all(&record)
        })?;
    }
    let n = u32::try_from(count).map_err(|_| io::Error::other("too many triangles for an STL file"))?;
    out.seek(SeekFrom::Start(80))?;
    out.write_all(&n.to_le_bytes())?;
    Ok(count)
}

/// Text, because a binary STL file can't hold more than one solid.
fn write_stl_text(out: &mut impl Write, parts: &[Part], scale: f64) -> io::Result<usize> {
    let mut count = 0;
    for part in parts {
        writeln!(out, "solid {}", one_line(part.name))?;
        count += facets(part, scale, |t| {
            let [x, y, z] = facet_normal(t);
            writeln!(out, "facet normal {x:e} {y:e} {z:e}\nouter loop")?;
            for [x, y, z] in t {
                writeln!(out, "vertex {x:e} {y:e} {z:e}")?;
            }
            writeln!(out, "endloop\nendfacet")
        })?;
        writeln!(out, "endsolid")?;
    }
    Ok(count)
}

// --------------------------------------------------------------------- OBJ

/// `merged` is the name of the single object to write, or `None` for one per part.
/// Colours go on the vertices, which most programs read, to keep it to one file.
fn write_obj(out: &mut impl Write, parts: &[Part], scale: f64, merged: Option<&String>) -> io::Result<usize> {
    writeln!(out, "# Exported by StepView, units: mm")?;
    if let Some(name) = merged {
        writeln!(out, "o {}", one_line(name))?;
    }
    let coloured = parts.iter().flat_map(|p| &p.shells).any(Shell::has_colour);
    let (mut count, mut points, mut normals) = (0, 0usize, 0usize);
    for part in parts {
        if merged.is_none() {
            writeln!(out, "o {}", one_line(part.name))?;
        }
        let x = scaled(scale).mul(&part.xform);
        for shell in &part.shells {
            let placed = place(shell, &x);
            // Faces have their own copies of the points they share. Written once,
            // they keep the faces connected, so that a solid reads as closed.
            let mut ids: HashMap<([u32; 3], Rgb8), usize> = HashMap::new();
            let mut point_of = Vec::with_capacity(placed.positions.len());
            for (i, p) in placed.positions.iter().enumerate() {
                let colour = if coloured { shell.colour(i as u32) } else { GREY };
                let next = points + ids.len() + 1;
                let id = *ids.entry((p.map(f32::to_bits), colour)).or_insert(next);
                point_of.push(id);
                if id == next {
                    write!(out, "v {} {} {}", p[0], p[1], p[2])?;
                    if coloured {
                        let [r, g, b] = colour.map(|c| c as f32 / 255.0);
                        write!(out, " {r:.4} {g:.4} {b:.4}")?;
                    }
                    writeln!(out)?;
                }
            }
            for n in &placed.normals {
                writeln!(out, "vn {:.4} {:.4} {:.4}", n[0], n[1], n[2])?;
            }
            for t in &placed.triangles {
                let [a, b, c] = t.map(|i| (point_of[i as usize], normals + i as usize + 1));
                writeln!(out, "f {}//{} {}//{} {}//{}", a.0, a.1, b.0, b.1, c.0, c.1)?;
            }
            points += ids.len();
            normals += placed.normals.len();
            count += placed.triangles.len();
        }
    }
    Ok(count)
}

// --------------------------------------------------------------------- GLB

/// The parts of a glTF document, filled in as meshes are added.
#[derive(Default)]
struct Gltf {
    bin: Vec<u8>,
    views: Vec<serde_json::Value>,
    accessors: Vec<serde_json::Value>,
    meshes: Vec<serde_json::Value>,
    materials: Vec<serde_json::Value>,
    material_of: HashMap<Rgb8, usize>,
}

impl Gltf {
    fn view(&mut self, bytes: impl Iterator<Item = [u8; 4]>, target: u32) -> usize {
        let start = self.bin.len();
        bytes.for_each(|b| self.bin.extend(b));
        self.views.push(json!({ "buffer": 0, "byteOffset": start, "byteLength": self.bin.len() - start, "target": target }));
        self.views.len() - 1
    }

    fn vectors(&mut self, v: &[[f32; 3]], bounds: bool) -> usize {
        let view = self.view(v.iter().flatten().map(|c| c.to_le_bytes()), 34962);
        let mut accessor = json!({ "bufferView": view, "componentType": 5126, "count": v.len(), "type": "VEC3" });
        if bounds {
            accessor["min"] = json!([0, 1, 2].map(|k| v.iter().map(|p| p[k]).fold(f32::INFINITY, f32::min)));
            accessor["max"] = json!([0, 1, 2].map(|k| v.iter().map(|p| p[k]).fold(f32::NEG_INFINITY, f32::max)));
        }
        self.accessors.push(accessor);
        self.accessors.len() - 1
    }

    fn material(&mut self, colour: Rgb8) -> usize {
        *self.material_of.entry(colour).or_insert_with(|| {
            let [r, g, b] = colour.map(|c| {
                let c = c as f64 / 255.0;
                if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
            });
            self.materials.push(json!({
                "name": format!("#{:02x}{:02x}{:02x}", colour[0], colour[1], colour[2]),
                "pbrMetallicRoughness": { "baseColorFactor": [r, g, b, 1.0], "metallicFactor": 0.0, "roughnessFactor": 0.6 },
                "doubleSided": true,
            }));
            self.materials.len() - 1
        })
    }

    /// Adds one mesh made of these shells, with a primitive for each colour.
    /// Returns its index and its number of triangles.
    fn mesh<'a>(&mut self, name: &str, shells: impl Iterator<Item = (&'a Shell<'a>, Xform)>) -> (usize, usize) {
        let (mut positions, mut normals) = (Vec::new(), Vec::new());
        let mut by_colour: BTreeMap<Rgb8, Vec<u32>> = BTreeMap::new();
        for (shell, x) in shells {
            let placed = place(shell, &x);
            let first = positions.len() as u32;
            for t in &placed.triangles {
                by_colour.entry(shell.colour(t[0])).or_default().extend(t.map(|i| first + i));
            }
            positions.extend(placed.positions);
            normals.extend(placed.normals);
        }
        let position = self.vectors(&positions, true);
        let normal = self.vectors(&normals, false);
        let mut primitives = Vec::new();
        let mut triangles = 0;
        for (colour, indices) in by_colour {
            triangles += indices.len() / 3;
            let view = self.view(indices.iter().map(|i| i.to_le_bytes()), 34963);
            self.accessors.push(json!({ "bufferView": view, "componentType": 5125, "count": indices.len(), "type": "SCALAR" }));
            primitives.push(json!({
                "attributes": { "POSITION": position, "NORMAL": normal },
                "indices": self.accessors.len() - 1,
                "material": self.material(colour),
            }));
        }
        self.meshes.push(json!({ "name": name, "primitives": primitives }));
        (self.meshes.len() - 1, triangles)
    }
}

fn write_glb(out: &mut impl Write, parts: &[Part], scale: f64, separate: bool, name: &str) -> io::Result<usize> {
    let mut g = Gltf::default();
    // The first node holds the rest: it turns Z up to Y up and scales to metres.
    let s = scale;
    let mut nodes = vec![json!({ "name": name, "matrix": [s, 0.0, 0.0, 0.0, 0.0, 0.0, -s, 0.0, 0.0, s, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0] })];
    let mut count = 0;
    if separate {
        // Repeated parts share their mesh.
        let mut made: HashMap<Vec<(u64, bool)>, (usize, usize)> = HashMap::new();
        for part in parts {
            let key = part.shells.iter().map(|s| (s.id, s.flip)).collect();
            let (mesh, triangles) =
                *made.entry(key).or_insert_with(|| g.mesh(part.name, part.shells.iter().map(|s| (s, Xform::IDENTITY))));
            nodes.push(json!({ "name": part.name, "mesh": mesh, "matrix": part.xform.to_column_major() }));
            count += triangles;
        }
    } else {
        let (mesh, triangles) = g.mesh(name, parts.iter().flat_map(|p| p.shells.iter().map(|s| (s, p.xform))));
        nodes.push(json!({ "name": name, "mesh": mesh }));
        count = triangles;
    }
    nodes[0]["children"] = json!((1..nodes.len()).collect::<Vec<_>>());

    let mut text = serde_json::to_vec(&json!({
        "asset": { "version": "2.0", "generator": "StepView" },
        "scene": 0,
        "scenes": [{ "nodes": [0] }],
        "nodes": nodes,
        "meshes": g.meshes,
        "materials": g.materials,
        "accessors": g.accessors,
        "bufferViews": g.views,
        "buffers": [{ "byteLength": g.bin.len() }],
    }))?;
    text.resize(text.len().next_multiple_of(4), b' ');
    let total = u32::try_from(12 + 8 + text.len() + 8 + g.bin.len()).map_err(|_| io::Error::other("too large for a GLB file (4 GB)"))?;
    out.write_all(b"glTF")?;
    out.write_all(&2u32.to_le_bytes())?;
    out.write_all(&total.to_le_bytes())?;
    out.write_all(&(text.len() as u32).to_le_bytes())?;
    out.write_all(b"JSON")?;
    out.write_all(&text)?;
    out.write_all(&(g.bin.len() as u32).to_le_bytes())?;
    out.write_all(b"BIN\0")?;
    out.write_all(&g.bin)?;
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::step::Quality;
    use crate::load_model;
    use std::path::PathBuf;

    /// A 20 x 30 x 40 box with a 10 x 10 x 10 cavity, and a rod of radius 5 and
    /// length 10 whose base is centred on (50, 0, 0). Millimetres.
    fn sample() -> Model {
        let file = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/data/hollow-box-and-rod.step");
        load_model(&file, Quality::Normal, &|_| {}).unwrap()
    }

    struct Dir(PathBuf);
    impl Dir {
        fn new(name: &str) -> Self {
            let d = std::env::temp_dir().join(format!("stepview-mesh-{name}-{}", std::process::id()));
            std::fs::create_dir_all(&d).unwrap();
            Dir(d)
        }
    }
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn triangles(m: &Model) -> usize {
        let count: HashMap<u64, usize> = m.shells.iter().map(|(id, s)| (*id, s.as_ref().map_or(0, |s| s.indices.len() / 3))).collect();
        let mut n = 0;
        m.tree.for_each_body(&mut |b| n += count[&b.shell]);
        n
    }

    fn bounds(points: impl Iterator<Item = [f64; 3]>) -> [[f64; 3]; 2] {
        points.fold([[f64::INFINITY; 3], [f64::NEG_INFINITY; 3]], |[lo, hi], p| {
            [[0, 1, 2].map(|k| lo[k].min(p[k])), [0, 1, 2].map(|k| hi[k].max(p[k]))]
        })
    }

    fn placed_bounds(m: &Model) -> [[f64; 3]; 2] {
        let mut points = Vec::new();
        m.tree.for_each_body(&mut |b| {
            let shell = m.shells.iter().find(|(id, _)| *id == b.shell).unwrap().1.as_ref().unwrap();
            points.extend(shell.positions.chunks_exact(3).map(|p| b.xform.apply([p[0] as f64, p[1] as f64, p[2] as f64])));
        });
        bounds(points.into_iter())
    }

    #[track_caller]
    fn assert_near(a: [[f64; 3]; 2], b: [[f64; 3]; 2]) {
        let close = a.iter().flatten().zip(b.iter().flatten()).all(|(x, y)| (x - y).abs() < 1e-4);
        assert!(close, "{a:?} is not {b:?}");
    }

    /// Signed: positive if the triangles face out.
    fn volume(tris: &[[[f64; 3]; 3]]) -> f64 {
        tris.iter()
            .map(|[a, b, c]| {
                (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6.0
            })
            .sum()
    }

    fn stl_triangles(path: &Path) -> Vec<[[f64; 3]; 3]> {
        let b = std::fs::read(path).unwrap();
        assert_eq!((b.len() - 84) % 50, 0);
        b[84..]
            .chunks_exact(50)
            .map(|r| {
                let f = |i: usize| f32::from_le_bytes(r[4 * i..4 * i + 4].try_into().unwrap()) as f64;
                let t = [[f(3), f(4), f(5)], [f(6), f(7), f(8)], [f(9), f(10), f(11)]];
                let n = facet_normal(t.map(|p| p.map(|c| c as f32)));
                assert_eq!([f(0) as f32, f(1) as f32, f(2) as f32], n);
                t
            })
            .collect()
    }

    const ROD: f64 = std::f64::consts::PI * 250.0;

    #[test]
    fn stl_loads_again_with_the_same_triangles_and_size() {
        let (d, m) = (Dir::new("stl"), sample());
        let file = d.0.join("all.stl");
        let w = write_file(&file, &m, &Selection::all(&m), Format::Stl, false).unwrap();
        // The cavity belongs to the box.
        assert_eq!(w, Written { parts: 2, triangles: triangles(&m), missing: 0 });
        let back = load_model(&file, Quality::Normal, &|_| {}).unwrap();
        assert_eq!((back.tree.bodies.len(), triangles(&back)), (1, w.triangles));
        assert_near(placed_bounds(&back), placed_bounds(&m));
        // Closed, with the cavity facing in: 24000 - 1000, and the rod.
        let v = volume(&stl_triangles(&file));
        assert!((v - 23000.0 - ROD).abs() < 0.01 * ROD, "{v}");
        assert!(back.shells[0].1.as_ref().unwrap().mass.volume.is_some());
        assert_eq!(std::fs::read_dir(&d.0).unwrap().count(), 1, "no partial file is left");
    }

    #[test]
    fn separate_stl_has_a_named_solid_for_each_part() {
        let (d, m) = (Dir::new("solids"), sample());
        let file = d.0.join("parts.stl");
        let w = write_file(&file, &m, &Selection::all(&m), Format::Stl, true).unwrap();
        let back = load_model(&file, Quality::Normal, &|_| {}).unwrap();
        let mut names = Vec::new();
        m.tree.for_each_body(&mut |b| {
            if !m.cavities.iter().any(|(_, v)| v.contains(&b.shell)) {
                names.push(b.name.clone());
            }
        });
        assert_eq!(back.tree.bodies.iter().map(|b| b.name.clone()).collect::<Vec<_>>(), names);
        assert_eq!((names.len(), triangles(&back)), (2, w.triangles));
        assert_near(placed_bounds(&back), placed_bounds(&m));
    }

    #[test]
    fn writes_only_the_chosen_bodies_and_a_solid_with_its_cavity() {
        let (d, m) = (Dir::new("chosen"), sample());
        let file = d.0.join("one.stl");
        let voids: Vec<u64> = m.cavities.iter().flat_map(|(_, v)| v.clone()).collect();
        let mut bodies = Vec::new();
        m.tree.for_each_body(&mut |b| bodies.push(b.shell));
        let number = |want: &dyn Fn(u64) -> bool| bodies.iter().position(|&s| want(s)).unwrap();
        let outer = number(&|s| s == m.cavities[0].0);
        let cavity = number(&|s| voids.contains(&s));
        let rod = number(&|s| s != m.cavities[0].0 && !voids.contains(&s));
        for (chosen, expected) in [(outer, 23000.0), (cavity, 1000.0), (rod, ROD)] {
            let s = Selection { bodies: [chosen].into(), total: bodies.len() };
            assert_eq!(write_file(&file, &m, &s, Format::Stl, false).unwrap().parts, 1);
            let v = volume(&stl_triangles(&file));
            assert!((v / expected - 1.0).abs() < 0.01, "{v} is not {expected}");
        }
    }

    #[test]
    fn stl_is_in_millimetres_and_mirrored_parts_face_out() {
        let (d, mut m) = (Dir::new("inch"), sample());
        m.units = Some("in".into());
        fn mirror(n: &mut Node) {
            let mut x = Xform::IDENTITY;
            x.m[0][0] = -1.0;
            n.bodies.iter_mut().for_each(|b| b.xform = x.mul(&b.xform));
            n.children.iter_mut().for_each(mirror);
        }
        mirror(&mut m.tree);
        let file = d.0.join("inch.stl");
        write_file(&file, &m, &Selection::all(&m), Format::Stl, false).unwrap();
        let tris = stl_triangles(&file);
        let expected = placed_bounds(&m).map(|p| p.map(|c| c * 25.4));
        assert_near(bounds(tris.iter().flatten().copied()), expected);
        assert!((volume(&tris) / (23000.0 + ROD) / 25.4f64.powi(3) - 1.0).abs() < 0.01);
    }

    #[test]
    fn obj_faces_share_points_and_keep_colours() {
        let (d, mut m) = (Dir::new("obj"), sample());
        m.shells.iter_mut().for_each(|(_, s)| s.as_mut().unwrap().color = Some([1.0, 0.5, 0.0]));
        let file = d.0.join("all.obj");
        for (separate, objects) in [(false, 1), (true, 2)] {
            let w = write_file(&file, &m, &Selection::all(&m), Format::Obj, separate).unwrap();
            let text = std::fs::read_to_string(&file).unwrap();
            let lines = |start: &str| text.lines().filter_map(|l| l.strip_prefix(start)).map(str::to_string).collect::<Vec<_>>();
            assert_eq!(lines("o ").len(), objects);
            let points: Vec<Vec<f64>> = lines("v ").iter().map(|l| l.split(' ').map(|n| n.parse().unwrap()).collect()).collect();
            assert!(points.iter().all(|p| p[3..] == [1.0, 0.502, 0.0]));
            let faces: Vec<[usize; 3]> = lines("f ")
                .iter()
                .map(|l| {
                    let ids: Vec<usize> = l.split(' ').map(|c| c.split("//").next().unwrap().parse::<usize>().unwrap() - 1).collect();
                    ids.try_into().unwrap()
                })
                .collect();
            assert_eq!(faces.len(), w.triangles);
            let at = |i: usize| [points[i][0], points[i][1], points[i][2]];
            assert_near(bounds((0..points.len()).map(at)), placed_bounds(&m));
            // By the point numbers alone, without comparing positions.
            let positions: Vec<f32> = (0..points.len()).flat_map(at).map(|c| c as f32).collect();
            let mut edges: HashMap<(usize, usize), i32> = HashMap::new();
            for t in &faces {
                for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
                    *edges.entry((a.min(b), a.max(b))).or_default() += if a < b { 1 } else { -1 };
                }
            }
            assert!(edges.values().all(|&e| e == 0), "each edge is used once in each direction");
            let indices: Vec<u32> = faces.iter().flatten().map(|&i| i as u32).collect();
            assert!(mass::measure(&positions, &indices).volume.is_some());
        }
    }

    fn glb(path: &Path) -> (serde_json::Value, Vec<u8>) {
        let b = std::fs::read(path).unwrap();
        let u = |o: usize| u32::from_le_bytes(b[o..o + 4].try_into().unwrap()) as usize;
        assert_eq!((&b[..4], u(4), u(8)), (&b"glTF"[..], 2, b.len()));
        let bin = 20 + u(12);
        assert_eq!((&b[16..20], &b[bin + 4..bin + 8], bin % 4), (&b"JSON"[..], &b"BIN\0"[..], 0));
        assert_eq!(bin + 8 + u(bin), b.len());
        (serde_json::from_slice(&b[20..bin]).unwrap(), b[bin + 8..].to_vec())
    }

    #[test]
    fn glb_shares_the_mesh_of_repeated_parts() {
        let (d, mut m) = (Dir::new("glb"), sample());
        // The same parts again, 100 further along x.
        let mut copy = m.tree.clone();
        fn shift(n: &mut Node) {
            n.bodies.iter_mut().for_each(|b| b.xform.m[0][3] += 100.0);
            n.children.iter_mut().for_each(shift);
        }
        shift(&mut copy);
        m.tree = Node { name: "two".into(), children: vec![m.tree, copy], bodies: Vec::new(), product: None };

        let file = d.0.join("two.glb");
        let w = write_file(&file, &m, &Selection::all(&m), Format::Glb, true).unwrap();
        assert_eq!((w.parts, w.triangles), (4, triangles(&m)));
        let (j, bin) = glb(&file);
        assert_eq!((j["meshes"].as_array().unwrap().len(), j["nodes"].as_array().unwrap().len()), (2, 5));
        assert_eq!(j["buffers"][0]["byteLength"], bin.len());

        let merged = d.0.join("one.glb");
        assert_eq!(write_file(&merged, &m, &Selection::all(&m), Format::Glb, false).unwrap(), w);
        let (j, _) = glb(&merged);
        assert_eq!(j["meshes"].as_array().unwrap().len(), 1);
        let p = &j["accessors"][j["meshes"][0]["primitives"][0]["attributes"]["POSITION"].as_u64().unwrap() as usize];
        let corner = |k: &str| [0, 1, 2].map(|i| p[k][i].as_f64().unwrap());
        assert_near([corner("min"), corner("max")], placed_bounds(&m));
        // 1 mm along z becomes 0.001 m along y.
        assert_eq!((&j["nodes"][0]["matrix"][9], &j["nodes"][0]["matrix"][0]), (&json!(0.001), &json!(0.001)));
    }

    #[test]
    fn glb_has_a_material_for_each_face_colour() {
        let (d, mut m) = (Dir::new("colours"), sample());
        let mesh = m.shells[0].1.as_mut().unwrap();
        let first = mesh.face_ranges[0][1] as usize * 3;
        let red: HashSet<u32> = mesh.indices[..first].iter().copied().collect();
        mesh.colors = Some((0..mesh.positions.len() as u32 / 3).flat_map(|v| if red.contains(&v) { [255, 0, 0] } else { [0, 0, 255] }).collect());
        let file = d.0.join("c.glb");
        write_file(&file, &m, &Selection::all(&m), Format::Glb, false).unwrap();
        let (j, _) = glb(&file);
        let mut counts: Vec<_> = j["meshes"][0]["primitives"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| {
                let name = j["materials"][p["material"].as_u64().unwrap() as usize]["name"].as_str().unwrap().to_string();
                (name, j["accessors"][p["indices"].as_u64().unwrap() as usize]["count"].as_u64().unwrap() as usize)
            })
            .collect();
        counts.sort();
        assert_eq!(counts.len(), 3);
        assert_eq!(counts[2], ("#ff0000".to_string(), first));
    }

    #[test]
    fn bodies_that_failed_are_counted_and_nothing_is_an_error() {
        let (d, mut m) = (Dir::new("failed"), sample());
        let file = d.0.join("x.stl");
        let (outer, _) = m.cavities[0].clone();
        m.shells.iter_mut().find(|(id, _)| *id == outer).unwrap().1 = None;
        // The box is missing; its cavity must not take its place.
        let w = write_file(&file, &m, &Selection::all(&m), Format::Stl, false).unwrap();
        assert_eq!((w.parts, w.missing), (1, 1));
        let all = Selection::all(&m);
        let none = Selection { bodies: HashSet::new(), total: all.total };
        assert!(write_file(&file, &m, &none, Format::Stl, false).unwrap_err().contains("nothing to export"));
        let other = Selection { total: all.total + 1, ..all };
        assert!(write_file(&file, &m, &other, Format::Stl, false).unwrap_err().contains("changed on disk"));
    }

    #[test]
    fn a_failed_export_keeps_the_file_that_was_there() {
        let (d, m) = (Dir::new("keep"), sample());
        // A folder of that name can't be replaced by a file.
        let target = d.0.join("taken.stl");
        std::fs::create_dir(&target).unwrap();
        std::fs::write(target.join("inside"), "mine").unwrap();
        assert!(write_file(&target, &m, &Selection::all(&m), Format::Stl, false).unwrap_err().contains("Could not write"));
        assert_eq!(std::fs::read(target.join("inside")).unwrap(), b"mine");
        assert_eq!(std::fs::read_dir(&d.0).unwrap().count(), 1);
    }

    /// The payload numbers bodies in the order the export looks them up.
    #[test]
    fn payload_numbers_match() {
        let m = sample();
        let b = crate::step::pack(&m);
        let len = u32::from_le_bytes(b[4..8].try_into().unwrap()) as usize;
        let j: serde_json::Value = serde_json::from_slice(&b[8..8 + len]).unwrap();
        fn names(n: &serde_json::Value, out: &mut Vec<(u64, String)>) {
            for i in n["instances"].as_array().unwrap() {
                out.push((i["body"].as_u64().unwrap(), i["name"].as_str().unwrap().into()));
            }
            n["children"].as_array().unwrap().iter().for_each(|c| names(c, out));
        }
        let (mut packed, mut walked) = (Vec::new(), Vec::new());
        names(&j["tree"], &mut packed);
        m.tree.for_each_body(&mut |b| walked.push((walked.len() as u64, b.name.clone())));
        assert_eq!(packed, walked);
        assert_eq!(j["bodies"], walked.len());
    }
}
