//! Walks the raw STEP entity graph for the things `truck-stepio` does not
//! handle: assembly structure and placement, product names, colours and units.
//!
//! The geometry itself (shell -> faces -> surfaces) is left to truck; this
//! module only needs to know *which* shells exist, where each instance goes and
//! what it is called.

use super::xform::{Vec3, Xform};
use ruststep::ast::{DataSection, EntityInstance, Name, Parameter, Record};
use std::collections::{BTreeMap, HashMap, HashSet};

pub type Rgb = [f32; 3];

/// Index of every entity's records (one for simple instances, several for
/// complex `(A() B() C())` instances).
pub struct Graph<'a> {
    ents: HashMap<u64, Vec<&'a Record>>,
}

/// A placed body (one shell) in the assembly tree.
#[derive(Debug, Clone)]
pub struct BodyInstance {
    pub shell: u64,
    /// Solid / surface-model entity owning the shell (for colour lookup).
    pub body: u64,
    pub name: String,
    pub xform: Xform,
}

/// One node of the product structure.
#[derive(Debug, Clone, Default)]
pub struct Node {
    pub name: String,
    pub children: Vec<Node>,
    pub bodies: Vec<BodyInstance>,
    /// Its `product_definition`, if it is a product.
    pub product: Option<u64>,
    /// What the assembly calls this one of the product. KiCad writes the part's reference there, such as J1, while the
    /// product has the name of the footprint's model.
    pub occurrence: Option<String>,
}

impl Node {
    pub fn for_each_body(&self, f: &mut impl FnMut(&BodyInstance)) {
        self.bodies.iter().for_each(&mut *f);
        for c in &self.children {
            c.for_each_body(f);
        }
    }
}

// ---------------------------------------------------------------- parameters

pub fn params(r: &Record) -> &[Parameter] {
    match &r.parameter {
        Parameter::List(v) => v,
        other => std::slice::from_ref(other),
    }
}

pub(super) fn p_ref(p: &Parameter) -> Option<u64> {
    match p {
        Parameter::Ref(Name::Entity(i)) => Some(*i),
        Parameter::Typed { parameter, .. } => p_ref(parameter),
        _ => None,
    }
}

pub(super) fn p_list(p: &Parameter) -> &[Parameter] {
    match p {
        Parameter::List(v) => v,
        _ => &[],
    }
}

pub(super) fn p_refs(p: &Parameter) -> impl Iterator<Item = u64> + '_ {
    p_list(p).iter().filter_map(p_ref)
}

pub(super) fn p_str(p: &Parameter) -> Option<&str> {
    match p {
        Parameter::String(s) => Some(s),
        _ => None,
    }
}

pub(super) fn p_f64(p: &Parameter) -> Option<f64> {
    match p {
        Parameter::Real(x) => Some(*x),
        Parameter::Integer(i) => Some(*i as f64),
        Parameter::Typed { parameter, .. } => p_f64(parameter),
        _ => None,
    }
}

pub(super) fn p_enum(p: &Parameter) -> Option<&str> {
    match p {
        Parameter::Enumeration(s) => Some(s),
        _ => None,
    }
}

/// Visit every entity reference inside a (possibly nested) parameter.
fn visit_refs(p: &Parameter, f: &mut impl FnMut(u64)) {
    match p {
        Parameter::Ref(Name::Entity(i)) => f(*i),
        Parameter::List(v) => v.iter().for_each(|p| visit_refs(p, f)),
        Parameter::Typed { parameter, .. } => visit_refs(parameter, f),
        _ => {}
    }
}

