//! STEP loading pipeline: parse -> structure -> tessellate -> pack for the GPU.

pub mod graph;
pub mod meta;
mod pack;
pub mod surface;
pub mod xform;

use crate::mass::{self, Check, Mass};
use graph::{Graph, Node, Rgb};
use meta::Meta;
use rayon::prelude::*;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Instant;
use truck_meshalgo::prelude::*;
use truck_stepio::r#in::Table;

pub use pack::pack;

/// Tessellation density.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Quality {
    Draft,
    Normal,
    Fine,
}

impl Quality {
    pub fn parse(s: Option<&str>) -> Self {
        match s {
            Some("draft") => Quality::Draft,
            Some("fine") => Quality::Fine,
            _ => Quality::Normal,
        }
    }

    /// Chordal tolerance relative to a shell's size.
    fn factor(self) -> f64 {
        match self {
            Quality::Draft => 0.006,
            Quality::Normal => 0.0015,
            Quality::Fine => 0.0004,
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "stage", rename_all = "camelCase")]
pub enum Progress {
    Reading,
    Parsing,
    Structure,
    Meshing { done: usize, total: usize },
    Packing,
}

/// Tessellated shell, in its own (unplaced) coordinate space.
#[derive(Default)]
pub struct ShellMesh {
    pub positions: Vec<f32>,
    pub normals: Vec<f32>,
    pub indices: Vec<u32>,
    /// Optional per-vertex RGB when faces carry their own colours.
    pub colors: Option<Vec<u8>>,
    /// Line-segment pairs along the B-rep edges.
    pub edges: Vec<f32>,
    /// `[first_triangle, triangle_count]` for each face.
    pub face_ranges: Vec<[u32; 2]>,
    /// [`surface::FaceGeom::pack`] for each face, in `face_ranges` order
    /// (empty for meshes without B-rep faces, such as STL).
    pub face_geoms: Vec<f32>,
    pub color: Option<Rgb>,
    pub faces: usize,
    pub failed_faces: usize,
    pub bbox: [f32; 6],
    pub mass: Mass,
    pub check: Check,
}

pub struct Model {
    /// "step", "stl", "obj" or "3mf".
    pub format: &'static str,
    pub file_name: String,
    pub units: Option<String>,
    pub schema: Option<String>,
    pub originating_system: Option<String>,
    pub tree: Node,
    /// Shell STEP id -> mesh (None if tessellation failed outright).
    pub shells: Vec<(u64, Option<ShellMesh>)>,
    /// Outer shell and cavity shells of every solid with cavities.
    pub cavities: Vec<(u64, Vec<u64>)>,
    pub meta: Meta,
    pub parse_ms: u128,
    pub mesh_ms: u128,
}

type Cshell = truck_topology::compress::CompressedShell<
    Point3,
    truck_stepio::r#in::alias::Curve3D,
    truck_stepio::r#in::alias::Surface,
>;

pub fn load(path: &Path, quality: Quality, progress: &(dyn Fn(Progress) + Sync)) -> Result<Model, String> {
    let t0 = Instant::now();
    progress(Progress::Reading);
    let bytes = std::fs::read(path).map_err(|e| format!("Could not read file: {e}"))?;
    let text = String::from_utf8_lossy(&bytes);
    if !text.trim_start().starts_with("ISO-10303-21") {
        return Err("Not a STEP file (missing ISO-10303-21 header).".into());
    }

    progress(Progress::Parsing);
    let exchange = ruststep::parser::parse(&text).map_err(|e| {
        let mut msg = e.to_string();
        msg.truncate(400);
        format!("STEP parse error: {msg}")
    })?;
    let data = exchange
        .data
        .first()
        .ok_or_else(|| "STEP file has no DATA section.".to_string())?;
    let table = catch_unwind(AssertUnwindSafe(|| Table::from_data_section(data)))
        .map_err(|_| "Failed to interpret STEP entities.".to_string())?;

    progress(Progress::Structure);
    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "model".into());
    let graph = Graph::new(data);
    let known: HashSet<u64> = table.shell.keys().copied().collect();
    if known.is_empty() {
        return Err("No B-rep shells found. The file may contain only wireframe, \
                    tessellated or PMI data, which this viewer does not support."
            .into());
    }
    let tree = graph.assembly(&known, &file_name);
    let colours = graph.colours();
    let cavities = graph.cavities();
    let units = graph.length_unit();
    let meta = Meta::read(&graph, &tree);
    let (schema, originating_system) = header_info(&exchange.header);
    let parse_ms = t0.elapsed().as_millis();

