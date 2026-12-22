//! Volume, surface area and centre of volume of a triangle mesh.

use serde::Serialize;
use std::collections::HashMap;

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Mass {
    pub area: f64,
    /// `None` unless the mesh encloses a volume: no open or flipped edges.
    pub volume: Option<f64>,
    /// Centre of the volume.
    pub centroid: Option<[f64; 3]>,
    /// Edges with an odd number of triangles: the surface has a gap there.
    pub open_edges: usize,
    /// Edges whose triangles disagree about which side is out.
    pub flipped_edges: usize,
    /// Whether the mesh is the exact shape, not an approximation of curves.
    pub exact: bool,
    /// A cavity inside a solid, already taken off that solid's own values.
    pub void: bool,
}

impl Mass {
    /// Takes a cavity off this solid. `None` if the cavity could not be meshed.
    pub fn subtract(&mut self, cavity: Option<&Mass>) {
        self.area += cavity.map_or(0.0, |c| c.area);
        self.exact &= cavity.is_some_and(|c| c.exact);
        self.open_edges += cavity.map_or(0, |c| c.open_edges);
        self.flipped_edges += cavity.map_or(0, |c| c.flipped_edges);
        let values = |m: &Mass| m.volume.zip(m.centroid);
        let rest = values(self).zip(cavity.and_then(values)).filter(|((v, _), (cv, _))| v > cv);
        self.volume = rest.map(|((v, _), (cv, _))| v - cv);
        self.centroid = rest.map(|((v, c), (cv, cc))| [0, 1, 2].map(|i| (c[i] * v - cc[i] * cv) / (v - cv)));
    }
}

type P = [f64; 3];

/// Vertices closer than this, relative to the mesh's size, are the same.
const WELD: f64 = 2e-6;

#[cfg(test)]
pub fn measure(positions: &[f32], indices: &[u32]) -> Mass {
    inspect(positions, indices).0
}

/// Measures a mesh and looks for what is wrong with it.
pub fn inspect(positions: &[f32], indices: &[u32]) -> (Mass, Check) {
    let points: Vec<P> = positions.chunks_exact(3).map(|p| [p[0] as f64, p[1] as f64, p[2] as f64]).collect();
    let (lo, hi) = bounds(&points);
    let size = norm(sub(hi, lo));
    // Measured from the middle, so a part far from the origin loses no precision.
    let mid = [0, 1, 2].map(|i| (lo[i] + hi[i]) / 2.0);

    let (mut area, mut six_volume, mut moment) = (0.0, 0.0, [0.0; 3]);
    for t in indices.chunks_exact(3) {
        let [a, b, c] = [t[0], t[1], t[2]].map(|i| sub(points[i as usize], mid));
        area += norm(cross(sub(b, a), sub(c, a))) / 2.0;
        let v = dot(a, cross(b, c));
        six_volume += v;
        for i in 0..3 {
            moment[i] += v * (a[i] + b[i] + c[i]) / 4.0;
        }
    }

    // Faces are meshed with their own copies of shared vertices. Those are
    // nearly always identical; only look for close ones if that leaves gaps.
    let mut weld = weld_exact(positions);
    let mut edges = edge_uses(indices, &weld);
    let (mut open_edges, mut flipped_edges) = edge_faults(&edges);
    if open_edges + flipped_edges > 0 {
        weld = weld_close(&points, size * WELD);
        edges = edge_uses(indices, &weld);
        (open_edges, flipped_edges) = edge_faults(&edges);
    }
    let closed = open_edges + flipped_edges == 0 && six_volume.abs() > 1e-12 * size.powi(3);
    let mut check = Check::of(&edges, positions);
    check.shells = shells(indices, &weld);
    check.inside_out = closed && six_volume < 0.0;
    let mass = Mass {
        area,
        // A mesh that is inside out throughout still encloses its volume.
        volume: closed.then_some((six_volume / 6.0).abs()),
        centroid: closed.then(|| [0, 1, 2].map(|i| mid[i] + moment[i] / six_volume)),
        open_edges,
        flipped_edges,
        exact: false,
        void: false,
    };
    (mass, check)
}

