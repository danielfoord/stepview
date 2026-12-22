//! 3MF loading: a zip package with XML models that place objects, which are
//! meshes or are put together from other objects.

use crate::step::graph::{BodyInstance, Node};
use crate::step::meta::{BodyInfo, Kind, Meta, Property};
use crate::step::xform::Xform;
use crate::step::{Model, Progress};
use crate::weld::{self, Rgb8, Soup, GREY};
use quick_xml::events::{BytesStart, Event};
use quick_xml::{Reader, XmlVersion};
use std::borrow::Cow;
use std::collections::HashMap;
use std::io::{Read, Seek};
use std::path::Path;
use std::time::Instant;
use zip::ZipArchive;

/// Bodies in the build. Objects can hold each other many times over, so a small
/// file could ask for any number.
const MAX_BODIES: usize = 200_000;
/// Objects inside each other; also ends loops.
const MAX_DEPTH: usize = 32;
/// Bytes of one unpacked model.
const MAX_XML: u64 = 2 << 30;

const START: &str = "3D/3dmodel.model";

type V3 = [f32; 3];

/// A colour and, for materials, its name.
type Paint = (Option<Rgb8>, Option<String>);

enum Shape {
    Mesh { tris: Vec<[f32; 9]>, colors: Vec<[Rgb8; 3]> },
    Components(Vec<Item>),
}

struct Object {
    name: Option<String>,
    part_number: Option<String>,
    material: Option<String>,
    shape: Shape,
}

/// An object that is placed, by the build or in another object.
struct Item {
    /// The model it is in, if that is another one.
    path: Option<String>,
    id: u32,
    xform: Xform,
}

#[derive(Default)]
struct Document {
    unit: Option<String>,
    application: Option<String>,
    objects: HashMap<u32, Object>,
    build: Vec<Item>,
}

pub fn load(path: &Path, progress: &(dyn Fn(Progress) + Sync)) -> Result<Model, String> {
    let t0 = Instant::now();
    progress(Progress::Reading);
    let file = std::fs::File::open(path).map_err(|e| format!("Could not read file: {e}"))?;
    let mut zip = ZipArchive::new(std::io::BufReader::new(file)).map_err(|e| format!("Not a 3MF file ({e})."))?;
    progress(Progress::Parsing);
    let start = start_part(&mut zip);
    let mut documents: HashMap<String, Document> = HashMap::new();
    let mut waiting = vec![start.clone()];
    while let Some(part) = waiting.pop() {
        if documents.contains_key(&part) {
            continue;
        }
        let xml = read_part(&mut zip, &part)?.ok_or_else(|| format!("The 3MF file has no `{part}`."))?;
        let doc = parse(&xml).map_err(|e| format!("3MF, in `{part}`: {e}"))?;
        let parts = doc.objects.values().flat_map(|o| match &o.shape {
            Shape::Components(c) => &c[..],
            _ => &[],
        });
        waiting.extend(parts.chain(&doc.build).filter_map(|i| i.path.clone()));
        documents.insert(part, doc);
    }

    let text = |s: Option<&std::ffi::OsStr>| s.map_or_else(|| "model".into(), |n| n.to_string_lossy().into_owned());
    let file_name = text(path.file_name());
    let stem = text(path.file_stem());
    let mut builder = Builder::new(&documents, &stem);
    let mut tree = Node { name: file_name.clone(), ..Default::default() };
    let root = &documents[&start];
    builder.only = root.build.len() == 1;
    for item in &root.build {
        builder.place(item, &start, &Xform::IDENTITY, &mut tree, 0)?;
    }
    if builder.shells.is_empty() {
        return Err("The 3MF file places no meshes.".into());
    }
    let parse_ms = t0.elapsed().as_millis();

    let t1 = Instant::now();
    let soups: Vec<Soup> = builder.shells.iter().map(|s| Soup { tris: &s.0, colors: s.1 }).collect();
    let shells = weld::meshes(&soups, progress);
    if shells.iter().all(|s| s.1.is_none()) {
        return Err("The 3MF file contains no triangles.".into());
    }
    let mesh_ms = t1.elapsed().as_millis();
    Ok(Model {
        format: "3mf",
        file_name,
        units: Some(unit(root.unit.as_deref()).into()),
        schema: Some("3MF".into()),
        originating_system: root.application.clone(),
        tree,
        shells,
        cavities: Vec::new(),
        meta: builder.meta,
        parse_ms,
        mesh_ms,
    })
}

