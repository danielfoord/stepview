![StepView: See the part.](docs/banner.png)

# StepView

A fast viewer for CAD files, for macOS, Windows and Linux. It opens STEP files (`.step`, `.stp`: AP203, AP214 and
AP242) and STL, OBJ and 3MF meshes. Built with Rust, Tauri 2 and three.js.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/stepview-dark.png">
  <img alt="StepView showing an assembly, with the model tree on the left and its properties on the right" src="docs/stepview-light.png">
</picture>

- Look: model tree, search, section planes, exploded view, wireframe and X-ray, view cube, tabs.
- Measure: distances, angles, diameters, volume, area and centroid.
- Check: gaps and other faults in meshes for 3D printing; part numbers, materials and densities
  from STEP files.
- Take along: PNG images, pages to print or save as PDF, meshes as STL, OBJ or GLB.

Files stay on your computer: StepView sends them nowhere. It only asks GitHub whether there is [a new version](#updates).

## Install

Download StepView from [Releases](https://github.com/danielfoord/stepview/releases):

| System | File |
| --- | --- |
| macOS 11 or later, Apple silicon and Intel | `.dmg` |
| Windows 10 or later, 64-bit | `-setup.exe` |
| Linux, 64-bit | `.AppImage` (make it executable, then run it), `.deb` or `.rpm` |

The files are not signed by a registered developer, so the first start needs your permission:

- **macOS**: open StepView once, then choose Open Anyway under System Settings ▸ Privacy & Security.
- **Windows**: in the SmartScreen window, choose More info, then Run anyway.

`SHA256SUMS` in each release has the checksums. `LICENSES.txt`, installed with the app, has the licences of
everything in it.

### Updates

StepView looks for a new version on GitHub when it starts and then once a day, and shows a button when there is one. It installs nothing until you say so. It then restarts, which closes your open tabs. For that look, it asks GitHub for one public file, which tells GitHub your address on the internet and nothing else. To turn it off, choose StepView ▸ Check for Updates… on macOS, or the button for an update elsewhere, and untick it there.

An update is only installed if it is signed with StepView's own key. On Linux, a `.deb` or `.rpm` asks for your password.

### Build it yourself

On macOS, with the Xcode command line tools (`xcode-select --install`) and
[Devbox](https://www.jetify.com/devbox), which brings the right versions of Node and Rust:

```sh
git clone https://github.com/danielfoord/stepview.git
cd stepview
CI=true devbox run build
open src-tauri/target/release/bundle/macos
```

On Windows and Linux: Node 24, Rust and [what Tauri needs](https://v2.tauri.app/start/prerequisites/), then
`npm ci` and `npm run tauri build`.

## Known limits

- It is made and used on macOS. On Windows and Linux it is only tested automatically: the tests
  run, and the app starts and loads a model. There is no menu bar there, printing goes through a saved
  PDF, and opening a file from the file manager starts another window.
- It only shows files; it can't edit them.
- Dimensions, tolerances and notes stored in STEP files (PMI) are not shown.
- IGES and the native formats of CAD programs don't open: export STEP from there.
- Faces of a STEP file that can't be meshed are left out and counted under "Failed faces". Please report such
  files if you may share them.

## Features

Model tree with show/hide/isolate, click-to-select with properties,
shaded/edges/wireframe/X-ray modes, section planes, ortho/perspective, standard views,
drag & drop, ⌘O, "Open With…" / CLI file arguments, draft/normal/fine tessellation.

**Appearance**: right-click a part or assembly in the tree to give it another colour, make it
see-through or reset it; the root row does so for the whole model, and a selected row for the
whole selection. The menu also isolates, hides and shows. This is per tab, survives a reload,
and is not saved to the file; exported images show it, exported meshes keep the file's colours.

**Exploded view**: the Explode slider below the tree moves the parts out from the centre of the
model, and double-clicking it puts them back. In an assembly with subassemblies, choose below it
which tree level stays in one piece. A solid takes its cavities along. Picking, sections and
exported images go by the parts as shown; sizes, centroids and measurements, also between two
parts, stay those of the assembled model, and so do exported meshes. Each tab has its own.

**Wireframe** (`W`) shows the edges of the triangles that the model is drawn with, where Edges
shows those between CAD faces.

**Section** (`S`): cut the model with up to three planes, each across X, Y or Z or along a face
you click. Cut solids are filled and hatched; open meshes and see-through parts stay hollow.

**Measure** (`M`): click a face, edge or corner to inspect it, then a second one to measure
between them. The pointer snaps to corners and edges.

- One click gives the coordinates, plus the diameter and axis of cylinders, spheres and
  circular edges, cone angles and torus radii. On STEP faces these are the exact values
  from the file; on meshes, circular edges are fitted to the mesh.
- Two clicks give the distance. Parallel faces, edges and hole axes are measured
  perpendicular to each other, as is a corner to a face or edge; otherwise it is the
  distance between the clicks. Faces and edges at an angle also give the angle.
- Each tab keeps its own measurement. `Esc` clears it, and again leaves the tool.

**Export Image** (`⇧⌘S`, or the camera button) saves the view as a PNG at 1× or 2× the
viewport's size, optionally with a transparent background or without the grid. A
measurement that is showing is included.

**Print or Save as PDF** (`⌘P`) puts the view on a page with a title block: title, file, scale,
projection, units, date and sheet number. Orthographic views of files with units can be printed
to scale, from 10:1 to 1:100; print at 100% to keep it. The parts list, on pages of its own,
counts the visible parts, with their part numbers and materials. Pages are always white, also in
the dark theme. Printing directly is for macOS; elsewhere, save the PDF and print that.

**Export Mesh** (`⇧⌘E`, or the button next to the camera) saves all visible parts, or the
selected ones, as a mesh. STEP files are meshed again at the quality you choose.

- **STL**: one binary solid for 3D printing, or a named solid per part (written as text,
  since a binary STL file holds only one).
- **OBJ**: colours are stored on the vertices, so there is no separate material file.
- **GLB** (binary glTF): with colours. Repeated parts share one mesh when kept separate.

STL and OBJ don't record units, so models are converted to millimetres, which slicers
expect (an STL or OBJ file only once you have set its units); GLB is in metres. A cavity always goes with its solid. Sections don't cut the
exported mesh, and merging parts doesn't join them where they overlap.

**Theme**: System (the default, which follows the operating system), Light or Dark, from
View ▸ Theme or the last button of the toolbar.

**Reload on change**: when an open file changes on disk, as when exporting it again from CAD,
its tab reloads and keeps the camera, section, display mode, search, and what is hidden,
recoloured, selected and open in the tree (matched by name). Auto-reload in the Model panel turns this
off; a changed file then gets a dot on its tab, and `⌘R` reloads it.

**Recent files**: the last 10 are listed under File ▸ Open Recent, on the empty screen and in
the Dock menu. Files that can't be found are greyed out. Clear Menu, or Clear on the empty
screen, forgets them all.

**Search the model tree** (`⌘F`) by name. Matches are highlighted and counted, with the
assemblies around them. `Enter` selects all matching parts, so that `H`, `I` and `F` hide,
isolate or focus them together; a matching assembly is selected only if nothing inside it
matches. `Esc` clears the search. Each tab keeps its own.

**Volume, surface area and centroid** are listed for the selected part and for all visible
parts. They are worked out from the mesh: exact for mesh files and for flat-faced STEP bodies,
marked `≈` where STEP curves are approximated (a finer quality gets closer). Cavities
inside a solid are subtracted. A body with gaps has no volume; the mesh check shows
where they are.

**Part data from STEP files** is listed for the selected part: part number, description,
revision, layer, material and density, attributes added by the author, and the volume, area and
centroid that the CAD system measured, to compare with those of the mesh.

**Mesh check**, in the right-hand panel, counts what is wrong with the visible parts: open
edges (gaps and holes), non-manifold edges (more than two triangles), flipped edges (triangles
that face opposite ways), mesh bodies that are inside out, and triangles dropped when loading
because they have no area. Show edges marks the edges on the model, in the colours of the list.

**Units of STL and OBJ files**: they don't say what their lengths are in. Set it under Units in the Model
panel, and sizes, volumes, measurements and mesh exports follow. The choice is kept for the
next such file. Nothing is scaled: it only says what the numbers mean.

**View cube** (top right): click a face, edge or corner to look from there, keeping the zoom.
It turns with the model and shows the X, Y and Z axes.

Several files open side by side in tabs (⌘O multi-select, dropping several files, Finder,
or more than one CLI argument). Each tab keeps its own camera, projection, display mode,
section, visibility, selection, tree and quality; a new tab starts with the settings in
use when it was opened. Opening a file that is already open switches to its tab. Files
load one at a time, in the order they were opened.

**Links from other apps**: `stepview://open?file=/full/path/frame.step&part=bracket` opens the file,
selects the part and moves the camera to it. `part` can be repeated, or left out. It stands for the
parts called exactly that, or else for those whose name starts with it: `bolt` selects `bolt M5
white` and every other bolt. macOS only, and only once the app has been built and opened.

**Circuit boards**: when a STEP file was exported from a KiCad board, Open in BoardView in the Model panel shows that board in
[BoardView](https://github.com/danielfoord/boardview), another app. The button is there if a `.kicad_pcb` with the same name is in
the same folder or the one above. The selected parts go along: KiCad names each one in the STEP file by its reference, such as
J1. On Windows and Linux the board opens in the app that your system has for it, without selecting.

**Parts and works orders**: if the file belongs to a [JobView](https://github.com/danielfoord/jobview) project, the Selection panel says which
part the selected body is, how far it is, and which works order makes it. On macOS, Open in JobView shows it there (JobView 0.7 or
later). StepView only reads the project, and follows it when it changes.

## Keyboard

`F` fit (selection), `0`–`3` iso/front/top/right, `E` edges, `W` wireframe, `X` X-ray,
`S` section, `P` ortho, `G` grid, `H` hide selected, `⇧H` show all, `I` isolate,
`Esc` deselect. Right-click a tree row for its menu.

Tabs: `⌘W` close (`⇧⌘W` closes the window), `⌃Tab` / `⌃⇧Tab` or `⌘⇧]` / `⌘⇧[` next /
previous, `⌘1`–`⌘8` go to a tab, `⌘9` the last one. Middle-click a tab to close it.

## How it works

- Rust parses the STEP file, resolves the assembly tree (placements, instancing,
  product names, colours, units) and tessellates the B-rep in parallel.
- STL (binary or ASCII), OBJ and 3MF files are welded into shared vertices, with smooth normals
  inside surfaces and hard normals plus edge lines where faces meet at more than 30°.
  Each `solid` of an ASCII file is a part in the tree. STL has no units, so sizes
  show as plain numbers. The quality setting does not apply to meshes.
- OBJ: a part per object, or per group if the file has at most one object. Colours come from the
  vertices or from the `.mtl` file next to it. No units either. Textures are not shown.
- 3MF: units, assemblies, material names, part numbers and colours are read, also from files that
  keep each object in a model of its own. Textures, beam lattices, slices and the settings that
  slicers add are not.
- The mesh is shipped to the webview as one binary buffer (no JSON number arrays)
  and rendered with three.js using shared geometry per unique body.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to contribute.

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
devbox run test            # types, page tests, Rust tests
devbox run inspect model.step
```

On macOS every devbox script sources `scripts/xcode-env.sh`, which switches C compilation
and linking to Xcode's toolchain and SDK (needs the Xcode command line tools), so binaries
don't link Nix store libraries and the bundled app runs on other Macs. `devbox run build`
then runs `scripts/check-macos-links.sh`, which fails if the binary links anything outside
the system. Use `devbox run build`, not a bare `npm run tauri build` inside `devbox shell`.

### macOS package

`devbox run build` writes:

- `src-tauri/target/release/bundle/macos/StepView.app`
- `src-tauri/target/release/bundle/dmg/StepView_<version>_aarch64.dmg` (releases have a universal one)

The DMG step drives Finder via AppleScript to lay out its window, so the first build asks
to let your terminal control Finder (System Settings → Privacy & Security → Automation).
`CI=true devbox run build` skips that layout step; the DMG still holds the app and an
Applications link.

The app is ad-hoc signed (`bundle.macOS.signingIdentity: "-"`), not notarized. On
another Mac, the first launch is blocked by Gatekeeper: open it from Finder with
right-click → Open, or allow it under System Settings → Privacy & Security. For a build
that opens with no warning, sign with a Developer ID certificate and notarize (see
Tauri's macOS signing guide).

### Without the app window

```sh
cd src-tauri
cargo run --release -p stepview-loader --example inspect -- model.step|stl|obj|3mf [draft|normal|fine] [--out payload.stpv]
STEPVIEW_TRACE=1 cargo run --release -p stepview-loader --example inspect -- model.step   # per-face diagnostics
```

`--out` writes the payload the UI receives. With `npm run dev` open in a normal browser,
`http://localhost:1420/?payload=/dev-payloads/x.stpv` previews it with mocked IPC
(`src/devmock.ts`, dev builds only). Repeat `payload=` to open several in tabs.

### Layout

| Path | What |
| --- | --- |
| `src-tauri/loader/src/step/mod.rs` | Load pipeline: parse → structure → tessellate |
| `src-tauri/loader/src/step/graph.rs` | STEP graph walker: assemblies, transforms, names, colours, units |
| `src-tauri/loader/src/step/meta.rs`, `src/metadata.ts` | Product data, materials, properties and layers from STEP files; how they are listed |
| `src-tauri/loader/src/step/surface.rs` | Exact plane / cylinder / cone / sphere / torus under each face |
| `src-tauri/loader/src/step/pack.rs` | Binary payload format |
| `src-tauri/loader/src/stl.rs` | STL parser (binary / ASCII) |
| `src-tauri/loader/src/obj.rs`, `src-tauri/loader/src/threemf.rs` | OBJ (with materials) and 3MF parsers |
| `src-tauri/loader/src/weld.rs` | Mesh welding, normals, crease edges and colours, for all mesh formats |
| `src/formats.ts` | The formats and their extensions, for the page |
| `src/theme.ts`, `src-tauri/src/theme.rs` | Theme setting; colours are variables in `src/styles.css` |
| `src-tauri/src/link.rs`, `src-tauri/Info.plist` | `stepview://` links |
| `src-tauri/src/boardview.rs`, `src/boardview.ts` | The circuit board of a STEP file, and which of its parts are selected |
| `src-tauri/src/jobview.rs`, `src/ui/jobview.ts` | Which part a body is in a JobView project |
| `src-tauri/src/watch.rs` | Notices changes to open files |
| `src/tree-match.ts` | Pairs tree nodes of two versions of a model (unit tested) |
| `src-tauri/src/recent.rs` | Recent files: saved list, Open Recent menu, system recent documents |
| `src-tauri/loader/src/mass.rs`, `src/mass.ts` | Volume, area and centroid per body, and the mesh check; totals of placed bodies |
| `src-tauri/src/lib.rs` | Tauri commands (`open_model`, `take_pending_files`), macOS menu |
| `src-tauri/loader/src/lib.rs` | The loader, a crate without Tauri that other apps can use: dispatch by format |
| `src/mesh-check.ts` | Adds up what the mesh check found (the check itself is in `mass.rs`) |
| `src/section.ts`, `src/caps.ts` | Section planes; filling of cut solids |
| `src/viewer.ts` | The 3D view (three.js): shows one scene at a time, and holds together the parts below |
| `src/viewer/scene.ts`, `src/viewer/build.ts` | A loaded model, one per tab, and making it |
| `src/viewer/looks.ts`, `src/viewer/grid.ts` | Display modes, colours and the selection; the grid |
| `src/viewer/cameras.ts` | The two cameras, and moving them |
| `src/viewer/cut.ts`, `src/viewer/apart.ts` | The section and the exploded view, applied to a scene |
| `src/viewer/rays.ts`, `src/viewer/pointer.ts` | What is under the pointer; clicks and dragging |
| `src/export-image.ts`, `src-tauri/src/export.rs` | PNG export: composing the image; save dialogs and writing |
| `src/page.ts`, `src/pdf.ts`, `src/print.ts`, `src-tauri/src/print.rs` | Printing: page layout, PDF writer, drawing and preview, the system's print dialog |
| `src/export-mesh.ts`, `src-tauri/loader/src/mesh.rs` | Mesh export: options; STL, OBJ and GLB writers |
| `src/view-cube.ts` | Orientation cube |
| `src/measure.ts`, `src/measure-math.ts` | Measure tool: snapping and overlay; geometry (unit tested) |
| `src/tree-search.ts` | Finding tree nodes by name (unit tested) |
| `src/appearance.ts`, `src/tree-menu.ts` | Colour and transparency set by the user; menu of a tree row |
| `src/explode.ts` | Exploded view: what moves together, and where to (unit tested) |
| `src/tree.ts` | Model tree |
| `src/ui/files.ts` | The open files, each with its tab: what the rest of `src/ui/` works on |
| `src/ui/` | What is on the page: a file for each panel, bar, dialog and menu. The files above don't know about it |
| `src/main.ts` | Starts the page |

### Patched dependencies

`src-tauri/vendor/` holds two patched copies of [truck](https://github.com/ricosjp/truck)
crates (Apache-2.0), wired in with `[patch.crates-io]`; search for `stepview patch`:

- **truck-stepio** – unclamped B-spline curves (how Open CASCADE writes periodic
  curves such as circle pcurves) were evaluated outside their valid domain, giving
  NaN geometry and dropped faces. They are now clamped by exact knot insertion.
  An edge on a curved face is read from its curve in space, not from the one in the face's own
  coordinates, which could take an arc round the other way. The ends of hyperbolas and parabolas
  are computed exactly.
- **truck-geotrait** – curve subdivision was bounded only by depth (2^100 segments),
  so bad input could hang tessellation forever. It now has a split budget and a NaN guard.

## Licence

StepView is under the [MIT licence](LICENSE). The patched crates in `src-tauri/vendor/` stay
under the Apache License 2.0, each with a copy of it; [their README](src-tauri/vendor/README.md)
lists the changes.