/// What may be wrong with a mesh. Unlike in [`Mass`], an edge is counted once,
/// by its number of triangles.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Check {
    /// Connected pieces of surface.
    pub shells: usize,
    /// Edges with one triangle: the rim of a hole.
    pub open: usize,
    /// Edges with more than two triangles.
    pub non_manifold: usize,
    /// Edges whose two triangles face opposite ways.
    pub flipped: usize,
    /// Closed, but facing inwards.
    pub inside_out: bool,
    /// Triangles without an area, or with broken numbers, left out when loading.
    pub dropped: usize,
    /// Both ends of each of those edges: the open ones, then the non-manifold, then the flipped.
    pub lines: Vec<f32>,
}

impl Check {
    fn of(edges: &Edges, positions: &[f32]) -> Self {
        let mut kinds: [Vec<(u32, u32)>; 3] = Default::default();
        for (&edge, &(count, balance)) in edges {
            match count {
                1 => kinds[0].push(edge),
                2 if balance != 0 => kinds[2].push(edge),
                0 | 2 => {}
                _ => kinds[1].push(edge),
            }
        }
        kinds.iter_mut().for_each(|k| k.sort_unstable()); // deterministic output
        let at = |v: u32| &positions[v as usize * 3..][..3];
        Check {
            open: kinds[0].len(),
            non_manifold: kinds[1].len(),
            flipped: kinds[2].len(),
            lines: kinds.iter().flatten().flat_map(|&(a, b)| [at(a), at(b)].concat()).collect(),
            ..Default::default()
        }
    }
}

/// How many pieces the surface has. Pieces that touch only at a point or along
/// an edge are one.
fn shells(indices: &[u32], weld: &[u32]) -> usize {
    fn root(parent: &mut [u32], mut v: u32) -> u32 {
        while parent[v as usize] != v {
            parent[v as usize] = parent[parent[v as usize] as usize];
            v = parent[v as usize];
        }
        v
    }
    let mut parent: Vec<u32> = (0..weld.len() as u32).collect();
    let mut used = vec![false; weld.len()];
    for t in indices.chunks_exact(3) {
        let v = [t[0], t[1], t[2]].map(|i| weld[i as usize]);
        for i in v {
            used[i as usize] = true;
            let (a, b) = (root(&mut parent, v[0]), root(&mut parent, i));
            parent[b as usize] = a;
        }
    }
    (0..weld.len() as u32).filter(|&v| used[v as usize] && parent[v as usize] == v).count()
}

fn bounds(points: &[P]) -> (P, P) {
    let (mut lo, mut hi) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for p in points {
        for i in 0..3 {
            lo[i] = lo[i].min(p[i]);
            hi[i] = hi[i].max(p[i]);
        }
    }
    (lo, hi)
}

/// The positions with those of nearly equal vertices made equal, if that is what
/// it takes to close the mesh.
pub fn close_seams(positions: &[f32], indices: &[u32]) -> Vec<f32> {
    let faults = |weld: &[u32]| {
        let (open, flipped) = edge_faults(&edge_uses(indices, weld));
        open + flipped
    };
    let exact = faults(&weld_exact(positions));
    if exact == 0 {
        return positions.to_vec();
    }
    let points: Vec<P> = positions.chunks_exact(3).map(|p| [p[0] as f64, p[1] as f64, p[2] as f64]).collect();
    let (lo, hi) = bounds(&points);
    let weld = weld_close(&points, norm(sub(hi, lo)) * WELD);
    if faults(&weld) >= exact {
        return positions.to_vec();
    }
    weld.iter().flat_map(|&i| positions[i as usize * 3..][..3].iter().copied()).collect()
}

/// Undirected edge -> (triangles, those going low to high minus the rest).
type Edges = HashMap<(u32, u32), (u32, i32)>;