fn unit(name: Option<&str>) -> &'static str {
    match name {
        Some("micron") => "µm",
        Some("centimeter") => "cm",
        Some("inch") => "in",
        Some("foot") => "ft",
        Some("meter") => "m",
        _ => "mm",
    }
}

// ---------------------------------------------------------------- the package

/// The model the package starts with, as its relationships say.
fn start_part<R: Read + Seek>(zip: &mut ZipArchive<R>) -> String {
    let find = |xml: &str| -> Option<String> {
        let mut reader = Reader::from_str(xml);
        loop {
            match reader.read_event().ok()? {
                Event::Start(e) | Event::Empty(e) if e.local_name().as_ref() == "Relationship" => {
                    if attr(&e, "Type").is_some_and(|t| t.ends_with("/3dmodel")) {
                        return attr(&e, "Target").map(|t| part_name(&t));
                    }
                }
                Event::Eof => return None,
                _ => {}
            }
        }
    };
    let rels = read_part(zip, "_rels/.rels").ok().flatten();
    rels.and_then(|x| find(&x)).unwrap_or_else(|| START.into())
}

fn part_name(path: &str) -> String {
    path.trim_start_matches('/').to_string()
}

fn read_part<R: Read + Seek>(zip: &mut ZipArchive<R>, name: &str) -> Result<Option<String>, String> {
    // Names in a package don't differ by case alone.
    let Some(index) = zip.index_for_name(name).or_else(|| {
        let found = zip.file_names().flatten().find(|n| n.eq_ignore_ascii_case(name)).map(|n| n.into_owned());
        found.and_then(|n| zip.index_for_name(&n))
    }) else {
        return Ok(None);
    };
    let fail = |e: &dyn std::fmt::Display| format!("Could not unpack `{name}`: {e}.");
    let entry = zip.by_index(index).map_err(|e| fail(&e))?;
    let mut bytes = Vec::new();
    entry.take(MAX_XML + 1).read_to_end(&mut bytes).map_err(|e| fail(&e))?;
    if bytes.len() as u64 > MAX_XML {
        return Err(fail(&"it is too large"));
    }
    let text = String::from_utf8(bytes).map_err(|_| fail(&"it is not UTF-8 text"))?;
    Ok(Some(match text.strip_prefix('\u{feff}') {
        Some(t) => t.to_string(),
        None => text,
    }))
}

// ------------------------------------------------------------------ the model

/// By name without its prefix: files choose their own prefixes for extensions.
fn attr<'a>(e: &'a BytesStart, name: &str) -> Option<Cow<'a, str>> {
    let mut all = e.attributes();
    let found = all.with_checks(false).flatten().find(|a| a.key.local_name().as_ref() == name)?;
    found.normalized_value(XmlVersion::Implicit1_0).ok()
}

fn number<T: std::str::FromStr>(e: &BytesStart, name: &str) -> Result<T, String> {
    let text = attr(e, name).ok_or_else(|| format!("a `{}` has no `{name}`.", e.local_name().as_ref()))?;
    text.trim().parse().map_err(|_| format!("bad number `{text}`."))
}

fn optional<T: std::str::FromStr>(e: &BytesStart, name: &str) -> Result<Option<T>, String> {
    if attr(e, name).is_none() { Ok(None) } else { number(e, name).map(Some) }
}

fn item(e: &BytesStart) -> Result<Item, String> {
    let xform = match attr(e, "transform") {
        None => Xform::IDENTITY,
        Some(t) => {
            let n: Vec<f64> = t.split_whitespace().filter_map(|x| x.parse().ok()).filter(|x: &f64| x.is_finite()).collect();
            // Row vectors: each row is where an axis goes, the last one the origin.
            let &[a, b, c, d, e, f, g, h, i, x, y, z] = &n[..] else { return Err(format!("bad transform `{t}`.")) };
            Xform::from_axes([a, b, c], [d, e, f], [g, h, i], [x, y, z])
        }
    };
    Ok(Item { path: attr(e, "path").map(|p| part_name(&p)), id: number(e, "objectid")?, xform })
}

