//! Packs a [`Model`] into one binary buffer for the webview:
//!
//! ```text
//! "STPV" | u32 json_len | json (padded to 4) | blob
//! ```
//!
//! The JSON describes the tree and, for every shell, `[byte_offset, length]`
//! pairs into the blob, so the frontend can wrap typed arrays around it
//! without copying.

use super::graph::Node;
use super::meta::{BodyInfo, Meta, Product};
use super::{Model, ShellMesh};
use crate::mass::{Check, Mass};
use serde::Serialize;
use std::collections::HashMap;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Header<'a> {
    format: &'a str,
    file_name: &'a str,
    units: Option<&'a str>,
    schema: Option<&'a str>,
    originating_system: Option<&'a str>,
    parse_ms: u128,
    mesh_ms: u128,
    failed_shells: usize,
    /// How many bodies the tree has, with those that failed.
    bodies: usize,
    shells: Vec<ShellHeader<'a>>,
    products: Vec<&'a Product>,
    body_infos: Vec<&'a BodyInfo>,
    tree: TreeNode,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ShellHeader<'a> {
    step_id: u64,
    color: Option<[f32; 3]>,
    faces: usize,
    failed_faces: usize,
    bbox: [f32; 6],
    mass: &'a Mass,
    check: CheckHeader,
    positions: [usize; 2],
    normals: [usize; 2],
    indices: [usize; 2],
    colors: Option<[usize; 2]>,
    edges: [usize; 2],
    face_ranges: [usize; 2],
    face_geoms: [usize; 2],
}

/// [`Check`], with its lines in the blob.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CheckHeader {
    shells: usize,
    open: usize,
    non_manifold: usize,
    flipped: usize,
    inside_out: bool,
    dropped: usize,
    lines: [usize; 2],
}

#[derive(Serialize)]
struct TreeNode {
    name: String,
    children: Vec<TreeNode>,
    instances: Vec<Instance>,
    /// Index into the products.
    #[serde(skip_serializing_if = "Option::is_none")]
    product: Option<usize>,
    /// [`Node::occurrence`]
    #[serde(skip_serializing_if = "Option::is_none")]
    occurrence: Option<String>,
}

#[derive(Serialize)]
struct Instance {
    /// Its number in [`Node::for_each_body`], for exporting it.
    body: usize,
    shell: usize,
    name: String,
    matrix: [f64; 16],
    /// Index into the body infos.
    #[serde(skip_serializing_if = "Option::is_none")]
    info: Option<usize>,
}

#[derive(Default)]
struct Blob(Vec<u8>);

impl Blob {
    fn push_bytes(&mut self, b: &[u8], len: usize) -> [usize; 2] {
        let off = self.0.len();
        self.0.extend_from_slice(b);
        while self.0.len() % 4 != 0 {
            self.0.push(0);
        }
        [off, len]
    }

    fn f32s(&mut self, v: &[f32]) -> [usize; 2] {
        let bytes: Vec<u8> = v.iter().flat_map(|x| x.to_le_bytes()).collect();
        self.push_bytes(&bytes, v.len())
    }

    fn u32s(&mut self, v: &[u32]) -> [usize; 2] {
        let bytes: Vec<u8> = v.iter().flat_map(|x| x.to_le_bytes()).collect();
        self.push_bytes(&bytes, v.len())
    }
}

pub fn pack(model: &Model) -> Vec<u8> {
    let mut blob = Blob::default();
    let mut shells = Vec::new();
    let mut index_of: HashMap<u64, usize> = HashMap::new();
    let mut failed_shells = 0;

    for (id, mesh) in &model.shells {
        let Some(m) = mesh else {
            failed_shells += 1;
            continue;
        };
        index_of.insert(*id, shells.len());
        shells.push(shell_header(*id, m, &mut blob));
    }

    let mut bodies = 0;
    let numbers = Numbers::of(&index_of, &model.meta);
    let tree = tree_node(&model.tree, &numbers, &mut bodies);
    let header = Header {
        format: model.format,
        file_name: &model.file_name,
        units: model.units.as_deref(),
        schema: model.schema.as_deref(),
        originating_system: model.originating_system.as_deref(),
        parse_ms: model.parse_ms,
        mesh_ms: model.mesh_ms,
        failed_shells,
        bodies,
        shells,
        products: model.meta.products.values().collect(),
        body_infos: model.meta.bodies.values().collect(),
        tree,
    };
    let json = serde_json::to_vec(&header).expect("header serialises");

    let mut out = Vec::with_capacity(8 + json.len() + 4 + blob.0.len());
    out.extend_from_slice(b"STPV");
    out.extend_from_slice(&(json.len() as u32).to_le_bytes());
    out.extend_from_slice(&json);
    while out.len() % 4 != 0 {
        out.push(b' ');
    }
    out.extend_from_slice(&blob.0);
    out
}

fn check_header(c: &Check, blob: &mut Blob) -> CheckHeader {
    CheckHeader {
        shells: c.shells,
        open: c.open,
        non_manifold: c.non_manifold,
        flipped: c.flipped,
        inside_out: c.inside_out,
        dropped: c.dropped,
        lines: blob.f32s(&c.lines),
    }
}

fn shell_header<'a>(step_id: u64, m: &'a ShellMesh, blob: &mut Blob) -> ShellHeader<'a> {
    let face_ranges: Vec<u32> = m.face_ranges.iter().flatten().copied().collect();
    ShellHeader {
        step_id,
        color: m.color,
        faces: m.faces,
        failed_faces: m.failed_faces,
        bbox: m.bbox,
        mass: &m.mass,
        check: check_header(&m.check, blob),
        positions: blob.f32s(&m.positions),
        normals: blob.f32s(&m.normals),
        indices: blob.u32s(&m.indices),
        colors: m.colors.as_ref().map(|c| blob.push_bytes(c, c.len())),
        edges: blob.f32s(&m.edges),
        face_ranges: blob.u32s(&face_ranges),
        face_geoms: blob.f32s(&m.face_geoms),
    }
}

/// Where things are in the lists of the header, by their STEP id.
struct Numbers<'a> {
    shells: &'a HashMap<u64, usize>,
    products: HashMap<u64, usize>,
    infos: HashMap<u64, usize>,
}

impl<'a> Numbers<'a> {
    fn of(shells: &'a HashMap<u64, usize>, meta: &Meta) -> Self {
        Numbers {
            shells,
            products: meta.products.keys().enumerate().map(|(i, &id)| (id, i)).collect(),
            infos: meta.bodies.keys().enumerate().map(|(i, &id)| (id, i)).collect(),
        }
    }
}

/// `next` numbers the bodies in the order of [`Node::for_each_body`]: a node's own first.
fn tree_node(n: &Node, numbers: &Numbers, next: &mut usize) -> TreeNode {
    let first = *next;
    *next += n.bodies.len();
    let instances = n
        .bodies
        .iter()
        .enumerate()
        .filter_map(|(i, b)| {
            Some(Instance {
                body: first + i,
                shell: *numbers.shells.get(&b.shell)?,
                name: b.name.clone(),
                matrix: b.xform.to_column_major(),
                info: numbers.infos.get(&b.body).copied(),
            })
        })
        .collect();
    TreeNode {
        name: n.name.clone(),
        children: n.children.iter().map(|c| tree_node(c, numbers, next)).collect(),
        instances,
        product: n.product.and_then(|p| numbers.products.get(&p).copied()),
        occurrence: n.occurrence.clone(),
    }
}