/// The edges, with vertices merged as `weld` says.
fn edge_uses(indices: &[u32], weld: &[u32]) -> Edges {
    let mut edges: Edges = HashMap::with_capacity(indices.len() / 2);
    for t in indices.chunks_exact(3) {
        let v = [t[0], t[1], t[2]].map(|i| weld[i as usize]);
        if v[0] == v[1] || v[1] == v[2] || v[0] == v[2] {
            continue; // collapsed to a line: its two long sides close up
        }
        for (a, b) in [(v[0], v[1]), (v[1], v[2]), (v[2], v[0])] {
            let e = edges.entry((a.min(b), a.max(b))).or_default();
            e.0 += 1;
            e.1 += if a < b { 1 } else { -1 };
        }
    }
    edges
}

/// Counts open and flipped edges.
fn edge_faults(edges: &Edges) -> (usize, usize) {
    let open = edges.values().filter(|e| e.0 % 2 == 1).count();
    let flipped = edges.values().filter(|e| e.0 % 2 == 0 && e.1 != 0).count();
    (open, flipped)
}

/// Merges each vertex with the first one at the same place.
fn weld_exact(positions: &[f32]) -> Vec<u32> {
    let mut first: HashMap<[u32; 3], u32> = HashMap::with_capacity(positions.len() / 6);
    positions
        .chunks_exact(3)
        .enumerate()
        .map(|(i, p)| {
            let key = [p[0], p[1], p[2]].map(|c| if c == 0.0 { 0 } else { c.to_bits() });
            *first.entry(key).or_insert(i as u32)
        })
        .collect()
}

/// Merges each vertex with an earlier one within `tol`, if there is one.
fn weld_close(points: &[P], tol: f64) -> Vec<u32> {
    let tol = tol.max(f64::MIN_POSITIVE);
    let cell = |p: P| p.map(|c| (c / tol).floor() as i64);
    let mut grid: HashMap<[i64; 3], Vec<u32>> = HashMap::new();
    let mut out = Vec::with_capacity(points.len());
    for (i, &p) in points.iter().enumerate() {
        let c = cell(p);
        let mut found = None;
        'search: for x in -1..=1 {
            for y in -1..=1 {
                for z in -1..=1 {
                    for &j in grid.get(&[c[0] + x, c[1] + y, c[2] + z]).into_iter().flatten() {
                        if norm(sub(points[j as usize], p)) <= tol {
                            found = Some(j);
                            break 'search;
                        }
                    }
                }
            }
        }
        out.push(found.unwrap_or_else(|| {
            grid.entry(c).or_default().push(i as u32);
            i as u32
        }));
    }
    out
}