    // Which shells are used, and where (for a global size estimate).
    let mut placements: HashMap<u64, Vec<xform::Xform>> = HashMap::new();
    let mut body_of: HashMap<u64, u64> = HashMap::new();
    tree.for_each_body(&mut |b| {
        placements.entry(b.shell).or_default().push(b.xform);
        body_of.entry(b.shell).or_insert(b.body);
    });
    let mut ids: Vec<u64> = placements.keys().copied().collect();
    ids.sort_unstable();

    // B-rep conversion.
    let t1 = Instant::now();
    let cshells: Vec<(u64, Option<Cshell>)> = ids
        .par_iter()
        .map(|&id| {
            let shell = table.shell.get(&id).and_then(|holder| {
                catch_unwind(AssertUnwindSafe(|| table.to_compressed_shell(holder).ok())).ok().flatten()
            });
            (id, shell)
        })
        .collect();

    // Global size, so tiny parts in big assemblies aren't meshed to death.
    let mut global = Bbox::default();
    for (id, shell) in &cshells {
        let Some(shell) = shell else { continue };
        let local = Bbox::of(shell.vertices.iter().map(|p| [p.x, p.y, p.z]));
        for x in &placements[id] {
            for c in local.corners() {
                global.add(x.apply(c));
            }
        }
    }
    let global_diag = global.diag();

    let total = cshells.len();
    let done = AtomicUsize::new(0);
    let step = (total / 100).max(1);
    progress(Progress::Meshing { done: 0, total });
    let mut shells: Vec<(u64, Option<ShellMesh>)> = cshells
        .into_par_iter()
        .map(|(id, shell)| {
            let mesh = shell.and_then(|s| {
                let face_ids = graph.shell_faces(id);
                let body = body_of.get(&id).copied().unwrap_or(id);
                catch_unwind(AssertUnwindSafe(|| {
                    tessellate(&s, quality, global_diag, &face_ids, &colours, id, body)
                }))
                .ok()
                .flatten()
            });
            let n = done.fetch_add(1, Ordering::Relaxed) + 1;
            if n % step == 0 || n == total {
                progress(Progress::Meshing { done: n, total });
            }
            (id, mesh)
        })
        .collect();

    subtract_cavities(&mut shells, &cavities);

    Ok(Model {
        format: "step",
        file_name,
        units,
        schema,
        originating_system,
        tree,
        shells,
        cavities,
        meta,
        parse_ms,
        mesh_ms: t1.elapsed().as_millis(),
    })
}

/// Takes each cavity off the solid around it.
fn subtract_cavities(shells: &mut [(u64, Option<ShellMesh>)], cavities: &[(u64, Vec<u64>)]) {
    let index: HashMap<u64, usize> = shells.iter().enumerate().map(|(i, s)| (s.0, i)).collect();
    for (outer, voids) in cavities {
        for void in voids {
            let hole = index.get(void).and_then(|&i| shells[i].1.as_mut()).map(|m| {
                m.mass.void = true;
                m.mass.clone()
            });
            if let Some(m) = index.get(outer).and_then(|&i| shells[i].1.as_mut()) {
                m.mass.subtract(hole.as_ref());
            }
        }
    }
}

/// The radius of the smallest sphere that a face lies on. Infinite if there is none.
fn smallest_sphere(shell: &Cshell) -> f64 {
    let radius = |f: &truck_topology::compress::CompressedFace<_>| match surface::classify(&f.surface, f.orientation) {
        surface::FaceGeom::Sphere { radius, .. } => radius,
        _ => f64::INFINITY,
    };
    shell.faces.iter().map(radius).fold(f64::INFINITY, f64::min)
}