/// `#RRGGBB` or `#RRGGBBAA`.
fn hex(s: &str) -> Option<Rgb8> {
    let s = s.trim().strip_prefix('#').filter(|s| matches!(s.len(), 6 | 8) && s.is_ascii())?;
    let at = |i: usize| u8::from_str_radix(&s[i..i + 2], 16).ok();
    Some([at(0)?, at(2)?, at(4)?])
}

/// What is known of an object while its mesh is read.
#[derive(Default)]
struct Open {
    id: u32,
    name: Option<String>,
    part_number: Option<String>,
    pid: Option<u32>,
    pindex: usize,
    points: Vec<V3>,
    tris: Vec<[f32; 9]>,
    colors: Vec<[Option<Rgb8>; 3]>,
    components: Vec<Item>,
}

fn parse(xml: &str) -> Result<Document, String> {
    let mut doc = Document::default();
    let mut paints: HashMap<u32, Vec<Paint>> = HashMap::new();
    let mut group: Option<u32> = None;
    let mut open: Option<Open> = None;
    let mut seen_model = false;
    let mut reader = Reader::from_str(xml);
    loop {
        let event = reader.read_event().map_err(|e| format!("{e}."))?;
        let empty = matches!(event, Event::Empty(_));
        match event {
            Event::Start(e) | Event::Empty(e) => match (e.local_name().as_ref(), &mut open) {
                ("vertex", Some(o)) => {
                    let mut p = [f32::NAN; 3];
                    for a in e.attributes().with_checks(false).flatten() {
                        let k = match a.key.local_name().as_ref() {
                            "x" => 0,
                            "y" => 1,
                            "z" => 2,
                            _ => continue,
                        };
                        p[k] = a.value.trim().parse().map_err(|_| format!("bad number `{}`.", a.value))?;
                    }
                    o.points.push(p);
                }
                ("triangle", Some(o)) => {
                    let (mut v, mut p, mut pid) = ([usize::MAX; 3], [None::<usize>; 3], None::<u32>);
                    for a in e.attributes().with_checks(false).flatten() {
                        let bad = |_| format!("bad number `{}`.", a.value);
                        let n = a.value.trim();
                        match a.key.local_name().as_ref() {
                            "v1" => v[0] = n.parse().map_err(bad)?,
                            "v2" => v[1] = n.parse().map_err(bad)?,
                            "v3" => v[2] = n.parse().map_err(bad)?,
                            "p1" => p[0] = Some(n.parse().map_err(bad)?),
                            "p2" => p[1] = Some(n.parse().map_err(bad)?),
                            "p3" => p[2] = Some(n.parse().map_err(bad)?),
                            "pid" => pid = Some(n.parse().map_err(bad)?),
                            _ => {}
                        }
                    }
                    let mut tri = [0.0; 9];
                    for (k, &i) in v.iter().enumerate() {
                        let q = o.points.get(i).ok_or_else(|| {
                            format!("a triangle of object {} uses a vertex that is not one of its {}.", o.id, o.points.len())
                        })?;
                        tri[3 * k..3 * k + 3].copy_from_slice(q);
                    }
                    o.tris.push(tri);
                    // Without a colour of its own it has that of the object.
                    let (pid, at) = match p[0] {
                        Some(p1) => (pid.or(o.pid), [p1, p[1].unwrap_or(p1), p[2].unwrap_or(p1)]),
                        None => (o.pid, [o.pindex; 3]),
                    };
                    let list = pid.and_then(|id| paints.get(&id));
                    o.colors.push(at.map(|i| list.and_then(|l| l.get(i)).and_then(|p| p.0)));
                }
                ("component", Some(o)) => o.components.push(item(&e)?),
                ("item", None) => doc.build.push(item(&e)?),
                ("object", None) => {
                    let text = |k: &str| attr(&e, k).map(|t| t.trim().to_string()).filter(|t| !t.is_empty());
                    let o = Open {
                        id: number(&e, "id")?,
                        name: text("name"),
                        part_number: text("partnumber"),
                        pid: optional(&e, "pid")?,
                        pindex: optional(&e, "pindex")?.unwrap_or(0),
                        ..Default::default()
                    };
                    if empty { finish(o, &paints, &mut doc) } else { open = Some(o) }
                }
                ("basematerials" | "colorgroup", None) => {
                    let id = number(&e, "id")?;
                    paints.insert(id, Vec::new());
                    group = (!empty).then_some(id);
                }
                ("base", None) => {
                    let name = attr(&e, "name").map(|n| n.trim().to_string()).filter(|n| !n.is_empty());
                    let color = attr(&e, "displaycolor").and_then(|c| hex(&c));
                    if let Some(l) = group.and_then(|g| paints.get_mut(&g)) {
                        l.push((color, name));
                    }
                }
                ("color", None) => {
                    if let Some(l) = group.and_then(|g| paints.get_mut(&g)) {
                        l.push((attr(&e, "color").and_then(|c| hex(&c)), None));
                    }
                }
                ("metadata", None) if !empty && attr(&e, "name").as_deref() == Some("Application") => {
                    let text = reader.read_text(e.name()).map_err(|e| format!("{e}."))?;
                    let text = quick_xml::escape::unescape(&text).map_err(|e| format!("{e}."))?;
                    doc.application = Some(text.trim().to_string()).filter(|t| !t.is_empty());
                }
                ("model", None) => {
                    seen_model = true;
                    doc.unit = attr(&e, "unit").map(Cow::into_owned);
                }
                _ => {}
            },
            Event::End(e) => match e.local_name().as_ref() {
                "object" => {
                    if let Some(o) = open.take() {
                        finish(o, &paints, &mut doc);
                    }
                }
                "basematerials" | "colorgroup" => group = None,
                _ => {}
            },
            Event::Eof => break,
            _ => {}
        }
    }
    if open.is_some() || !seen_model {
        return Err("the model is cut off or is not a 3MF model.".into());
    }
    Ok(doc)
}