/// Decodes the ISO 10303-21 string escapes (`\X2\…\X0\`, `\X\hh`, `\S\c`, `''`).
pub fn decode_step_string(s: &str) -> String {
    if !s.contains('\\') && !s.contains("''") {
        return s.trim().to_string();
    }
    let b = s.as_bytes();
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'\\' {
            let rest = &s[i..];
            if let Some(hex_body) = rest.strip_prefix("\\X2\\").or_else(|| rest.strip_prefix("\\X4\\")) {
                let width = if rest.starts_with("\\X2\\") { 4 } else { 8 };
                if let Some(end) = hex_body.find("\\X0\\") {
                    let hex = &hex_body[..end];
                    let units: Vec<u32> = hex
                        .as_bytes()
                        .chunks(width)
                        .filter_map(|c| u32::from_str_radix(std::str::from_utf8(c).ok()?, 16).ok())
                        .collect();
                    if width == 4 {
                        let u16s: Vec<u16> = units.iter().map(|&u| u as u16).collect();
                        out.push_str(&String::from_utf16_lossy(&u16s));
                    } else {
                        out.extend(units.iter().filter_map(|&u| char::from_u32(u)));
                    }
                    i += 4 + end + 4;
                    continue;
                }
            } else if let Some(h) = rest.strip_prefix("\\X\\") {
                if h.len() >= 2 {
                    if let Ok(v) = u8::from_str_radix(&h[..2], 16) {
                        out.push(v as char);
                        i += 5;
                        continue;
                    }
                }
            } else if rest.starts_with("\\S\\") && rest.len() > 3 {
                if let Some(c) = rest[3..].chars().next() {
                    out.push(char::from_u32(c as u32 + 128).unwrap_or(c));
                    i += 3 + c.len_utf8();
                    continue;
                }
            } else if rest.starts_with("\\\\") {
                out.push('\\');
                i += 2;
                continue;
            }
        } else if b[i] == b'\'' && b.get(i + 1) == Some(&b'\'') {
            out.push('\'');
            i += 2;
            continue;
        }
        let c = s[i..].chars().next().unwrap();
        out.push(c);
        i += c.len_utf8();
    }
    out.trim().to_string()
}

pub(super) fn clean_name(s: Option<&str>) -> Option<String> {
    let s = decode_step_string(s?);
    let lower = s.to_ascii_lowercase();
    // Some exporters name things after their entity id ("#295"): not useful.
    let entity_ref = s.len() > 1 && s.starts_with('#') && s[1..].bytes().all(|b| b.is_ascii_digit());
    if s.is_empty() || lower == "none" || lower == "unknown" || lower == "not specified" || lower == "$" || entity_ref {
        None
    } else {
        Some(s)
    }
}

/// The name of an occurrence. Open CASCADE writes a label such as `=>[0:1:1:3]` or `=>0:1:1:3` for one that has none.
fn occurrence_name(s: Option<&str>) -> Option<String> {
    clean_name(s).filter(|n| !n.starts_with("=>"))
}

// --------------------------------------------------------------------- graph

impl<'a> Graph<'a> {
    pub fn new(ds: &'a DataSection) -> Self {
        let mut ents = HashMap::with_capacity(ds.entities.len());
        for e in &ds.entities {
            match e {
                EntityInstance::Simple { id, record } => {
                    ents.insert(*id, vec![record]);
                }
                EntityInstance::Complex { id, subsuper } => {
                    ents.insert(*id, subsuper.0.iter().collect());
                }
            }
        }
        Graph { ents }
    }

    pub(super) fn records(&self, id: u64) -> &[&'a Record] {
        self.ents.get(&id).map(Vec::as_slice).unwrap_or(&[])
    }