fn tessellate(
    shell: &Cshell,
    quality: Quality,
    global_diag: f64,
    face_ids: &[u64],
    colours: &HashMap<u64, Rgb>,
    shell_id: u64,
    body_id: u64,
) -> Option<ShellMesh> {
    let f = quality.factor();
    // The mesher panics if a sphere is no larger than the tolerance, which would lose the whole body.
    let finest = 0.3 * smallest_sphere(shell);
    let mut diag = Bbox::of(shell.vertices.iter().map(|p| [p.x, p.y, p.z])).diag();
    if diag < 1e-9 {
        // Spheres, tori… may have no or one vertex: measure a rough mesh instead.
        let probe_tol = (global_diag * 0.05).max(0.05).min(finest);
        let probe = shell.robust_triangulation(probe_tol).to_polygon();
        diag = Bbox::of(probe.positions().iter().map(|p| [p.x, p.y, p.z])).diag();
    }
    let mut tol = (diag * f).max(global_diag * f * 0.05);
    if !tol.is_finite() || tol <= 0.0 {
        tol = 0.01;
    }
    let tol = tol.min(finest).max(TOLERANCE * 10.0);
    let meshed = shell.robust_triangulation(tol);

    let shell_colour = colours.get(&shell_id).or_else(|| colours.get(&body_id)).copied();
    // Face colours only make sense if truck kept every face (it silently drops
    // ones it can't convert, which would shift the indices).
    let face_colours: Option<Vec<Option<Rgb>>> = (face_ids.len() == meshed.faces.len())
        .then(|| face_ids.iter().map(|f| colours.get(f).copied()).collect())
        .filter(|fc: &Vec<Option<Rgb>>| fc.iter().any(|c| c.is_some() && *c != shell_colour));

    let mut out = ShellMesh {
        color: shell_colour,
        faces: face_ids.len().max(meshed.faces.len()),
        ..Default::default()
    };
    out.failed_faces = face_ids.len().saturating_sub(meshed.faces.len());
    let mut colors: Vec<u8> = Vec::new();
    let to_u8 = |c: Rgb| c.map(|v| (v * 255.0).round() as u8);
    let fallback = to_u8(shell_colour.unwrap_or([0.72, 0.74, 0.78]));

    // The tessellation keeps the shell's face order, so face `fi` of one is
    // face `fi` of the other.
    let same_faces = shell.faces.len() == meshed.faces.len();
    for (fi, face) in meshed.faces.iter().enumerate() {
        let geom = if same_faces {
            let f = &shell.faces[fi];
            surface::classify(&f.surface, f.orientation)
        } else {
            surface::FaceGeom::Other
        };
        out.face_geoms.extend(geom.pack());
        let Some(mesh) = &face.surface else {
            if trace_enabled() {
                let step_face = (face_ids.len() == meshed.faces.len()).then(|| face_ids[fi]);
                eprintln!("[stepview] shell #{shell_id}: face {fi} (STEP #{step_face:?}) failed to tessellate");
            }
            out.failed_faces += 1;
            out.face_ranges.push([(out.indices.len() / 3) as u32, 0]);
            continue;
        };
        let mut mesh = mesh.clone();
        if !face.orientation {
            mesh.invert();
        }
        let positions = mesh.positions();
        let normals = mesh.normals();
        let first_vertex = (out.positions.len() / 3) as u32;
        let first_tri = (out.indices.len() / 3) as u32;
        let mut remap: HashMap<(usize, Option<usize>), u32> = HashMap::new();
        let mut missing_normals = false;
        let finite = |p: &Point3| p.x.is_finite() && p.y.is_finite() && p.z.is_finite();
        let mut dropped = false;
        for tri in mesh.faces().triangle_iter() {
            // Broken trimming can yield NaN/inf points; one of those poisons
            // every bounding box downstream, so drop the triangle instead.
            if !tri.iter().all(|v| positions.get(v.pos).is_some_and(|p| finite(&p))) {
                dropped = true;
                continue;
            }
            let mut idx = [0u32; 3];
            for (k, v) in tri.iter().enumerate() {
                idx[k] = *remap.entry((v.pos, v.nor)).or_insert_with(|| {
                    let p = positions[v.pos];
                    out.positions.extend([p.x as f32, p.y as f32, p.z as f32]);
                    let normal = v.nor.and_then(|n| normals.get(n)).filter(|n| {
                        n.x.is_finite() && n.y.is_finite() && n.z.is_finite()
                    });
                    match normal {
                        Some(n) => out.normals.extend([n.x as f32, n.y as f32, n.z as f32]),
                        None => {
                            missing_normals = true;
                            out.normals.extend([0.0, 0.0, 0.0]);
                        }
                    }
                    (out.positions.len() / 3 - 1) as u32
                });
            }
            if idx[0] != idx[1] && idx[1] != idx[2] && idx[0] != idx[2] {
                out.indices.extend(idx);
            }
        }
        if missing_normals {
            fill_flat_normals(&mut out, first_vertex, first_tri);
        }
        let n_tris = (out.indices.len() / 3) as u32 - first_tri;
        if n_tris == 0 || dropped {
            out.failed_faces += 1;
        }
        out.face_ranges.push([first_tri, n_tris]);
        if let Some(fc) = &face_colours {
            let c = fc[fi].map(to_u8).unwrap_or(fallback);
            let n_new = out.positions.len() / 3 - first_vertex as usize;
            for _ in 0..n_new {
                colors.extend(c);
            }
        }
    }

    for edge in &meshed.edges {
        for w in edge.curve.0.windows(2) {
            if !(w[0].x.is_finite() && w[0].y.is_finite() && w[0].z.is_finite())
                || !(w[1].x.is_finite() && w[1].y.is_finite() && w[1].z.is_finite())
            {
                continue;
            }
            out.edges.extend([
                w[0].x as f32, w[0].y as f32, w[0].z as f32, //
                w[1].x as f32, w[1].y as f32, w[1].z as f32,
            ]);
        }
    }

    if out.indices.is_empty() {
        return None;
    }
    if face_colours.is_some() {
        out.colors = Some(colors);
    }
    let b = Bbox::of(out.positions.chunks_exact(3).map(|p| [p[0] as f64, p[1] as f64, p[2] as f64]));
    out.bbox = [
        b.min[0] as f32, b.min[1] as f32, b.min[2] as f32, //
        b.max[0] as f32, b.max[1] as f32, b.max[2] as f32,
    ];
    (out.mass, out.check) = mass::inspect(&out.positions, &out.indices);
    // Flat faces are meshed exactly; anything curved is approximated.
    out.mass.exact = out.mass.volume.is_some() && out.face_geoms.chunks(surface::PACKED_LEN).all(|g| g[0] == surface::PLANE);
    Some(out)
}

