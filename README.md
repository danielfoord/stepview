# StepView

A desktop viewer for STEP (ISO 10303-21: AP203 / AP214 / AP242) CAD files, built with
Rust + Tauri 2 and a three.js frontend.

- Rust parses the STEP file, resolves the assembly tree (placements, instancing,
  product names, colours, units) and tessellates the B-rep in parallel.
- The mesh is shipped to the webview as one binary buffer (no JSON number arrays)
  and rendered with three.js using shared geometry per unique body.

Features: model tree with show/hide/isolate, click-to-select with properties,
shaded/edges/X-ray modes, section plane, ortho/perspective, standard views,
drag & drop, ⌘O, "Open With…" / CLI file argument, draft/normal/fine tessellation.

## Run

```sh
npm install
npm run tauri dev          # dev app with hot reload
npm run tauri build        # release .app / .dmg in src-tauri/target/release/bundle
```

Requires a stable Rust toolchain (pinned in `rust-toolchain.toml`; a dependency
does not build on current nightlies).

Or with [Devbox](https://www.jetify.com/devbox) (Node 24 + a project-local rustup in `.rustup/`):

```sh
devbox run dev             # = npm run tauri dev
devbox run build           # release bundle
devbox run test            # tsc + Rust unit tests
devbox run inspect model.step
```

On macOS the init hook switches C compilation and linking to Xcode's toolchain and
SDK (needs the Xcode command line tools), so binaries don't link Nix store libraries
and the bundled app runs on other Macs.

Keyboard: `F` fit (selection), `0`–`3` iso/front/top/right, `E` edges, `X` X-ray,
`S` section, `P` ortho, `G` grid, `H` hide selected, `⇧H` show all, `I` isolate,
`Esc` deselect. Right-click a tree row to isolate it.

## Headless check

```sh
cd src-tauri
cargo run --release --example inspect -- model.step [draft|normal|fine] [--out payload.stpv]
STEPVIEW_TRACE=1 cargo run --release --example inspect -- model.step   # per-face diagnostics
```

`--out` writes the payload the UI receives. With `npm run dev` open in a normal browser,
`http://localhost:1420/?payload=/dev-payloads/x.stpv` previews it with mocked IPC
(`src/devmock.ts`, dev builds only).

## Layout

| Path | What |
| --- | --- |
| `src-tauri/src/step/mod.rs` | Load pipeline: parse → structure → tessellate |
| `src-tauri/src/step/graph.rs` | STEP graph walker: assemblies, transforms, names, colours, units |
| `src-tauri/src/step/pack.rs` | Binary payload format |
| `src-tauri/src/lib.rs` | Tauri commands (`open_step`, `take_pending_file`) |
| `src/viewer.ts` | three.js scene, camera, picking, display modes, section |
| `src/tree.ts`, `src/main.ts` | Model tree and app wiring |

## Patched dependencies

`src-tauri/vendor/` holds two patched copies of [truck](https://github.com/ricosjp/truck)
crates (Apache-2.0), wired in with `[patch.crates-io]`; search for `stepview patch`:

- **truck-stepio** – unclamped B-spline curves (how Open CASCADE writes periodic
  curves such as circle pcurves) were evaluated outside their valid domain, giving
  NaN geometry and dropped faces. They are now clamped by exact knot insertion.
- **truck-geotrait** – curve subdivision was bounded only by depth (2^100 segments),
  so bad input could hang tessellation forever. It now has a split budget and a NaN guard.