fn sub(a: P, b: P) -> P {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn cross(a: P, b: P) -> P {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
fn dot(a: P, b: P) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn norm(a: P) -> f64 {
    dot(a, a).sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A box with corners `lo` and `lo + size`; every face has its own vertices.
    fn cuboid(lo: [f32; 3], size: [f32; 3]) -> (Vec<f32>, Vec<u32>) {
        let quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
        let (mut pos, mut idx) = (Vec::new(), Vec::new());
        for q in quads {
            let first = (pos.len() / 3) as u32;
            for c in q {
                pos.extend((0..3).map(|i| lo[i] + if c >> i & 1 == 1 { size[i] } else { 0.0 }));
            }
            idx.extend([0, 1, 2, 0, 2, 3].map(|k| first + k));
        }
        (pos, idx)
    }

    fn near(a: f64, b: f64) -> bool {
        (a - b).abs() <= 1e-6 * b.abs().max(1.0)
    }

    #[test]
    fn box_far_from_the_origin() {
        let (p, i) = cuboid([1000.0, -500.0, 250.0], [2.0, 3.0, 4.0]);
        let m = measure(&p, &i);
        assert!(near(m.volume.unwrap(), 24.0) && near(m.area, 52.0), "{m:?}");
        let c = m.centroid.unwrap();
        assert!(near(c[0], 1001.0) && near(c[1], -498.5) && near(c[2], 252.0), "{c:?}");
    }

    #[test]
    fn inside_out_box_has_the_same_volume_and_centroid() {
        let (p, mut i) = cuboid([0.0; 3], [2.0, 3.0, 4.0]);
        i.chunks_exact_mut(3).for_each(|t| t.swap(1, 2));
        let m = measure(&p, &i);
        assert!(near(m.volume.unwrap(), 24.0));
        assert!(near(m.centroid.unwrap()[2], 2.0));
    }

    #[test]
    fn fine_sphere_approaches_the_exact_values() {
        let (r, n) = (5.0f64, 200usize);
        let at = |i: usize, j: usize| {
            let (a, b) = (std::f64::consts::PI * i as f64 / n as f64, std::f64::consts::TAU * (j % (2 * n)) as f64 / (2 * n) as f64);
            let s = if i == 0 || i == n { 0.0 } else { a.sin() };
            [(r * s * b.cos()) as f32, (r * s * b.sin()) as f32, (r * a.cos()) as f32]
        };
        let (mut pos, mut idx) = (Vec::new(), Vec::new());
        for i in 0..n {
            for j in 0..2 * n {
                let f = (pos.len() / 3) as u32;
                pos.extend([at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)].concat());
                idx.extend([f, f + 1, f + 2, f, f + 2, f + 3]);
            }
        }
        let m = measure(&pos, &idx);
        let (v, a) = (4.0 / 3.0 * std::f64::consts::PI * r.powi(3), 4.0 * std::f64::consts::PI * r * r);
        assert!((m.volume.unwrap() / v - 1.0).abs() < 3e-4 && (m.area / a - 1.0).abs() < 3e-4, "{m:?}");
        assert!(m.centroid.unwrap().iter().all(|c| c.abs() < 1e-5));
    }

    #[test]
    fn missing_side_is_open_and_has_no_volume() {
        let (p, i) = cuboid([0.0; 3], [2.0, 3.0, 4.0]);
        let m = measure(&p, &i[6..]);
        assert_eq!((m.volume, m.centroid, m.open_edges, m.flipped_edges), (None, None, 4, 0));
        assert!(near(m.area, 46.0));
    }

    #[test]
    fn flipped_side_is_reported_and_has_no_volume() {
        let (p, mut i) = cuboid([0.0; 3], [2.0, 3.0, 4.0]);
        i[..6].chunks_exact_mut(3).for_each(|t| t.swap(1, 2));
        let m = measure(&p, &i);
        assert_eq!((m.volume, m.open_edges, m.flipped_edges), (None, 0, 4));
    }

    #[test]
    fn check_of_a_good_box() {
        let (p, i) = cuboid([0.0; 3], [2.0, 3.0, 4.0]);
        assert_eq!(inspect(&p, &i).1, Check { shells: 1, ..Default::default() });
    }

    #[test]
    fn check_finds_the_rim_of_a_hole() {
        let (p, i) = cuboid([0.0; 3], [2.0, 3.0, 4.0]);
        let c = inspect(&p, &i[6..]).1; // without the side at z = 0
        assert_eq!((c.shells, c.open, c.non_manifold, c.flipped, c.inside_out), (1, 4, 0, 0, false));
        assert_eq!(c.lines.len(), 4 * 6);
        assert!(c.lines.chunks(3).all(|p| p[2] == 0.0), "{:?}", c.lines);
    }

    #[test]
    fn check_finds_flipped_triangles() {
        let (p, mut i) = cuboid([0.0; 3], [2.0, 3.0, 4.0]);
        i.swap(1, 2); // one triangle
        let c = inspect(&p, &i).1;
        assert_eq!((c.open, c.non_manifold, c.flipped, c.inside_out), (0, 0, 3, false));
        i.swap(1, 2);
        i.chunks_exact_mut(3).for_each(|t| t.swap(1, 2)); // all
        let c = inspect(&p, &i).1;
        assert_eq!((c.flipped, c.inside_out, c.lines.len()), (0, true, 0));
    }

    #[test]
    fn check_finds_non_manifold_edges() {
        // Two boxes that share the edge x = 1, y = 1.
        let ((mut p, mut i), (q, j)) = (cuboid([0.0; 3], [1.0; 3]), cuboid([1.0, 1.0, 0.0], [1.0; 3]));
        let n = p.len() as u32 / 3;
        p.extend(q);
        i.extend(j.iter().map(|k| k + n));
        let c = inspect(&p, &i).1;
        assert_eq!((c.shells, c.open, c.non_manifold, c.flipped), (1, 0, 1, 0));
        assert!(c.lines.chunks(3).all(|p| p[..2] == [1.0, 1.0]));
        // A wall in the middle of nothing: one of its edges is on the first box.
        let mut p: Vec<f32> = p[..n as usize * 3].to_vec();
        p.extend([1.0, 1.0, 0.0, 1.0, 1.0, 1.0, 5.0, 5.0, 0.0]);
        let mut i = i[..36].to_vec();
        i.extend([n, n + 1, n + 2]);
        let c = inspect(&p, &i).1;
        assert_eq!((c.shells, c.open, c.non_manifold), (1, 2, 1));
    }

    #[test]
    fn check_counts_separate_shells() {
        let ((mut p, mut i), (q, j)) = (cuboid([0.0; 3], [1.0; 3]), cuboid([5.0; 3], [1.0; 3]));
        let n = p.len() as u32 / 3;
        p.extend(q);
        i.extend(j.iter().map(|k| k + n));
        assert_eq!(inspect(&p, &i).1, Check { shells: 2, ..Default::default() });
        assert_eq!(inspect(&[], &[]).1, Check::default());
    }

    #[test]
    fn nearly_equal_vertices_are_the_same() {
        let (mut p, i) = cuboid([0.0; 3], [2.0, 3.0, 4.0]);
        p[0] += 1e-6;
        assert!(near(measure(&p, &i).volume.unwrap(), 24.0));
        p[0] += 1e-2;
        assert!(measure(&p, &i).open_edges > 0);
    }

    /// The file describes a 20 x 30 x 40 box with a 10 x 10 x 10 cavity, and a
    /// rod of radius 5 and length 10 whose base is centred on (50, 0, 0).
    #[test]
    fn step_part_with_known_values() {
        let file = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/data/hollow-box-and-rod.step");
        let model = crate::load_model(&file, crate::step::Quality::parse(Some("fine")), &|_| {}).unwrap();
        let mut found: Vec<&Mass> = model.shells.iter().map(|(_, m)| &m.as_ref().unwrap().mass).collect();
        found.sort_by(|a, b| b.volume.unwrap().total_cmp(&a.volume.unwrap()));
        let [outer, cavity, rod] = found[..] else { panic!("{found:?}") };
        assert!(near(outer.volume.unwrap(), 23000.0) && near(outer.area, 5800.0) && outer.exact && !outer.void, "{outer:?}");
        // The cavity is centred on y = 10, the box on y = 15.
        assert!(near(outer.centroid.unwrap()[1], (24000.0 * 15.0 - 1000.0 * 10.0) / 23000.0), "{outer:?}");
        assert!(near(cavity.volume.unwrap(), 1000.0) && near(cavity.area, 600.0) && cavity.void, "{cavity:?}");
        // Slightly under: the mesh cuts the corners of the round side.
        let exact = std::f64::consts::PI * 250.0;
        let ratio = rod.volume.unwrap() / exact;
        assert!((0.99..=1.0).contains(&ratio) && !rod.exact && !rod.void, "{ratio} {rod:?}");
        let c = rod.centroid.unwrap();
        assert!((c[0] - 50.0).abs() < 0.01 && c[1].abs() < 0.01 && (c[2] - 5.0).abs() < 0.01, "{c:?}");
    }

    #[test]
    fn solid_with_an_open_or_missing_cavity_has_no_volume() {
        let (p, i) = cuboid([0.0; 3], [2.0, 3.0, 4.0]);
        let (q, j) = cuboid([0.5; 3], [1.0; 3]);
        for cavity in [None, Some(measure(&q, &j[6..]))] {
            let mut m = measure(&p, &i);
            m.subtract(cavity.as_ref());
            assert_eq!((m.volume, m.centroid), (None, None));
        }
    }

    #[test]
    fn empty_mesh() {
        assert_eq!(measure(&[], &[]), Mass::default());
    }
}
