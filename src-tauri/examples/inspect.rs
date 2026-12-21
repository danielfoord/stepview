//! Headless check of the loader:
//! `cargo run --release --example inspect -- file.step|file.stl [draft|normal|fine] [--out payload.stpv]`
//!
//! `--out` writes the packed payload the frontend receives (used by the
//! browser preview, see src/devmock.ts).

use stepview_lib::step::{self, graph::Node};
use std::path::Path;

fn print_tree(n: &Node, depth: usize) {
    let pad = "  ".repeat(depth);
    println!("{pad}- {} ({} bodies)", n.name, n.bodies.len());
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
    let out = args.iter().position(|a| a == "--out").map(|i| {
        let v = args.get(i + 1).cloned().expect("--out needs a path");
        args.drain(i..=i + 1);
        v
    });
    let path = args.first().cloned().expect("usage: inspect <file.step|file.stl> [draft|normal|fine] [--out file]");
    let quality = step::Quality::parse(args.get(1).map(String::as_str));
    let t = std::time::Instant::now();
    let model = match stepview_lib::load_model(Path::new(&path), quality, &|_| {}) {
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