/// `STEPVIEW_TRACE=1` prints per-face diagnostics to stderr.
fn trace_enabled() -> bool {
    static ON: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ON.get_or_init(|| std::env::var_os("STEPVIEW_TRACE").is_some())
}

/// Area-weighted normals for vertices the tessellator left without one.
fn fill_flat_normals(m: &mut ShellMesh, first_vertex: u32, first_tri: u32) {
    let tris: Vec<[u32; 3]> = m.indices[first_tri as usize * 3..]
        .chunks_exact(3)
        .map(|t| [t[0], t[1], t[2]])
        .collect();
    let start = first_vertex as usize;
    let count = m.positions.len() / 3 - start;
    let mut acc = vec![[0.0f32; 3]; count];
    let p = |i: u32| {
        let i = i as usize * 3;
        [m.positions[i], m.positions[i + 1], m.positions[i + 2]]
    };
    for t in &tris {
        let (a, b, c) = (p(t[0]), p(t[1]), p(t[2]));
        let u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        let v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        for &i in t {
            let a = &mut acc[i as usize - start];
            a[0] += n[0];
            a[1] += n[1];
            a[2] += n[2];
        }
    }
    for (k, n) in acc.into_iter().enumerate() {
        let i = (start + k) * 3;
        if m.normals[i] == 0.0 && m.normals[i + 1] == 0.0 && m.normals[i + 2] == 0.0 {
            let l = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt().max(1e-20);
            m.normals[i] = n[0] / l;
            m.normals[i + 1] = n[1] / l;
            m.normals[i + 2] = n[2] / l;
        }
    }
}

