//! Headless check of the loader:
//! `cargo run --release -p stepview-loader --example inspect -- file.step|stl|obj|3mf [draft|normal|fine] [--out payload.stpv] [--export mesh.stl|obj|glb [--separate]]`
//!
//! `--out` writes the packed payload the frontend receives (used by the
//! browser preview, see src/devmock.ts). `--export` writes the whole model as a mesh.

use stepview_loader::mesh::{self, Format, Selection};
use stepview_loader::step::{self, graph::Node};
use std::path::Path;

fn print_tree(n: &Node, depth: usize) {
    let pad = "  ".repeat(depth);
    let occurrence = n.occurrence.as_ref().map(|o| format!(" [{o}]")).unwrap_or_default();
    println!("{pad}- {}{occurrence} ({} bodies)", n.name, n.bodies.len());
    for b in &n.bodies {
        let t = b.xform.m;
        println!(
            "{pad}    · {} [shell #{}] at ({:.2}, {:.2}, {:.2})",
            b.name, b.shell, t[0][3], t[1][3], t[2][3]
        );
    }
    for c in &n.children {
        print_tree(c, depth + 1);
    }
}

fn main() {
    let mut args: Vec<String> = std::env::args().skip(1).collect();
    let mut option = |name: &str| {
        args.iter().position(|a| a == name).map(|i| {
            let v = args.get(i + 1).cloned().unwrap_or_else(|| panic!("{name} needs a path"));
            args.drain(i..=i + 1);
            v
        })
    };
    let out = option("--out");
    let export = option("--export");
    let separate = args.iter().any(|a| a == "--separate");
    args.retain(|a| a != "--separate");
    let path = args.first().cloned().expect("usage: inspect <file.step|stl|obj|3mf> [draft|normal|fine] [--out file]");
    let quality = step::Quality::parse(args.get(1).map(String::as_str));
    let t = std::time::Instant::now();
    let model = match stepview_loader::load_model(Path::new(&path), quality, &|_| {}) {
        Ok(m) => m,
        Err(e) => {
            eprintln!("error: {e}");
            std::process::exit(1);
        }
    };
    let packed = step::pack(&model);
    if let Some(out) = &out {
        std::fs::write(out, &packed).expect("write payload");
    }
    if let Some(file) = &export {
        let format = match Path::new(file).extension().and_then(|e| e.to_str()) {
            Some("obj") => Format::Obj,
            Some("glb") => Format::Glb,
            _ => Format::Stl,
        };
        let written = mesh::write_file(Path::new(file), &model, &Selection::all(&model), format, separate);
        println!("{file}: {:?}", written.expect("export"));
    }

    print_tree(&model.tree, 0);
    let ok: Vec<_> = model.shells.iter().filter_map(|(_, m)| m.as_ref()).collect();
    let tris: usize = ok.iter().map(|m| m.indices.len() / 3).sum();
    let faces: usize = ok.iter().map(|m| m.faces).sum();
    let failed_faces: usize = ok.iter().map(|m| m.failed_faces).sum();
    let coloured = ok.iter().filter(|m| m.color.is_some() || m.colors.is_some()).count();
    println!(
        "\nformat={} units={:?} schema={:?} system={:?}",
        model.format, model.units, model.schema, model.originating_system
    );
    println!(
        "shells: {} ok / {} failed | faces: {} ({} failed) | triangles: {} | coloured shells: {}",
        ok.len(),
        model.shells.len() - ok.len(),
        faces,
        failed_faces,
        tris,
        coloured
    );
    for m in ok.iter().take(8) {
        println!("  {:?}", m.mass);
    }
    println!(
        "parse {} ms, mesh {} ms, total {:.0} ms, payload {:.2} MB",
        model.parse_ms,
        model.mesh_ms,
        t.elapsed().as_secs_f64() * 1e3,
        packed.len() as f64 / 1e6
    );
}
