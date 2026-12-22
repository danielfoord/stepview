//! Triangle soup, from any mesh format -> welded meshes with smooth normals
//! inside surfaces, hard normals and edge lines at creases.

use crate::step::{Progress, ShellMesh};
use rayon::prelude::*;
use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};

pub type Rgb8 = [u8; 3];
/// For triangles without a colour in a mesh that has some.
pub const GREY: Rgb8 = [184, 189, 199];

/// Faces meeting at more than this angle keep separate normals and get an edge line.
const CREASE_DEGREES: f32 = 30.0;

/// The triangles of one body.
#[derive(Clone, Copy)]
pub struct Soup<'a> {
    /// Corners: x0 y0 z0 x1 y1 z1 x2 y2 z2.
    pub tris: &'a [[f32; 9]],
    /// The colour of each corner; empty if the body has no colours.
    pub colors: &'a [[Rgb8; 3]],
}

/// A mesh for each body, numbered from 1.
pub fn meshes(soups: &[Soup], progress: &(dyn Fn(Progress) + Sync)) -> Vec<(u64, Option<ShellMesh>)> {
    let total = soups.len();
    let done = AtomicUsize::new(0);
    let step = (total / 100).max(1);
    progress(Progress::Meshing { done: 0, total });
    let mesh = |(i, soup): (usize, &Soup)| {
        let m = build_mesh(soup);
        let n = done.fetch_add(1, Ordering::Relaxed) + 1;
        if n % step == 0 || n == total {
            progress(Progress::Meshing { done: n, total });
        }
        (i as u64 + 1, m)
    };
    soups.par_iter().enumerate().map(mesh).collect()
}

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
fn build_mesh(soup: &Soup) -> Option<ShellMesh> {
    let tris = soup.tris;
    let cos_crease = CREASE_DEGREES.to_radians().cos();

    // Weld identical positions (-0.0 and 0.0 count as the same).
    let key = |p: V3| p.map(|c| if c == 0.0 { 0u32 } else { c.to_bits() });
    let mut welded: Vec<V3> = Vec::new();
    let mut index_of: HashMap<[u32; 3], u32> = HashMap::new();
    let mut faces: Vec<[u32; 3]> = Vec::with_capacity(tris.len());
    let mut face_colors: Vec<[Rgb8; 3]> = Vec::with_capacity(soup.colors.len());
    let mut area_normals: Vec<V3> = Vec::with_capacity(tris.len());
    for (ti, t) in tris.iter().enumerate() {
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
        face_colors.extend(soup.colors.get(ti));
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

    // Output vertices: one per (welded position, smoothed normal, colour).
    let mut out = ShellMesh::default();
    let mut vertex_of: HashMap<(u32, [u32; 3], Option<Rgb8>), u32> = HashMap::new();
    // One colour all over belongs to the mesh, more to its vertices.
    let first = face_colors.first().map(|c| c[0]);
    let mixed = face_colors.iter().flatten().any(|&c| Some(c) != first);
    let mut colors: Vec<u8> = Vec::new();
    for (fi, f) in faces.iter().enumerate() {
        for (k, &v) in f.iter().enumerate() {
            let mut n = [0.0f32; 3];
            for &g in &around[start[v as usize] as usize..start[v as usize + 1] as usize] {
                if dot(unit[fi], unit[g as usize]) >= cos_crease {
                    let a = area_normals[g as usize];
                    n = [n[0] + a[0], n[1] + a[1], n[2] + a[2]];
                }
            }
            let n = normalize(n);
            let color = mixed.then(|| face_colors[fi][k]);
            let id = *vertex_of.entry((v, n.map(f32::to_bits), color)).or_insert_with(|| {
                out.positions.extend_from_slice(&welded[v as usize]);
                out.normals.extend_from_slice(&n);
                colors.extend(color.into_iter().flatten());
                (out.positions.len() / 3 - 1) as u32
            });
            out.indices.push(id);
        }
    }

    if mixed {
        out.colors = Some(colors);
    } else {
        out.color = first.map(|c| c.map(|v| v as f32 / 255.0));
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
    out.mass.exact = true; // it is these triangles
    Some(out)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A unit cube as 12 outward-facing triangles.
    pub(crate) fn cube() -> Vec<[f32; 9]> {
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

    fn plain(tris: &[[f32; 9]]) -> Soup<'_> {
        Soup { tris, colors: &[] }
    }

    #[test]
    fn cube_welds_and_keeps_hard_edges() {
        let m = build_mesh(&plain(&cube())).unwrap();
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
        let m = build_mesh(&plain(&cube())).unwrap();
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
        let m = build_mesh(&plain(&tris)).unwrap();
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
        let m = build_mesh(&plain(&tris)).unwrap();
        assert_eq!((m.indices.len(), m.check.dropped, m.check.open), (36, 3, 0));
        assert!(build_mesh(&plain(&tris[12..])).is_none());
    }

    #[test]
    fn one_colour_belongs_to_the_mesh_and_several_to_its_vertices() {
        let tris = cube();
        let mut colors = vec![[[255, 0, 0]; 3]; 12];
        let m = build_mesh(&Soup { tris: &tris, colors: &colors }).unwrap();
        assert_eq!((m.color, m.colors, m.positions.len() / 3), (Some([1.0, 0.0, 0.0]), None, 24));

        // One of the two triangles of a side: the corners they share are split.
        colors[0] = [[0, 0, 255]; 3];
        let m = build_mesh(&Soup { tris: &tris, colors: &colors }).unwrap();
        assert_eq!((m.color, m.positions.len() / 3), (None, 26));
        let c = m.colors.unwrap();
        assert_eq!(c.len(), 26 * 3);
        for (i, v) in m.indices.iter().enumerate() {
            let at = *v as usize * 3;
            assert_eq!(c[at..at + 3], if i < 3 { [0, 0, 255] } else { [255, 0, 0] });
        }
        // Colour doesn't open the mesh.
        assert_eq!((m.check.open, m.mass.volume), (0, Some(1.0)));
    }
}