fn header_info(header: &[ruststep::ast::Record]) -> (Option<String>, Option<String>) {
    use ruststep::ast::Parameter;
    fn first_str(p: &Parameter) -> Option<String> {
        match p {
            Parameter::String(s) => Some(graph::decode_step_string(s)),
            Parameter::List(v) => v.iter().find_map(first_str),
            _ => None,
        }
    }
    let mut schema = None;
    let mut system = None;
    for r in header {
        let p = graph::params(r);
        match r.name.as_str() {
            "FILE_SCHEMA" => {
                schema = p.first().and_then(first_str).map(|s| {
                    let s = s.split_whitespace().next().unwrap_or(&s).to_string();
                    match s.to_ascii_uppercase().as_str() {
                        x if x.starts_with("AUTOMOTIVE_DESIGN") => format!("AP214 ({s})"),
                        x if x.starts_with("CONFIG_CONTROL_DESIGN") => format!("AP203 ({s})"),
                        x if x.starts_with("AP242") => format!("AP242 ({s})"),
                        x if x.starts_with("AP203") => format!("AP203e2 ({s})"),
                        _ => s,
                    }
                })
            }
            "FILE_NAME" => {
                // originating_system, falling back to preprocessor_version.
                system = p
                    .get(5)
                    .and_then(first_str)
                    .filter(|s| !s.is_empty())
                    .or_else(|| p.get(4).and_then(first_str).filter(|s| !s.is_empty()));
            }
            _ => {}
        }
    }
    (schema, system)
}

#[derive(Clone, Copy)]
struct Bbox {
    min: [f64; 3],
    max: [f64; 3],
}

impl Default for Bbox {
    fn default() -> Self {
        Bbox {
            min: [f64::INFINITY; 3],
            max: [f64::NEG_INFINITY; 3],
        }
    }
}

impl Bbox {
    fn of(points: impl Iterator<Item = [f64; 3]>) -> Self {
        let mut b = Bbox::default();
        points.for_each(|p| b.add(p));
        b
    }

    fn add(&mut self, p: [f64; 3]) {
        if !(p[0].is_finite() && p[1].is_finite() && p[2].is_finite()) {
            return;
        }
        for i in 0..3 {
            self.min[i] = self.min[i].min(p[i]);
            self.max[i] = self.max[i].max(p[i]);
        }
    }

    fn is_empty(&self) -> bool {
        self.min[0] > self.max[0]
    }

    fn diag(&self) -> f64 {
        if self.is_empty() {
            return 0.0;
        }
        let d = [self.max[0] - self.min[0], self.max[1] - self.min[1], self.max[2] - self.min[2]];
        (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt()
    }

    fn corners(&self) -> Vec<[f64; 3]> {
        if self.is_empty() {
            return Vec::new();
        }
        let (a, b) = (self.min, self.max);
        (0..8)
            .map(|i| {
                [
                    if i & 1 == 0 { a[0] } else { b[0] },
                    if i & 2 == 0 { a[1] } else { b[1] },
                    if i & 4 == 0 { a[2] } else { b[2] },
                ]
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `tests/data/curves.step` was made with Open CASCADE, which gives these sizes and volumes for it.
    #[test]
    fn curved_edges_and_a_whole_sphere_are_drawn_as_they_are() {
        let file = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/data/curves.step");
        let text = std::fs::read_to_string(&file).unwrap();
        for what in ["VERTEX_LOOP(", "HYPERBOLA(", "PARABOLA(", ".PCURVE_S1.", "CIRCLE("] {
            assert!(text.contains(what), "the file has to have a {what}");
        }
        for quality in [Quality::Draft, Quality::Normal, Quality::Fine] {
            let model = load(&file, quality, &|_| {}).unwrap();
            let expected = [
                ("rounded box", [60.0, 30.0, 5.0], 8961.4),
                ("ball", [6.0, 6.0, 6.0], 113.1),
                ("shallow arc", [277.0, 23.3, 30.0], 184_235.7),
                ("cut cone", [9.0, 19.9, 9.0], 476.3),
            ];
            assert_eq!(model.shells.len(), expected.len());
            for ((_, mesh), (name, size, volume)) in model.shells.iter().zip(expected) {
                let mesh = mesh.as_ref().unwrap_or_else(|| panic!("{name} isn't drawn"));
                assert_eq!((mesh.failed_faces, mesh.mass.open_edges), (0, 0), "{name}");
                for k in 0..3 {
                    let is = (mesh.bbox[k + 3] - mesh.bbox[k]) as f64;
                    assert!((is - size[k]).abs() < 0.04 * size[k], "{name}: {is} along {k}, not {}", size[k]);
                }
                // Its edges are right, but not yet what is between them: issue 44.
                if name == "cut cone" {
                    continue;
                }
                // Less, since the mesh cuts corners.
                let is = mesh.mass.volume.unwrap();
                assert!(is > 0.9 * volume && is < 1.001 * volume, "{name}: {is} mm³, not {volume}");
            }
        }
    }
}