fn finish(o: Open, paints: &HashMap<u32, Vec<Paint>>, doc: &mut Document) {
    let material = o.pid.and_then(|p| paints.get(&p)).and_then(|l| l.get(o.pindex)).and_then(|p| p.1.clone());
    let shape = if o.components.is_empty() {
        let any = o.colors.iter().flatten().any(Option::is_some);
        let colors = if any { o.colors.iter().map(|c| c.map(|c| c.unwrap_or(GREY))).collect() } else { Vec::new() };
        Shape::Mesh { tris: o.tris, colors }
    } else {
        Shape::Components(o.components)
    };
    doc.objects.insert(o.id, Object { name: o.name, part_number: o.part_number, material, shape });
}

// ------------------------------------------------------------------- the tree

struct Builder<'a> {
    documents: &'a HashMap<String, Document>,
    stem: &'a str,
    /// The build has one object, which can go by the name of the file.
    only: bool,
    /// Numbered from 1, as [`weld::meshes`] does.
    shells: Vec<(Cow<'a, [[f32; 9]]>, &'a [[Rgb8; 3]])>,
    /// Shells by document, object and, if it bends the mesh, transform.
    index: HashMap<(&'a str, u32, Option<[u64; 12]>), u64>,
    meta: Meta,
    bodies: usize,
}

impl<'a> Builder<'a> {
    fn new(documents: &'a HashMap<String, Document>, stem: &'a str) -> Self {
        Builder { documents, stem, only: false, shells: Vec::new(), index: HashMap::new(), meta: Meta::default(), bodies: 0 }
    }

    fn place(&mut self, item: &'a Item, from: &'a str, outer: &Xform, into: &mut Node, depth: usize) -> Result<(), String> {
        let from = item.path.as_deref().unwrap_or(from);
        let object = self.documents[from].objects.get(&item.id).ok_or_else(|| format!("The 3MF file has no object {} in `{from}`.", item.id))?;
        let xform = outer.mul(&item.xform);
        let name = match &object.name {
            Some(n) => n.clone(),
            None if self.only && depth == 0 => self.stem.to_string(),
            None => format!("Object {}", item.id),
        };
        match &object.shape {
            Shape::Mesh { tris, colors } => {
                self.bodies += 1;
                if self.bodies > MAX_BODIES {
                    return Err(format!("The 3MF file places more than {MAX_BODIES} bodies."));
                }
                let rigid = keeps_shape(&xform);
                let key = (from, item.id, (!rigid).then(|| std::array::from_fn(|i| xform.m[i / 4][i % 4].to_bits())));
                let id = match self.index.get(&key) {
                    Some(&id) => id,
                    None => {
                        let tris = if rigid { Cow::Borrowed(&tris[..]) } else { Cow::Owned(moved(tris, &xform)) };
                        self.shells.push((tris, colors));
                        let id = self.shells.len() as u64;
                        self.index.insert(key, id);
                        self.describe(id, object);
                        id
                    }
                };
                let xform = if rigid { xform } else { Xform::IDENTITY };
                into.bodies.push(BodyInstance { shell: id, body: id, name, xform });
            }
            Shape::Components(parts) => {
                if depth >= MAX_DEPTH {
                    return Err("The objects of the 3MF file are too deep inside each other.".into());
                }
                let mut node = Node { name, ..Default::default() };
                for part in parts {
                    self.place(part, from, &xform, &mut node, depth + 1)?;
                }
                into.children.push(node);
            }
        }
        Ok(())
    }

