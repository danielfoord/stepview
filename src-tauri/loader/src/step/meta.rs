//! Data about products and bodies that isn't geometry: ids, descriptions,
//! materials, properties and layers.

use super::graph::{clean_name, p_enum, p_f64, p_list, p_ref, p_refs, p_str, params, Graph, Node};
use ruststep::ast::Parameter;
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Material,
    /// Any attribute the author or the CAD system added.
    User,
    /// What the CAD system measured, to check an import against.
    Validation,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Property {
    pub kind: Kind,
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Product {
    /// The part number.
    pub id: Option<String>,
    pub name: Option<String>,
    pub description: Option<String>,
    pub revision: Option<String>,
    pub properties: Vec<Property>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct BodyInfo {
    pub layers: Vec<String>,
    pub properties: Vec<Property>,
}

#[derive(Debug, Default)]
pub struct Meta {
    /// By `product_definition`.
    pub products: BTreeMap<u64, Product>,
    /// By [`super::graph::BodyInstance::body`]; only those there is something to say about.
    pub bodies: BTreeMap<u64, BodyInfo>,
}

/// What a property belongs to.
#[derive(Clone, Copy)]
enum Owner {
    Product(u64),
    Aspect(u64),
}

impl Meta {
    /// Of the products and bodies that are in the tree.
    pub fn read(graph: &Graph, tree: &Node) -> Meta {
        let mut meta = Meta::default();
        collect_products(tree, &mut meta.products);
        for (&pd, product) in meta.products.iter_mut() {
            *product = graph.product(pd);
        }
        // Layers and styles can name a body, its shell, or a representation with it.
        let mut body_of: HashMap<u64, Vec<u64>> = HashMap::new();
        tree.for_each_body(&mut |b| {
            body_of.insert(b.body, vec![b.body]);
            body_of.insert(b.shell, vec![b.body]);
        });
        let ids = graph.ids();
        for &id in &ids {
            if let Some((items, _)) = graph.representation_items(id) {
                let bodies: Vec<u64> = items
                    .iter()
                    .filter_map(p_ref)
                    .filter(|i| body_of.get(i).is_some_and(|b| b[..] == [*i]))
                    .collect();
                if !bodies.is_empty() {
                    body_of.insert(id, bodies);
                }
            }
        }

        // The representations of shape aspects say which bodies those are.
        let mut aspect_reps: HashMap<u64, Vec<u64>> = HashMap::new();
        for &id in &ids {
            let Some(p) = graph.get(id, "SHAPE_DEFINITION_REPRESENTATION") else { continue };
            let (Some(def), Some(rep)) = (p.first().and_then(p_ref), p.get(1).and_then(p_ref)) else { continue };
            if let Some(Owner::Aspect(a)) = graph.owner(def, 0) {
                aspect_reps.entry(a).or_default().push(rep);
            }
        }

        // Raw materials can be products of their own, that parts are made from.
        let mut parts_of: HashMap<u64, Vec<u64>> = HashMap::new();
        for &id in &ids {
            let Some(p) = graph.get(id, "MAKE_FROM_USAGE_OPTION") else { continue };
            let (Some(part), Some(stock)) = (p.get(3).and_then(p_ref), p.get(4).and_then(p_ref)) else { continue };
            let Some(product) = meta.products.get_mut(&part) else { continue };
            let raw = graph.product(stock);
            if let Some(value) = joined(raw.id, raw.name) {
                add(&mut product.properties, Property { kind: Kind::Material, name: "Material".into(), value });
            }
            parts_of.entry(stock).or_default().push(part);
        }
        for &id in &ids {
            let Some(p) = graph.get(id, "MATERIAL_DESIGNATION") else { continue };
            let Some(value) = clean_name(p.first().and_then(p_str)) else { continue };
            for part in p.get(1).into_iter().flat_map(p_refs) {
                if let Some(product) = meta.products.get_mut(&part) {
                    add(
                        &mut product.properties,
                        Property { kind: Kind::Material, name: "Material".into(), value: value.clone() },
                    );
                }
            }
        }

        for &id in &ids {
            let Some(p) = graph.get(id, "PROPERTY_DEFINITION_REPRESENTATION") else { continue };
            let (Some(def), Some(rep)) = (p.first().and_then(p_ref), p.get(1).and_then(p_ref)) else { continue };
            let found = graph.properties(def, rep);
            if found.is_empty() {
                continue;
            }
            match graph.owner(def, 0) {
                Some(Owner::Product(pd)) => {
                    let own = [pd];
                    for part in parts_of.get(&pd).map_or(&own[..], Vec::as_slice) {
                        if let Some(product) = meta.products.get_mut(part) {
                            found.iter().for_each(|f| add(&mut product.properties, f.clone()));
                        }
                    }
                }
                Some(Owner::Aspect(a)) => {
                    let reps = aspect_reps.get(&a).into_iter().flatten();
                    let bodies: HashSet<u64> = reps.filter_map(|r| body_of.get(r)).flatten().copied().collect();
                    for body in bodies {
                        let info = meta.bodies.entry(body).or_default();
                        found.iter().for_each(|f| add(&mut info.properties, f.clone()));
                    }
                }
                None => {}
            }
        }

        for &id in &ids {
            let Some(p) = graph.get(id, "PRESENTATION_LAYER_ASSIGNMENT") else { continue };
            let (name, text) = (p.first().and_then(p_str), p.get(1).and_then(p_str));
            let name = clean_name(name);
            // "010" with "layer 010" says nothing more.
            let text = clean_name(text).filter(|t| !name.as_deref().is_some_and(|n| t.ends_with(n)));
            let Some(layer) = joined(name, text) else { continue };
            for item in p.get(2).into_iter().flat_map(p_refs) {
                let item = graph.get(item, "STYLED_ITEM").and_then(|s| s.get(2).and_then(p_ref)).unwrap_or(item);
                for &body in body_of.get(&item).into_iter().flatten() {
                    let layers = &mut meta.bodies.entry(body).or_default().layers;
                    if !layers.contains(&layer) {
                        layers.push(layer.clone());
                    }
                }
            }
        }
        let bodies = meta.bodies.values_mut().map(|b| &mut b.properties);
        for list in meta.products.values_mut().map(|p| &mut p.properties).chain(bodies) {
            list.sort_by_key(|p| ORDER.iter().position(|&n| n == p.name).unwrap_or(ORDER.len()));
        }
        meta
    }
}

/// Files have these in any order; the rest stays as it is, after them.
const ORDER: [&str; 5] = ["Material", "Density", "Volume", "Surface area", "Centroid in part"];

fn collect_products(node: &Node, out: &mut BTreeMap<u64, Product>) {
    if let Some(pd) = node.product {
        out.entry(pd).or_default();
    }
    node.children.iter().for_each(|c| collect_products(c, out));
}

fn add(to: &mut Vec<Property>, p: Property) {
    if !to.contains(&p) {
        to.push(p);
    }
}

/// `a (b)`, or whichever there is.
fn joined(a: Option<String>, b: Option<String>) -> Option<String> {
    match (a, b) {
        (Some(a), Some(b)) if !a.eq_ignore_ascii_case(&b) => Some(format!("{a} ({b})")),
        (a, b) => a.or(b),
    }
}

impl Graph<'_> {
    fn product(&self, pd: u64) -> Product {
        let formation = self.product_formation(pd);
        let p = formation.and_then(|f| f.get(2)).and_then(p_ref).and_then(|i| self.get(i, "PRODUCT")).unwrap_or(&[]);
        let text = |k: usize| clean_name(p.get(k).and_then(p_str));
        Product {
            id: text(0),
            name: text(1),
            description: text(2),
            revision: formation.and_then(|f| clean_name(f.first().and_then(p_str))),
            properties: Vec::new(),
        }
    }

    /// Follows a definition to the product or part of a shape that it describes.
    fn owner(&self, id: u64, depth: u32) -> Option<Owner> {
        for r in self.records(id) {
            match r.name.as_str() {
                "SHAPE_ASPECT" => return Some(Owner::Aspect(id)),
                "PROPERTY_DEFINITION" | "PRODUCT_DEFINITION_SHAPE" if depth < 8 => {
                    return self.owner(params(r).get(2).and_then(p_ref)?, depth + 1);
                }
                "PRODUCT_DEFINITION" | "PRODUCT_DEFINITION_WITH_ASSOCIATED_DOCUMENTS" => return Some(Owner::Product(id)),
                _ => {}
            }
        }
        None
    }

    /// The values that representation `rep` gives to `property_definition` `def`.
    fn properties(&self, def: u64, rep: u64) -> Vec<Property> {
        let Some(p) = self.get(def, "PROPERTY_DEFINITION") else { return Vec::new() };
        let Some((items, _)) = self.representation_items(rep) else { return Vec::new() };
        let name = clean_name(p.first().and_then(p_str));
        let about = clean_name(p.get(1).and_then(p_str));
        // Written with spaces or, by Open CASCADE, sometimes with underscores.
        let key = name.as_deref().unwrap_or("").to_ascii_lowercase().replace('_', " ");
        let kind = match key.as_str() {
            "material property" => Kind::Material,
            k if k.ends_with("validation property") => Kind::Validation,
            _ => Kind::User,
        };
        let items: Vec<u64> = items.iter().filter_map(p_ref).collect();
        let mut out = Vec::new();
        for &item in &items {
            let Some(value) = self.item_value(item, kind) else { continue };
            let label = clean_name(value.label.as_deref());
            let named = |s: &str| Property { kind, name: s.into(), value: value.text.clone() };
            out.push(match kind {
                // The name of the material is the name of the item.
                Kind::Material if value.descriptive && about.as_deref().map_or(true, |a| a.eq_ignore_ascii_case("material name")) => {
                    let text = Some(value.text.clone()).filter(|t| !t.is_empty());
                    let Some(value) = joined(label, text) else { continue };
                    Property { kind, name: "Material".into(), value }
                }
                Kind::Material => named(&capital(about.as_deref().or(label.as_deref()).unwrap_or("Property"))),
                Kind::Validation => match value.measure.as_deref() {
                    Some("VOLUME_MEASURE") => named("Volume"),
                    Some("AREA_MEASURE") => named("Surface area"),
                    Some("CARTESIAN_POINT") if key.starts_with("assembly") => named("Centroid of children"),
                    Some("CARTESIAN_POINT") => named("Centroid in part"),
                    _ => named(&capital(label.as_deref().or(about.as_deref()).unwrap_or("Property"))),
                },
                // One item goes by the name of the property, several by their own.
                Kind::User => {
                    let best = if items.len() > 1 { label.as_ref().or(name.as_ref()) } else { name.as_ref().or(label.as_ref()) };
                    named(best.or(about.as_ref()).map_or("Property", String::as_str))
                }
            });
        }
        out.retain(|p| !p.value.is_empty());
        out
    }

    fn item_value(&self, id: u64, kind: Kind) -> Option<Value> {
        // Simple instances have the name first; in complex ones it is apart.
        let complex = self.records(id).len() > 1;
        let own_name = self.get(id, "REPRESENTATION_ITEM").and_then(|p| p.first()).and_then(p_str).map(str::to_string);
        for r in self.records(id) {
            let p = params(r);
            let (label, rest) = if complex { (own_name.clone(), p) } else { (p.first().and_then(p_str).map(str::to_string), p.get(1..).unwrap_or(&[])) };
            let plain = |text: String| Some(Value { label: label.clone(), text, measure: None, descriptive: false });
            match r.name.as_str() {
                "DESCRIPTIVE_REPRESENTATION_ITEM" => {
                    let text = clean_name(rest.first().and_then(p_str)).unwrap_or_default();
                    return Some(Value { label, text, measure: None, descriptive: true });
                }
                "MEASURE_WITH_UNIT" | "MEASURE_REPRESENTATION_ITEM" if !rest.is_empty() => {
                    let measure = match &rest[0] {
                        Parameter::Typed { keyword, .. } => Some(keyword.clone()),
                        _ => None,
                    };
                    let unit = rest.get(1).and_then(p_ref).map(|u| self.unit(u, kind == Kind::Material)).unwrap_or_default();
                    let mut text = scalar(&rest[0])?;
                    if !unit.is_empty() {
                        text = if unit == "°" { format!("{text}°") } else { format!("{text} {unit}") };
                    }
                    return Some(Value { label, text, measure, descriptive: false });
                }
                "VALUE_REPRESENTATION_ITEM" | "INTEGER_REPRESENTATION_ITEM" | "REAL_REPRESENTATION_ITEM"
                | "BOOLEAN_REPRESENTATION_ITEM" | "INT_LITERAL" | "REAL_LITERAL" | "BOOLEAN_LITERAL" | "LITERAL_NUMBER"
                    if !rest.is_empty() =>
                {
                    return plain(scalar(&rest[0])?);
                }
                "CARTESIAN_POINT" if kind == Kind::Validation => {
                    let at: Vec<f64> = p_list(rest.first()?).iter().filter_map(p_f64).collect();
                    // Rounding errors next to the other coordinates.
                    let tiny = at.iter().fold(0.0f64, |m, v| m.max(v.abs())) * 1e-9;
                    let at: Vec<String> = at.iter().map(|&v| number(if v.abs() < tiny { 0.0 } else { v })).collect();
                    return Some(Value { label, text: at.join(", "), measure: Some("CARTESIAN_POINT".into()), descriptive: false });
                }
                _ => {}
            }
        }
        None
    }

    /// A unit as text, such as `kg/m³`; empty if it has none.
    fn unit(&self, id: u64, material: bool) -> String {
        let Some(p) = self.get(id, "DERIVED_UNIT") else { return self.named_unit(id) };
        let mut parts: Vec<(u64, f64)> = p
            .first()
            .into_iter()
            .flat_map(p_refs)
            .filter_map(|e| {
                let e = self.get(e, "DERIVED_UNIT_ELEMENT")?;
                Some((e.first().and_then(p_ref)?, e.get(1).and_then(p_f64)?))
            })
            .collect();
        // Open CASCADE writes the unit of a density as mass³·length².
        if let (true, [(mass, 3.0), (length, 2.0)]) = (material, &parts[..]) {
            if self.has(*mass, "MASS_UNIT") && self.has(*length, "LENGTH_UNIT") {
                parts = vec![(*mass, 1.0), (*length, -3.0)];
            }
        }
        let side = |sign: f64| -> Vec<String> {
            let powers = parts.iter().filter(|(_, e)| e * sign > 0.0);
            powers.map(|(u, e)| format!("{}{}", self.named_unit(*u), power(e.abs()))).filter(|s| !s.is_empty()).collect()
        };
        let (over, under) = (side(1.0).join("·"), side(-1.0));
        match (over.is_empty(), under.len()) {
            (_, 0) => over,
            (true, _) => format!("1/{}", under.join("·")),
            (false, 1) => format!("{over}/{}", under[0]),
            (false, _) => format!("{over}/({})", under.join("·")),
        }
    }

    fn named_unit(&self, id: u64) -> String {
        if let Some(p) = self.get(id, "CONVERSION_BASED_UNIT").or_else(|| self.get(id, "CONTEXT_DEPENDENT_UNIT")) {
            let name = p.iter().find_map(p_str).unwrap_or("").to_ascii_lowercase();
            return match name.as_str() {
                "inch" => "in",
                "foot" => "ft",
                "pound" => "lb",
                "degree" | "degrees" => "°",
                "ounce" => "oz",
                other => other,
            }
            .into();
        }
        let Some(p) = self.get(id, "SI_UNIT") else { return String::new() };
        let prefix = match p.len().checked_sub(2).and_then(|i| p_enum(&p[i])).unwrap_or("") {
            "GIGA" => "G",
            "MEGA" => "M",
            "KILO" => "k",
            "DECI" => "d",
            "CENTI" => "c",
            "MILLI" => "m",
            "MICRO" => "µ",
            "NANO" => "n",
            _ => "",
        };
        let name = p.last().and_then(p_enum).unwrap_or("");
        let unit = match name {
            "METRE" => "m",
            "GRAM" => "g",
            "SECOND" => "s",
            "AMPERE" => "A",
            "KELVIN" => "K",
            "MOLE" => "mol",
            "CANDELA" => "cd",
            "RADIAN" => "rad",
            "STERADIAN" => "sr",
            "HERTZ" => "Hz",
            "NEWTON" => "N",
            "PASCAL" => "Pa",
            "JOULE" => "J",
            "WATT" => "W",
            "VOLT" => "V",
            "OHM" => "Ω",
            "DEGREE_CELSIUS" => "°C",
            other => return format!("{prefix}{}", other.to_ascii_lowercase().replace('_', " ")),
        };
        format!("{prefix}{unit}")
    }
}

struct Value {
    label: Option<String>,
    text: String,
    /// The type of a measured value, such as `VOLUME_MEASURE`.
    measure: Option<String>,
    descriptive: bool,
}

fn scalar(p: &Parameter) -> Option<String> {
    match p {
        Parameter::Typed { parameter, .. } => scalar(parameter),
        // Some writers put the value in a list of one.
        Parameter::List(v) if v.len() == 1 => scalar(&v[0]),
        Parameter::String(s) => clean_name(Some(s)),
        Parameter::Integer(i) => Some(i.to_string()),
        Parameter::Real(x) => Some(number(*x)),
        Parameter::Enumeration(e) => Some(match e.as_str() {
            "T" | "TRUE" => "yes".into(),
            "F" | "FALSE" => "no".into(),
            other => other.to_ascii_lowercase(),
        }),
        _ => None,
    }
}

/// Six significant digits, without trailing zeros.
fn number(x: f64) -> String {
    if x == 0.0 || !x.is_finite() {
        return if x == 0.0 { "0".into() } else { x.to_string() };
    }
    let size = x.abs().log10().floor() as i32;
    if !(-6..15).contains(&size) {
        return format!("{:e}", format!("{x:.5e}").parse::<f64>().unwrap_or(x));
    }
    let s = format!("{x:.*}", (5 - size).max(0) as usize);
    if s.contains('.') { s.trim_end_matches('0').trim_end_matches('.').into() } else { s }
}

fn power(e: f64) -> String {
    match e {
        e if e == 1.0 => String::new(),
        e if e == 2.0 => "²".into(),
        e if e == 3.0 => "³".into(),
        e => format!("^{}", number(e)),
    }
}

fn capital(s: &str) -> String {
    let mut c = s.chars();
    c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::step::graph::BodyInstance;
    use crate::step::{self, xform::Xform, Quality};

    const BASE: &str = include_str!("../../tests/data/hollow-box-and-rod.step");
    const EXTRA: &str = include_str!("../../tests/data/metadata.txt");

    /// The sample with more entities, and its product given these attributes.
    fn read(extra: &str, product: &str) -> Meta {
        let text = BASE
            .replace("PRODUCT('masses','masses',''", &format!("PRODUCT({product}"))
            .replace("PRODUCT_DEFINITION_FORMATION(''", "PRODUCT_DEFINITION_FORMATION('B'")
            .replace("ENDSEC;\nEND-ISO", &format!("{extra}\nENDSEC;\nEND-ISO"));
        let exchange = ruststep::parser::parse(&text).unwrap();
        let graph = Graph::new(&exchange.data[0]);
        let body = |body, shell| BodyInstance { shell, body, name: String::new(), xform: Xform::IDENTITY };
        let tree = Node { bodies: vec![body(300, 149), body(300, 298), body(353, 352)], product: Some(359), ..Default::default() };
        Meta::read(&graph, &tree)
    }

    fn shown(p: &[Property], kind: Kind) -> Vec<String> {
        p.iter().filter(|p| p.kind == kind).map(|p| format!("{}: {}", p.name, p.value)).collect()
    }

    #[test]
    fn reads_id_name_description_and_revision() {
        let meta = read("", "'P-100','Housing','Lower \\X2\\00BD\\X0\\'");
        let p = &meta.products[&359];
        assert_eq!(p.id.as_deref(), Some("P-100"));
        assert_eq!(p.name.as_deref(), Some("Housing"));
        assert_eq!(p.description.as_deref(), Some("Lower ½"));
        assert_eq!(p.revision.as_deref(), Some("B"));
        assert!(p.properties.is_empty() && meta.bodies.is_empty());
    }

    #[test]
    fn placeholders_are_left_out() {
        let p = &read("", "'P-100','','None'").products[&359];
        assert_eq!((p.name.as_deref(), p.description.as_deref()), (None, None));
    }

    #[test]
    fn reads_materials_and_density() {
        let meta = read(EXTRA, "'a','a',''");
        let found = shown(&meta.products[&359].properties, Kind::Material);
        assert_eq!(found, ["Material: AMS 4928 (Titanium 6-4)", "Material: S235JR (Structural steel)", "Density: 7.85 g/cm³"]);
    }

    #[test]
    fn reads_user_attributes_of_every_type() {
        let meta = read(EXTRA, "'a','a',''");
        let found = shown(&meta.products[&359].properties, Kind::User);
        assert_eq!(found, ["Finish: Grün eloxiert", "Wall: 2.5 mm", "Bolts: 4", "Released: yes"]);
    }

    #[test]
    fn properties_of_one_body_go_with_that_body() {
        let meta = read(EXTRA, "'a','a',''");
        assert_eq!(shown(&meta.bodies[&353].properties, Kind::Validation), ["Volume: 785.398 mm³"]);
        assert!(meta.bodies[&300].properties.is_empty());
        assert!(shown(&meta.products[&359].properties, Kind::Validation).is_empty());
    }

    #[test]
    fn reads_layers_of_bodies_and_representations() {
        let meta = read(EXTRA, "'a','a',''");
        assert_eq!(meta.bodies[&353].layers, ["10 (Fasteners)", "1"]);
        assert_eq!(meta.bodies[&300].layers, ["1"]);
        let meta = read("#460=PRESENTATION_LAYER_ASSIGNMENT('010','layer 010',(#353));", "'a','a',''");
        assert_eq!(meta.bodies[&353].layers, ["010"]);
    }

    #[test]
    fn centroids_are_free_of_rounding_noise() {
        let extra = "#440=CARTESIAN_POINT('centre point',(-2.45E-17,1.5,1000.25));
#441=REPRESENTATION('centroid',(#440),#364);
#442=PROPERTY_DEFINITION('geometric_validation_property','centroid',#366);
#443=PROPERTY_DEFINITION_REPRESENTATION(#442,#441);
#444=PROPERTY_DEFINITION('assembly validation property','',#366);
#445=PROPERTY_DEFINITION_REPRESENTATION(#444,#441);";
        let found = shown(&read(extra, "'a','a',''").products[&359].properties, Kind::Validation);
        assert_eq!(found, ["Centroid in part: 0, 1.5, 1000.25", "Centroid of children: 0, 1.5, 1000.25"]);
    }

    #[test]
    fn density_of_a_raw_material_goes_to_the_part() {
        let extra = "#470=PRODUCT('AMS 4928','','',(#355));
#471=PRODUCT_DEFINITION_FORMATION('1','',#470);
#472=PRODUCT_DEFINITION('part definition','',#471,#358);
#473=MAKE_FROM_USAGE_OPTION('material assignment','make from','',#359,#472,1,'',$);
#480=(CONVERSION_BASED_UNIT('POUND',#360) MASS_UNIT() NAMED_UNIT(*));
#481=(CONVERSION_BASED_UNIT('INCH',#360) LENGTH_UNIT() NAMED_UNIT(*));
#482=DERIVED_UNIT_ELEMENT(#480,1.0);
#483=DERIVED_UNIT_ELEMENT(#481,-3.0);
#484=DERIVED_UNIT((#482,#483));
#485=MEASURE_REPRESENTATION_ITEM('density measure',POSITIVE_RATIO_MEASURE(0.285230375059732),#484);
#486=REPRESENTATION('density',(#485),#364);
#487=PROPERTY_DEFINITION('material property','density',#472);
#488=PROPERTY_DEFINITION_REPRESENTATION(#487,#486);";
        let meta = read(extra, "'a','a',''");
        assert_eq!(shown(&meta.products[&359].properties, Kind::Material), ["Material: AMS 4928", "Density: 0.28523 lb/in³"]);
    }

    #[test]
    fn numbers_are_short_and_keep_their_size() {
        let cases = [(0.0, "0"), (4.0, "4"), (1234567.0, "1234567"), (7937.19288672, "7937.19"), (-0.00125, "-0.00125"), (7.85e-9, "7.85e-9")];
        for (x, text) in cases {
            assert_eq!(number(x), text);
        }
    }

    #[test]
    fn the_payload_points_at_products_and_bodies() {
        let file = std::env::temp_dir().join(format!("stepview-meta-{}.step", std::process::id()));
        std::fs::write(&file, BASE.replace("ENDSEC;\nEND-ISO", &format!("{EXTRA}\nENDSEC;\nEND-ISO"))).unwrap();
        let model = step::load(&file, Quality::Draft, &|_| {});
        std::fs::remove_file(&file).unwrap();
        let packed = step::pack(&model.unwrap());
        let len = u32::from_le_bytes(packed[4..8].try_into().unwrap()) as usize;
        let h: serde_json::Value = serde_json::from_slice(&packed[8..8 + len]).unwrap();
        let tree = &h["tree"];
        assert_eq!(h["products"][tree["product"].as_u64().unwrap() as usize]["id"], "masses");
        let layers: Vec<_> = tree["instances"].as_array().unwrap().iter().map(|i| h["bodyInfos"][i["info"].as_u64().unwrap() as usize]["layers"][0].clone()).collect();
        assert_eq!(layers, ["1", "1", "10 (Fasteners)"]);
    }
}