    /// Parameters of the record called `name` inside entity `id`.
    pub(super) fn get(&self, id: u64, name: &str) -> Option<&'a [Parameter]> {
        self.records(id).iter().find(|r| r.name == name).map(|r| params(r))
    }

    pub(super) fn has(&self, id: u64, name: &str) -> bool {
        self.records(id).iter().any(|r| r.name == name)
    }

    /// Sorted ids, so every derived structure is deterministic.
    pub(super) fn ids(&self) -> Vec<u64> {
        let mut v: Vec<u64> = self.ents.keys().copied().collect();
        v.sort_unstable();
        v
    }

    fn triple(&self, id: u64, name: &str) -> Option<Vec3> {
        let p = self.get(id, name)?;
        let c = p_list(p.get(1)?);
        Some([
            c.first().and_then(p_f64)?,
            c.get(1).and_then(p_f64).unwrap_or(0.0),
            c.get(2).and_then(p_f64).unwrap_or(0.0),
        ])
    }

    fn point(&self, id: u64) -> Option<Vec3> {
        self.triple(id, "CARTESIAN_POINT")
    }

    fn direction(&self, id: u64) -> Option<Vec3> {
        self.triple(id, "DIRECTION")
    }

    /// `axis2_placement_3d` or `cartesian_transformation_operator_3d` -> transform.
    fn placement(&self, id: u64) -> Option<Xform> {
        if let Some(p) = self.get(id, "AXIS2_PLACEMENT_3D") {
            let origin = p.get(1).and_then(p_ref).and_then(|i| self.point(i))?;
            let axis = p.get(2).and_then(p_ref).and_then(|i| self.direction(i));
            let rdir = p.get(3).and_then(p_ref).and_then(|i| self.direction(i));
            return Some(Xform::frame(origin, axis, rdir));
        }
        let p = self
            .get(id, "CARTESIAN_TRANSFORMATION_OPERATOR_3D")
            .or_else(|| self.get(id, "CARTESIAN_TRANSFORMATION_OPERATOR"))?;
        // Trailing attributes are: axis1, axis2, local_origin, scale, axis3.
        let n = p.len();
        if n < 5 {
            return None;
        }
        let dir = |k: usize| p.get(k).and_then(p_ref).and_then(|i| self.direction(i));
        let (axis1, axis3) = (dir(n - 5), dir(n - 1));
        let origin = p.get(n - 3).and_then(p_ref).and_then(|i| self.point(i)).unwrap_or([0.0; 3]);
        let s = p.get(n - 2).and_then(p_f64).unwrap_or(1.0);
        let f = Xform::frame(origin, axis3, axis1);
        let mut m = f.m;
        for row in m.iter_mut() {
            for v in row.iter_mut().take(3) {
                *v *= s;
            }
        }
        Some(Xform { m })
    }

    /// Transform encoded by an `item_defined_transformation` (or a transformation operator).
    fn transformation(&self, id: u64) -> Option<Xform> {
        if let Some(p) = self.get(id, "ITEM_DEFINED_TRANSFORMATION") {
            // Maps transform_item_1 (in the child's space) onto
            // transform_item_2 (in the parent's space).
            let from = p.get(2).and_then(p_ref).and_then(|i| self.placement(i)).unwrap_or_default();
            let to = p.get(3).and_then(p_ref).and_then(|i| self.placement(i)).unwrap_or_default();
            return Some(to.mul(&from.inverse()));
        }
        self.placement(id)
    }

    /// `(name, items, context)` of anything that behaves like a representation.
    pub(super) fn representation_items(&self, id: u64) -> Option<(&'a [Parameter], Option<&'a str>)> {
        self.records(id).iter().find_map(|r| {
            let named = r.name == "REPRESENTATION" || r.name.ends_with("_REPRESENTATION");
            let p = params(r);
            (named && p.len() == 3 && matches!(p[1], Parameter::List(_)))
                .then(|| (p_list(&p[1]), p_str(&p[0])))
        })
    }

    /// `(rep_1, rep_2, transformation)` of a representation relationship.
    fn rep_relationship(&self, id: u64) -> Option<(u64, u64, Option<u64>)> {
        let recs = self.records(id);
        let mut reps = None;
        let mut xf = None;
        for r in recs {
            let p = params(r);
            match r.name.as_str() {
                "REPRESENTATION_RELATIONSHIP" | "SHAPE_REPRESENTATION_RELATIONSHIP" if p.len() >= 4 => {
                    reps = Some((p_ref(&p[2])?, p_ref(&p[3])?));
                    if p.len() >= 5 {
                        xf = p_ref(&p[4]);
                    }
                }
                "REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION" => {
                    if p.len() >= 5 {
                        reps = Some((p_ref(&p[2])?, p_ref(&p[3])?));
                    }
                    xf = p.last().and_then(p_ref);
                }
                _ => {}
            }
        }
        reps.map(|(a, b)| (a, b, xf))
    }

    /// Outer shell and cavity shells of every solid with cavities.
    pub fn cavities(&self) -> Vec<(u64, Vec<u64>)> {
        self.ids()
            .into_iter()
            .filter_map(|id| self.get(id, "BREP_WITH_VOIDS"))
            .filter_map(|p| {
                let voids = p_refs(p.get(2)?).map(|s| self.underlying_shell(s)).collect();
                Some((self.underlying_shell(p_ref(p.get(1)?)?), voids))
            })
            .collect()
    }

    /// Shells (and the owning body) referenced by a representation item.
    fn item_shells(&self, id: u64) -> Option<(u64, Option<String>, Vec<u64>)> {
        for r in self.records(id) {
            let p = params(r);
            let name = p.first().and_then(p_str);
            let shells: Vec<u64> = match r.name.as_str() {
                "MANIFOLD_SOLID_BREP" | "FACETED_BREP" => p.get(1).and_then(p_ref).into_iter().collect(),
                "BREP_WITH_VOIDS" => {
                    let mut v: Vec<u64> = p.get(1).and_then(p_ref).into_iter().collect();
                    if let Some(voids) = p.get(2) {
                        v.extend(p_refs(voids));
                    }
                    v
                }
                "SHELL_BASED_SURFACE_MODEL" => p.get(1).map(|l| p_refs(l).collect()).unwrap_or_default(),
                "CLOSED_SHELL" | "OPEN_SHELL" | "ORIENTED_CLOSED_SHELL" | "ORIENTED_OPEN_SHELL" => vec![id],
                _ => continue,
            };
            let shells = shells.into_iter().map(|s| self.underlying_shell(s)).collect();
            return Some((id, clean_name(name), shells));
        }
        None
    }

    /// `oriented_*_shell` -> the shell it wraps.
    fn underlying_shell(&self, id: u64) -> u64 {
        for name in ["ORIENTED_CLOSED_SHELL", "ORIENTED_OPEN_SHELL"] {
            if let Some(p) = self.get(id, name) {
                if let Some(inner) = p.get(2).and_then(p_ref) {
                    return inner;
                }
            }
        }
        id
    }

    /// The (underlying) face ids of a shell, in file order.
    pub fn shell_faces(&self, shell: u64) -> Vec<u64> {
        let p = self.get(shell, "CLOSED_SHELL").or_else(|| self.get(shell, "OPEN_SHELL"));
        let Some(p) = p else { return Vec::new() };
        p.get(1)
            .map(|l| {
                p_refs(l)
                    .map(|f| {
                        self.get(f, "ORIENTED_FACE")
                            .and_then(|op| op.get(2).and_then(p_ref))
                            .unwrap_or(f)
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    // ------------------------------------------------------------- products

    /// Parameters of the `product_definition_formation` (the version) of a product_definition.
    pub(super) fn product_formation(&self, pd: u64) -> Option<&[Parameter]> {
        let pd_params = self.get(pd, "PRODUCT_DEFINITION").or_else(|| {
            self.records(pd)
                .iter()
                .find(|r| r.name.starts_with("PRODUCT_DEFINITION"))
                .map(|r| params(r))
        })?;
        let formation = pd_params.get(2).and_then(p_ref)?;
        let version = self.records(formation).iter().find(|r| r.name.starts_with("PRODUCT_DEFINITION_FORMATION"))?;
        Some(params(version))
    }

    /// product_definition -> product name.
    fn product_definition_name(&self, pd: u64) -> Option<String> {
        let product = self.product_formation(pd)?.get(2).and_then(p_ref)?;
        let pp = self.get(product, "PRODUCT")?;
        clean_name(pp.get(1).and_then(p_str)).or_else(|| clean_name(pp.first().and_then(p_str)))
    }

    /// product_definition_shape -> product_definition (or NAUO).
    fn pds_definition(&self, pds: u64) -> Option<u64> {
        self.get(pds, "PRODUCT_DEFINITION_SHAPE")
            .or_else(|| self.get(pds, "PROPERTY_DEFINITION"))
            .and_then(|p| p.get(2).and_then(p_ref))
    }

    // ----------------------------------------------------------- assembly

    /// Builds the product tree. `known_shells` are the shells truck could
    /// read; anything else is ignored.
    pub fn assembly(&self, known_shells: &HashSet<u64>, file_name: &str) -> Node {
        let ids = self.ids();

        // 1. Representations and their items.
        let mut rep_items: BTreeMap<u64, &[Parameter]> = BTreeMap::new();
        let mut rep_label: HashMap<u64, String> = HashMap::new();
        for &id in &ids {
            if let Some((items, name)) = self.representation_items(id) {
                rep_items.insert(id, items);
                if let Some(n) = clean_name(name) {
                    rep_label.insert(id, n);
                }
            }
        }

        // 2. Product names and product_definition -> representations.
        let mut rep_product: HashMap<u64, String> = HashMap::new();
        let mut rep_definition: HashMap<u64, u64> = HashMap::new();
        let mut pd_reps: HashMap<u64, Vec<u64>> = HashMap::new();
        // Reps that are the shape of a product (as opposed to e.g. a
        // validation-property or shape-aspect representation).
        let mut product_reps: Vec<u64> = Vec::new();
        for &id in &ids {
            if let Some(p) = self.get(id, "SHAPE_DEFINITION_REPRESENTATION") {
                let (Some(pds), Some(rep)) = (p.first().and_then(p_ref), p.get(1).and_then(p_ref)) else {
                    continue;
                };
                if let Some(pd) = self.pds_definition(pds) {
                    if !self.records(pd).iter().any(|r| r.name.starts_with("PRODUCT_DEFINITION")) {
                        continue;
                    }
                    if let Some(name) = self.product_definition_name(pd) {
                        rep_product.insert(rep, name);
                    }
                    rep_definition.entry(rep).or_insert(pd);
                    pd_reps.entry(pd).or_default().push(rep);
                    product_reps.push(rep);
                }
            }
        }

        // 3. Union reps that share a coordinate space (relationships without
        //    a transformation); collect transformed parent -> child links.
        let mut uf = UnionFind::default();
        for &r in rep_items.keys() {
            uf.add(r);
        }
        let mut links: Vec<(u64, u64, Xform, u64)> = Vec::new(); // parent, child, xform, rel id
        for &id in &ids {
            let Some((r1, r2, xf)) = self.rep_relationship(id) else { continue };
            if !rep_items.contains_key(&r1) || !rep_items.contains_key(&r2) {
                continue;
            }
            match xf.and_then(|x| self.transformation(x)) {
                Some(t) => links.push((r2, r1, t, id)), // rep_1 = child, rep_2 = parent
                None => uf.union(r1, r2),
            }
        }

        // 3b. Use NAUOs to detect relationships written the other way round
        //     (rep_1 = parent). Those get flipped and their transform inverted.
        //     They also say what the assembly calls the part.
        let mut reversed: HashSet<u64> = HashSet::new();
        let mut occurrences: HashMap<u64, String> = HashMap::new();
        for &id in &ids {
            let Some(p) = self.get(id, "CONTEXT_DEPENDENT_SHAPE_REPRESENTATION") else { continue };
            let (Some(rel), Some(pds)) = (p.first().and_then(p_ref), p.get(1).and_then(p_ref)) else {
                continue;
            };
            let Some(nauo) = self.pds_definition(pds) else { continue };
            let Some(np) = self.get(nauo, "NEXT_ASSEMBLY_USAGE_OCCURRENCE") else { continue };
            if let Some(name) = occurrence_name(np.get(1).and_then(p_str)) {
                occurrences.insert(rel, name);
            }
            let Some(child_pd) = np.get(4).and_then(p_ref) else { continue };
            let Some((r1, r2, _)) = self.rep_relationship(rel) else { continue };
            let child_classes: HashSet<u64> = pd_reps
                .get(&child_pd)
                .into_iter()
                .flatten()
                .filter(|r| rep_items.contains_key(r))
                .map(|&r| uf.find(r))
                .collect();
            let c1 = rep_items.contains_key(&r1).then(|| uf.find(r1));
            let c2 = rep_items.contains_key(&r2).then(|| uf.find(r2));
            let r1_child = c1.is_some_and(|c| child_classes.contains(&c));
            let r2_child = c2.is_some_and(|c| child_classes.contains(&c));
            if r2_child && !r1_child {
                reversed.insert(rel);
            }
        }

        // 4. Class level graph.
        let mut class_items: BTreeMap<u64, Vec<u64>> = BTreeMap::new();
        let mut class_name: HashMap<u64, String> = HashMap::new();
        let mut class_product: HashMap<u64, u64> = HashMap::new();
        for (&rep, items) in &rep_items {
            let c = uf.find(rep);
            class_items.entry(c).or_default().extend(items.iter().filter_map(p_ref));
            if let Some(n) = rep_product.get(&rep) {
                class_name.entry(c).or_insert_with(|| n.clone());
            }
            if let Some(&pd) = rep_definition.get(&rep) {
                class_product.entry(c).or_insert(pd);
            }
        }
        for (&rep, label) in &rep_label {
            class_name.entry(uf.find(rep)).or_insert_with(|| label.clone());
        }

        let mut children: BTreeMap<u64, Vec<Child>> = BTreeMap::new();
        let mut has_parent: HashSet<u64> = HashSet::new();
        for (parent, child, t, rel) in links {
            let (parent, child, t) = if reversed.contains(&rel) {
                (child, parent, t.inverse())
            } else {
                (parent, child, t)
            };
            let (pc, cc) = (uf.find(parent), uf.find(child));
            if pc == cc {
                continue;
            }
            children.entry(pc).or_default().push((cc, t, occurrences.get(&rel).cloned()));
            has_parent.insert(cc);
        }
        // mapped_item: placed copy of another representation.
        for (&class, items) in &class_items {
            for &item in items {
                let Some(p) = self.get(item, "MAPPED_ITEM") else { continue };
                let Some(map) = p.get(1).and_then(p_ref).and_then(|m| self.get(m, "REPRESENTATION_MAP")) else {
                    continue;
                };
                let (Some(origin), Some(rep)) = (map.first().and_then(p_ref), map.get(1).and_then(p_ref)) else {
                    continue;
                };
                if !rep_items.contains_key(&rep) {
                    continue;
                }
                let from = self.placement(origin).unwrap_or_default();
                let to = p.get(2).and_then(p_ref).and_then(|t| self.placement(t)).unwrap_or_default();
                let cc = uf.find(rep);
                if cc != class {
                    children.entry(class).or_default().push((cc, to.mul(&from.inverse()), None));
                    has_parent.insert(cc);
                }
            }
        }

        // 5. Walk from the roots.
        let class_bodies: HashMap<u64, Vec<(u64, Option<String>, Vec<u64>)>> = class_items
            .iter()
            .map(|(&c, items)| {
                let bodies = items
                    .iter()
                    .filter_map(|&i| self.item_shells(i))
                    .map(|(b, n, s)| (b, n, s.into_iter().filter(|s| known_shells.contains(s)).collect()))
                    .filter(|(_, _, s): &(u64, Option<String>, Vec<u64>)| !s.is_empty())
                    .collect();
                (c, bodies)
            })
            .collect();

        let walker = Walker {
            children: &children,
            bodies: &class_bodies,
            names: &class_name,
            products: &class_product,
        };
        // Roots are top-level products. Parentless reps that belong to no
        // product (validation properties, shape aspects…) would only duplicate
        // geometry, so they are used only for files without product structure.
        let product_classes: HashSet<u64> = product_reps
            .iter()
            .filter(|r| rep_items.contains_key(r))
            .map(|&r| uf.find(r))
            .collect();
        let parentless: Vec<u64> = class_items.keys().copied().filter(|c| !has_parent.contains(c)).collect();
        let walk_all = |classes: &mut dyn Iterator<Item = u64>| -> Vec<Node> {
            classes
                .filter_map(|c| walker.walk(c, Xform::IDENTITY, &mut Vec::new()))
                .collect()
        };
        let mut roots = walk_all(&mut parentless.iter().copied().filter(|c| product_classes.contains(c)));
        if roots.is_empty() {
            roots = walk_all(&mut parentless.iter().copied());
        }

        // 6. Shells nobody placed (e.g. bare shells with no representation).
        let mut placed = HashSet::new();
        for r in &roots {
            r.for_each_body(&mut |b| {
                placed.insert(b.shell);
            });
        }
        let mut loose: Vec<u64> = known_shells.iter().copied().filter(|s| !placed.contains(s)).collect();
        loose.sort_unstable();
        if !loose.is_empty() {
            roots.push(Node {
                name: if roots.is_empty() { file_name.to_string() } else { "Unassigned bodies".into() },
                children: Vec::new(),
                bodies: loose
                    .into_iter()
                    .enumerate()
                    .map(|(i, s)| BodyInstance {
                        shell: s,
                        body: s,
                        name: format!("Shell {}", i + 1),
                        xform: Xform::IDENTITY,
                    })
                    .collect(),
                ..Default::default()
            });
        }

        match roots.len() {
            1 => roots.pop().unwrap(),
            _ => Node {
                name: file_name.to_string(),
                children: roots,
                ..Default::default()
            },
        }
    }

    // ------------------------------------------------------------- colours

    /// Item id (solid, shell, face, …) -> surface colour.
    pub fn colours(&self) -> HashMap<u64, Rgb> {
        let mut plain = Vec::new();
        let mut overriding = Vec::new();
        for id in self.ids() {
            for r in self.records(id) {
                match r.name.as_str() {
                    "STYLED_ITEM" => plain.push(params(r)),
                    "OVER_RIDING_STYLED_ITEM" => overriding.push(params(r)),
                    _ => {}
                }
            }
        }
        let mut out = HashMap::new();
        let mut cache = HashMap::new();
        for p in plain.into_iter().chain(overriding) {
            let (Some(styles), Some(item)) = (p.get(1), p.get(2).and_then(p_ref)) else { continue };
            let mut found = None;
            visit_refs(styles, &mut |r| {
                if found.is_none() {
                    found = self.find_colour(r, 0, &mut cache);
                }
            });
            if let Some(c) = found {
                out.insert(item, c);
            }
        }
        out
    }

    fn find_colour(&self, id: u64, depth: u32, cache: &mut HashMap<u64, Option<Rgb>>) -> Option<Rgb> {
        if depth > 12 {
            return None;
        }
        if let Some(c) = cache.get(&id) {
            return *c;
        }
        cache.insert(id, None); // cycle guard
        let mut result = None;
        for r in self.records(id) {
            let p = params(r);
            match r.name.as_str() {
                "COLOUR_RGB" if p.len() >= 4 => {
                    let c = |k: usize| p_f64(&p[k]).unwrap_or(0.8).clamp(0.0, 1.0) as f32;
                    result = Some([c(1), c(2), c(3)]);
                }
                "DRAUGHTING_PRE_DEFINED_COLOUR" => {
                    result = p.first().and_then(p_str).and_then(predefined_colour);
                }
                // Edge / point styling: not a surface colour.
                "CURVE_STYLE" | "POINT_STYLE" | "SURFACE_STYLE_BOUNDARY" | "SURFACE_STYLE_SILHOUETTE"
                | "SURFACE_STYLE_SEGMENTATION_CURVE" | "SURFACE_STYLE_CONTROL_GRID"
                | "SURFACE_STYLE_PARAMETER_LINE" => {
                    cache.insert(id, None);
                    return None;
                }
                _ => {}
            }
            if result.is_some() {
                break;
            }
        }
        if result.is_none() {
            'outer: for r in self.records(id) {
                for prm in params(r) {
                    let mut refs = Vec::new();
                    visit_refs(prm, &mut |x| refs.push(x));
                    for x in refs {
                        if let Some(c) = self.find_colour(x, depth + 1, cache) {
                            result = Some(c);
                            break 'outer;
                        }
                    }
                }
            }
        }
        cache.insert(id, result);
        result
    }

    // --------------------------------------------------------------- units

    /// Length unit of the global unit context, e.g. `mm` or `in`.
    pub fn length_unit(&self) -> Option<String> {
        for id in self.ids() {
            let Some(p) = self.get(id, "GLOBAL_UNIT_ASSIGNED_CONTEXT") else { continue };
            for unit in p.first().map(|l| p_refs(l).collect::<Vec<_>>()).unwrap_or_default() {
                if !self.has(unit, "LENGTH_UNIT") {
                    continue;
                }
                if let Some(si) = self.get(unit, "SI_UNIT") {
                    let prefix = si.first().and_then(p_enum).unwrap_or("");
                    return Some(
                        match prefix {
                            "MILLI" => "mm",
                            "CENTI" => "cm",
                            "DECI" => "dm",
                            "KILO" => "km",
                            "MICRO" => "µm",
                            "NANO" => "nm",
                            _ => "m",
                        }
                        .into(),
                    );
                }
                if let Some(cb) = self.get(unit, "CONVERSION_BASED_UNIT") {
                    let name = cb.first().and_then(p_str).unwrap_or("").to_ascii_lowercase();
                    return Some(
                        match name.as_str() {
                            "inch" | "in" => "in".into(),
                            "foot" | "ft" => "ft".into(),
                            other => other.to_string(),
                        },
                    );
                }
            }
        }
        None
    }
}

fn predefined_colour(name: &str) -> Option<Rgb> {
    Some(match name.to_ascii_lowercase().as_str() {
        "red" => [1.0, 0.0, 0.0],
        "green" => [0.0, 1.0, 0.0],
        "blue" => [0.0, 0.0, 1.0],
        "yellow" => [1.0, 1.0, 0.0],
        "magenta" => [1.0, 0.0, 1.0],
        "cyan" => [0.0, 1.0, 1.0],
        "black" => [0.0, 0.0, 0.0],
        "white" => [1.0, 1.0, 1.0],
        _ => return None,
    })
}

/// The class of a part, where it goes, and what the assembly calls it.
type Child = (u64, Xform, Option<String>);

struct Walker<'g> {
    children: &'g BTreeMap<u64, Vec<Child>>,
    bodies: &'g HashMap<u64, Vec<(u64, Option<String>, Vec<u64>)>>,
    names: &'g HashMap<u64, String>,
    products: &'g HashMap<u64, u64>,
}

impl Walker<'_> {
    fn walk(&self, class: u64, world: Xform, stack: &mut Vec<u64>) -> Option<Node> {
        if stack.contains(&class) || stack.len() > 64 {
            return None;
        }
        stack.push(class);
        let name = self.names.get(&class).cloned().unwrap_or_else(|| "Part".into());
        let mut bodies = Vec::new();
        let class_bodies = self.bodies.get(&class).map(Vec::as_slice).unwrap_or(&[]);
        let multi = class_bodies.len() > 1;
        for (bi, (body, body_name, shells)) in class_bodies.iter().enumerate() {
            let base = body_name
                .clone()
                .unwrap_or_else(|| if multi { format!("{name} · body {}", bi + 1) } else { name.clone() });
            for (si, &shell) in shells.iter().enumerate() {
                bodies.push(BodyInstance {
                    shell,
                    body: *body,
                    name: if si == 0 { base.clone() } else { format!("{base} · shell {}", si + 1) },
                    xform: world,
                });
            }
        }
        let children: Vec<Node> = self
            .children
            .get(&class)
            .into_iter()
            .flatten()
            .filter_map(|(c, t, occurrence)| {
                let node = self.walk(*c, world.mul(t), stack)?;
                Some(Node { occurrence: occurrence.clone(), ..node })
            })
            .collect();
        stack.pop();
        if bodies.is_empty() && children.is_empty() {
            return None;
        }
        // Collapse "product -> single anonymous child with the geometry".
        if bodies.is_empty() && children.len() == 1 && children[0].name == "Part" {
            let mut only = children.into_iter().next().unwrap();
            only.name = name;
            only.product = self.products.get(&class).copied().or(only.product);
            return Some(only);
        }
        Some(Node { name, children, bodies, product: self.products.get(&class).copied(), occurrence: None })
    }
}

#[derive(Default)]
struct UnionFind {
    parent: HashMap<u64, u64>,
}

impl UnionFind {
    fn add(&mut self, x: u64) {
        self.parent.entry(x).or_insert(x);
    }

    fn find(&mut self, x: u64) -> u64 {
        let mut root = *self.parent.entry(x).or_insert(x);
        while self.parent[&root] != root {
            root = self.parent[&root];
        }
        // Path compression.
        let mut cur = x;
        while self.parent[&cur] != root {
            let next = self.parent[&cur];
            self.parent.insert(cur, root);
            cur = next;
        }
        root
    }

    fn union(&mut self, a: u64, b: u64) {
        let (ra, rb) = (self.find(a), self.find(b));
        if ra != rb {
            // Keep the smaller id as root for determinism.
            let (lo, hi) = if ra < rb { (ra, rb) } else { (rb, ra) };
            self.parent.insert(hi, lo);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_escapes() {
        assert_eq!(decode_step_string("Caf\\X2\\00E9\\X0\\"), "Café");
        assert_eq!(decode_step_string("It''s"), "It's");
        assert_eq!(decode_step_string("\\X\\E9t\\X\\E9"), "été");
        assert_eq!(decode_step_string("  plain  "), "plain");
    }

    /// `tests/data/board.step` is KiCad's own export of a made-up board, with one model on J1 and U3.
    #[test]
    fn a_boards_parts_keep_their_references() {
        let file = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/data/board.step");
        let model = crate::load_model(&file, crate::step::Quality::Draft, &|_| {}).unwrap();
        let parts: Vec<_> = model.tree.children.iter().map(|n| (n.name.as_str(), n.occurrence.as_deref())).collect();
        assert_eq!(parts, [("block", Some("J1")), ("block", Some("U3")), ("board_PCB", None)]);
    }

    #[test]
    fn a_label_is_no_name() {
        assert_eq!(occurrence_name(Some("J1")).as_deref(), Some("J1"));
        assert_eq!(occurrence_name(Some("=>[0:1:1:3]")), None);
        assert_eq!(occurrence_name(Some("=>0:1:1:3")), None);
        assert_eq!(occurrence_name(Some("")), None);
    }
}