    fn describe(&mut self, id: u64, object: &Object) {
        let row = |kind, name: &str, value: &Option<String>| value.clone().map(|value| Property { kind, name: name.into(), value });
        let properties: Vec<_> = [
            row(Kind::Material, "Material", &object.material),
            row(Kind::User, "Part number", &object.part_number),
        ]
        .into_iter()
        .flatten()
        .collect();
        if !properties.is_empty() {
            self.meta.bodies.insert(id, BodyInfo { layers: Vec::new(), properties });
        }
    }
}

/// Moves, turns, mirrors or scales evenly, so that areas and angles follow from
/// those of the mesh.
fn keeps_shape(x: &Xform) -> bool {
    let axis = |k: usize| [x.m[0][k], x.m[1][k], x.m[2][k]];
    let dot = |a: [f64; 3], b: [f64; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    let [a, b, c] = [axis(0), axis(1), axis(2)];
    let size = dot(a, a);
    let near = |v: f64| v.abs() <= 1e-4 * size;
    size > 0.0 && near(dot(b, b) - size) && near(dot(c, c) - size) && near(dot(a, b)) && near(dot(b, c)) && near(dot(a, c))
}

fn moved(tris: &[[f32; 9]], x: &Xform) -> Vec<[f32; 9]> {
    let m = &x.m;
    let det = m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
        + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
    // Mirrored triangles go round the other way.
    let order = if det < 0.0 { [0, 2, 1] } else { [0, 1, 2] };
    tris.iter()
        .map(|t| {
            let p = order.map(|k| x.apply([t[3 * k] as f64, t[3 * k + 1] as f64, t[3 * k + 2] as f64]));
            std::array::from_fn(|k| p[k / 3][k % 3] as f32)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    const CUBE: &str = r#"<mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="1" y="1" z="0"/><vertex x="0" y="1" z="0"/><vertex x="0" y="0" z="1"/><vertex x="1" y="0" z="1"/><vertex x="1" y="1" z="1"/><vertex x="0" y="1" z="1"/></vertices><triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="3" v3="2"/><triangle v1="4" v2="5" v3="6"/><triangle v1="4" v2="6" v3="7"/><triangle v1="0" v2="1" v3="5"/><triangle v1="0" v2="5" v3="4"/><triangle v1="1" v2="2" v3="6"/><triangle v1="1" v2="6" v3="5"/><triangle v1="2" v2="3" v3="7"/><triangle v1="2" v2="7" v3="6"/><triangle v1="3" v2="0" v3="4"/><triangle v1="3" v2="4" v3="7"/></triangles></mesh>"#;
    const RELS: &str = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/main.model" Id="r0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>"#;

    fn model(head: &str, resources: &str, build: &str) -> String {
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?><model {head} xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><metadata name="Title">Test</metadata><metadata name="Application">TestCAD &amp; Co</metadata><resources>{resources}</resources><build>{build}</build></model>"#
        )
    }

    /// Loads a package with these files, called `part.3mf`.
    fn open(files: &[(&str, &str)]) -> Result<Model, String> {
        use std::sync::atomic::{AtomicUsize, Ordering};
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!("stepview-3mf-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("part.3mf");
        let mut zip = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
        for (name, text) in files {
            zip.start_file(*name, SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated)).unwrap();
            zip.write_all(text.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
        let m = load(&path, &|_| {});
        std::fs::remove_dir_all(&dir).unwrap();
        m
    }

    fn read(head: &str, resources: &str, build: &str) -> Model {
        open(&[("_rels/.rels", RELS), ("3D/main.model", &model(head, resources, build))]).unwrap()
    }

    fn mesh(m: &Model, i: usize) -> &crate::step::ShellMesh {
        m.shells[i].1.as_ref().unwrap()
    }

    #[test]
    fn reads_an_object_with_its_units_and_names() {
        let m = read(r#"unit="inch""#, &format!(r#"<object id="1" name="A &lt;b&gt;" partnumber="P-7" type="model">{CUBE}</object>"#), r#"<item objectid="1" transform="1 0 0 0 1 0 0 0 1 10 20 30"/>"#);
        assert_eq!((m.format, m.units.as_deref(), m.originating_system.as_deref()), ("3mf", Some("in"), Some("TestCAD & Co")));
        let b = &m.tree.bodies[0];
        assert_eq!((b.name.as_str(), b.xform.apply([1.0, 2.0, 3.0])), ("A <b>", [11.0, 22.0, 33.0]));
        assert_eq!((mesh(&m, 0).mass.volume, mesh(&m, 0).check.open, mesh(&m, 0).check.inside_out), (Some(1.0), 0, false));
        assert_eq!(m.meta.bodies[&b.body].properties[0].value, "P-7");
        // Millimetres unless it says otherwise; one part without a name goes by the file's.
        let m = read("", &format!(r#"<object id="1">{CUBE}</object>"#), r#"<item objectid="1"/>"#);
        assert_eq!((m.units.as_deref(), m.tree.bodies[0].name.as_str()), (Some("mm"), "part"));
    }

    #[test]
    fn objects_in_objects_are_assemblies_that_share_meshes() {
        let parts = r#"<object id="2" name="pair"><components><component objectid="1"/><component objectid="1" transform="0 1 0 -1 0 0 0 0 1 5 0 0"/></components></object>"#;
        let build = r#"<item objectid="2" transform="1 0 0 0 1 0 0 0 1 0 0 100"/><item objectid="1"/>"#;
        let m = read("", &format!(r#"<object id="1" name="cube">{CUBE}</object>{parts}"#), build);
        assert_eq!(m.shells.len(), 1);
        assert_eq!((m.tree.bodies.len(), m.tree.children.len()), (1, 1));
        let pair = &m.tree.children[0];
        assert_eq!((pair.name.as_str(), pair.bodies.len()), ("pair", 2));
        // A quarter turn about z, then to x = 5, then up with the pair.
        assert_eq!(pair.bodies[1].xform.apply([1.0, 0.0, 0.0]), [5.0, 1.0, 100.0]);
    }

    #[test]
    fn stretched_meshes_are_measured_as_stretched() {
        let build = r#"<item objectid="1" transform="-2 0 0 0 1 0 0 0 1 0 0 0"/><item objectid="1" transform="-2 0 0 0 2 0 0 0 2 0 0 0"/>"#;
        let m = read("", &format!(r#"<object id="1">{CUBE}</object>"#), build);
        // The first is a mesh of its own, and mirrored but not inside out.
        assert_eq!(m.tree.bodies[0].xform, Xform::IDENTITY);
        assert_eq!((mesh(&m, 0).mass.volume, mesh(&m, 0).mass.area, mesh(&m, 0).check.inside_out), (Some(2.0), 10.0, false));
        assert_eq!(mesh(&m, 0).bbox, [-2.0, 0.0, 0.0, 0.0, 1.0, 1.0]);
        // The second keeps its shape: placed as it is.
        assert_eq!((mesh(&m, 1).mass.volume, m.tree.bodies[1].xform.m[0][0]), (Some(1.0), -2.0));
    }

    #[test]
    fn colours_and_materials() {
        let base = r##"<basematerials id="5"><base name="PLA red" displaycolor="#FF0000"/><base name="PETG" displaycolor="#0000FF80"/></basematerials>"##;
        let own = CUBE.replacen("<triangle v1", r#"<triangle pid="5" p1="1" v1"#, 1);
        let m = read("", &format!(r#"{base}<object id="1" pid="5" pindex="0">{CUBE}</object><object id="2" pid="5" pindex="0">{own}</object><object id="3">{CUBE}</object>"#), r#"<item objectid="1"/><item objectid="2"/><item objectid="3"/>"#);
        assert_eq!((mesh(&m, 0).color, mesh(&m, 0).colors.is_none()), (Some([1.0, 0.0, 0.0]), true));
        assert_eq!(m.meta.bodies[&1].properties[0].value, "PLA red");
        let two = mesh(&m, 1);
        let of = |corner: usize| &two.colors.as_ref().unwrap()[two.indices[corner] as usize * 3..][..3];
        assert_eq!([of(0), of(3)], [&[0, 0, 255], &[255, 0, 0]]);
        assert_eq!((mesh(&m, 2).color, m.meta.bodies.contains_key(&3)), (None, false));
    }

    #[test]
    fn colour_groups_of_the_materials_extension() {
        let group = r##"<m:colorgroup id="9"><m:color color="#FF0000"/><m:color color="#00FF00"/><m:color color="#0000FFFF"/></m:colorgroup>"##;
        let own = CUBE.replacen("<triangle v1", r#"<triangle pid="9" p1="0" p2="1" p3="2" v1"#, 1);
        let m = read(r#"xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02""#, &format!(r#"{group}<object id="1">{own}</object>"#), r#"<item objectid="1"/>"#);
        let s = mesh(&m, 0);
        let of = |corner: usize| &s.colors.as_ref().unwrap()[s.indices[corner] as usize * 3..][..3];
        assert_eq!([of(0), of(1), of(2), of(3)], [&[255, 0, 0][..], &[0, 255, 0], &[0, 0, 255], &GREY]);
    }

    /// The production extension, which slicers write: each object in a file of its own.
    #[test]
    fn objects_in_other_models_of_the_package() {
        let main = model(
            r#"xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06""#,
            r#"<object id="8" name="all"><components><component p:path="/3D/Objects/a.model" objectid="1"/><component p:path="/3D/Objects/b.model" objectid="1"/></components></object>"#,
            r#"<item objectid="8"/>"#,
        );
        let part = |name: &str| model("", &format!(r#"<object id="1" name="{name}">{CUBE}</object>"#), "");
        let m = open(&[("_rels/.rels", RELS), ("3D/main.model", &main), ("3D/Objects/A.model", &part("a")), ("3D/Objects/b.model", &part("b"))]).unwrap();
        let names: Vec<_> = m.tree.children[0].bodies.iter().map(|b| b.name.as_str()).collect();
        assert_eq!((names, m.shells.len()), (vec!["a", "b"], 2));
    }

    #[test]
    fn broken_files_are_errors() {
        let err = |files: &[(&str, &str)]| open(files).err().unwrap();
        let of = |resources: &str, build: &str| err(&[("3D/3dmodel.model", &model("", resources, build))]);
        assert!(err(&[("readme.txt", "hello")]).contains("no `3D/3dmodel.model`"));
        assert!(err(&[(START, "<model><resources>")]).contains("no meshes"));
        assert!(err(&[(START, "<html></html>")]).contains("not a 3MF model"));
        assert!(err(&[(START, "<model><object id=\"1\"><mesh>")]).contains("cut off"));
        assert!(of("", r#"<item objectid="4"/>"#).contains("no object 4"));
        assert!(of(&format!(r#"<object id="1">{}</object>"#, CUBE.replace("v1=\"3\"", "v1=\"30\"")), "").contains("not one of its 8"));
        assert!(of(&format!(r#"<object id="1">{CUBE}</object>"#), r#"<item objectid="1" transform="1 0 0"/>"#).contains("bad transform"));
        assert!(of(r#"<object id="1"><mesh/></object>"#, r#"<item objectid="1"/>"#).contains("no triangles"));
        let file = std::env::temp_dir().join(format!("stepview-3mf-{}.3mf", std::process::id()));
        std::fs::write(&file, "not a zip").unwrap();
        assert!(load(&file, &|_| {}).err().unwrap().contains("Not a 3MF file"));
        std::fs::remove_file(&file).unwrap();
    }

    #[test]
    fn loops_and_floods_of_objects_end() {
        let loops = r#"<object id="1"><components><component objectid="1"/></components></object>"#;
        let err = open(&[(START, &model("", loops, r#"<item objectid="1"/>"#))]).err().unwrap();
        assert!(err.contains("too deep"), "{err}");
        // Each holds the one before ten times: 10^9 bodies.
        let mut all = format!(r#"<object id="1">{CUBE}</object>"#);
        for id in 2..=10 {
            let parts = format!(r#"<component objectid="{}"/>"#, id - 1).repeat(10);
            all += &format!(r#"<object id="{id}"><components>{parts}</components></object>"#);
        }
        let err = open(&[(START, &model("", &all, r#"<item objectid="10"/>"#))]).err().unwrap();
        assert!(err.contains("more than 200000 bodies"), "{err}");
    }
}
