import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import * as THREE from "three";
import { decodeModel, type DecodedModel } from "./model";
import { TreeView, countLeaves } from "./tree";
import { Viewer, collectMeshes, type Axis, type DisplayMode, type MeshInfo, type SceneNode, type ViewName } from "./viewer";

type Progress =
  | { stage: "reading" | "parsing" | "structure" | "packing" }
  | { stage: "meshing"; done: number; total: number };

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const $$ = <T extends HTMLElement = HTMLElement>(sel: string) => [...document.querySelectorAll<T>(sel)];

const viewer = new Viewer($("#viewport"));
const tree = new TreeView($("#tree"));
const appWindow = getCurrentWindow();

let model: DecodedModel | null = null;
let root: SceneNode | null = null;
let currentPath: string | null = null;
let loading = false;

// ------------------------------------------------------------------ loading

async function chooseFile() {
  if (loading) return;
  const picked = await open({
    multiple: false,
    directory: false,
    filters: [
      { name: "STEP", extensions: ["step", "stp", "STEP", "STP"] },
      { name: "All files", extensions: ["*"] },
    ],
  });
  if (typeof picked === "string") await openPath(picked);
}

async function openPath(path: string) {
  if (loading) return;
  loading = true;
  const quality = $<HTMLSelectElement>("#sel-quality").value;
  const name = path.split(/[\\/]/).pop() ?? path;
  showLoading(name);
  const t0 = performance.now();
  try {
    const buf = await invoke<ArrayBuffer>("open_step", { path, quality });
    setStage("Uploading to GPU…", 1);
    await nextFrame();
    const decoded = decodeModel(buf);
    model = decoded;
    root = viewer.load(decoded);
    currentPath = path;
    tree.set(root);
    viewer.select(null);
    renderStats(decoded, performance.now() - t0);
    $("#empty").hidden = true;
    await appWindow.setTitle(`${name} — StepView`).catch(() => {});
    if (decoded.header.failedShells > 0) {
      toast(`${decoded.header.failedShells} body(ies) could not be tessellated and are not shown.`);
    }
  } catch (err) {
    console.error(err);
    toast(String(err), true);
  } finally {
    hideLoading();
    loading = false;
  }
}

const STAGES: Record<string, string> = {
  reading: "Reading file…",
  parsing: "Parsing STEP entities…",
  structure: "Resolving assembly structure…",
  packing: "Packing geometry…",
};

listen<Progress>("load-progress", ({ payload }) => {
  if (payload.stage === "meshing") {
    const frac = payload.total ? payload.done / payload.total : 0;
    setStage(`Tessellating bodies… ${payload.done} / ${payload.total}`, 0.1 + frac * 0.85);
  } else {
    const frac = { reading: 0.02, parsing: 0.04, structure: 0.08, packing: 0.96 }[payload.stage];
    setStage(STAGES[payload.stage] ?? "Working…", frac);
  }
});

function showLoading(file: string) {
  $("#loading").hidden = false;
  $("#loading-file").textContent = file;
  setStage("Reading file…", 0);
}

function setStage(text: string, frac: number) {
  $("#loading-stage").textContent = text;
  $("#loading-bar").style.width = `${Math.round(frac * 100)}%`;
}

function hideLoading() {
  $("#loading").hidden = true;
}

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r(null)));

// ------------------------------------------------------------------ panels

const fmt = new Intl.NumberFormat();

function fmtLen(v: number) {
  const units = model?.header.units ?? "";
  const abs = Math.abs(v);
  const digits = abs >= 1000 ? 0 : abs >= 100 ? 1 : abs >= 1 ? 2 : 4;
  return `${v.toFixed(digits)}${units ? " " + units : ""}`;
}

function dims(box: THREE.Box3) {
  if (box.isEmpty()) return "—";
  const s = box.getSize(new THREE.Vector3());
  return `${fmtLen(s.x)} × ${fmtLen(s.y)} × ${fmtLen(s.z)}`;
}

function propsTable(rows: [string, string | number | null | undefined][]) {
  const dl = document.createElement("dl");
  for (const [k, v] of rows) {
    if (v === null || v === undefined || v === "") continue;
    const dt = document.createElement("dt");
    dt.textContent = k;
    const dd = document.createElement("dd");
    dd.textContent = typeof v === "number" ? fmt.format(v) : v;
    dd.title = String(v);
    dl.append(dt, dd);
  }
  return dl;
}

function renderStats(m: DecodedModel, totalMs: number) {
  const h = m.header;
  const meshes = root ? collectMeshes(root) : [];
  const tris = meshes.reduce((s, x) => s + (x.userData as MeshInfo).triangles, 0);
  const failedFaces = h.shells.reduce((s, x) => s + x.failedFaces, 0);
  const faces = h.shells.reduce((s, x) => s + x.faces, 0);
  $("#stats").replaceChildren(
    propsTable([
      ["File", h.fileName],
      ["Schema", h.schema],
      ["Created by", h.originatingSystem],
      ["Units", h.units ?? "unknown"],
      ["Size", dims(viewer.box)],
      ["Parts", root ? countLeaves(root) : 0],
      ["Unique bodies", h.shells.length],
      ["B-rep faces", faces],
      ["Triangles", tris],
      ["Failed faces", failedFaces || null],
      ["Failed bodies", h.failedShells || null],
      ["Parse", `${fmt.format(h.parseMs)} ms`],
      ["Tessellate", `${fmt.format(h.meshMs)} ms`],
      ["Total load", `${fmt.format(Math.round(totalMs))} ms`],
      ["Payload", `${(m.bytes / 1e6).toFixed(2)} MB`],
    ]),
  );
}

function renderSelection(node: SceneNode | null, mesh: THREE.Mesh | null) {
  const host = $("#selection");
  if (!node) {
    host.innerHTML = '<p class="muted">Click a part to inspect it.</p>';
    return;
  }
  const meshes = mesh ? [mesh] : collectMeshes(node);
  const box = new THREE.Box3();
  let tris = 0;
  let faces = 0;
  let failed = 0;
  const shells = new Set<number>();
  for (const m of meshes) {
    const info = m.userData as MeshInfo;
    m.geometry.boundingBox && box.union(m.geometry.boundingBox.clone().applyMatrix4(m.matrixWorld));
    tris += info.triangles;
    faces += info.faces;
    failed += info.failedFaces;
    shells.add(info.shell);
  }
  const path: string[] = [];
  for (let p = node.parent; p; p = p.parent) path.unshift(p.name);
  const header = model?.header.shells[(meshes[0]?.userData as MeshInfo | undefined)?.shell ?? -1];
  const color = header?.color
    ? "#" + new THREE.Color().setRGB(...header.color, THREE.SRGBColorSpace).getHexString()
    : null;

  const title = document.createElement("div");
  title.className = "sel-title";
  title.textContent = node.name || "(unnamed)";
  const actions = document.createElement("div");
  actions.className = "sel-actions";
  for (const [label, fn] of [
    ["Focus", () => viewer.fit(undefined, true, meshes)],
    ["Isolate", () => isolate(node)],
    ["Hide", () => setVisible(node, false)],
  ] as const) {
    const b = document.createElement("button");
    b.className = "ghost small";
    b.textContent = label;
    b.addEventListener("click", fn);
    actions.append(b);
  }
  const table = propsTable([
    ["Path", path.join(" › ") || null],
    ["Instances", meshes.length > 1 ? meshes.length : null],
    ["Unique bodies", shells.size > 1 ? shells.size : null],
    ["Size", dims(box)],
    ["B-rep faces", faces],
    ["Triangles", tris],
    ["Failed faces", failed || null],
    ["STEP shell", meshes.length === 1 && header ? `#${header.stepId}` : null],
  ]);
  if (color && meshes.length === 1) {
    const dt = document.createElement("dt");
    dt.textContent = "Colour";
    const dd = document.createElement("dd");
    dd.innerHTML = `<span class="swatch" style="background:${color}"></span>${color}`;
    table.append(dt, dd);
  }
  host.replaceChildren(title, actions, table);
}

viewer.onSelect = (node, mesh) => {
  tree.select(node);
  renderSelection(node, mesh);
};

// ------------------------------------------------------------- visibility

function setVisible(node: SceneNode, visible: boolean) {
  viewer.setNodeVisible(node, visible);
  tree.refresh();
}

function isolate(node: SceneNode) {
  if (!root) return;
  viewer.setNodeVisible(root, false);
  viewer.setNodeVisible(node, true);
  tree.refresh();
  viewer.fit(undefined, true, collectMeshes(node));
}

function showAll() {
  if (!root) return;
  viewer.showAll(root);
  tree.refresh();
}

tree.onSelect = (n) => viewer.select(n);
tree.onToggle = (n, v) => setVisible(n, v);
tree.onFocus = (n) => viewer.fit(undefined, true, collectMeshes(n));
tree.onIsolate = (n) => isolate(n);

// ----------------------------------------------------------------- toolbar

$("#btn-open").addEventListener("click", chooseFile);
$("#link-open").addEventListener("click", (e) => {
  e.preventDefault();
  chooseFile();
});
$("#btn-fit").addEventListener("click", () => viewer.fit());
$("#btn-showall").addEventListener("click", showAll);
$("#sel-quality").addEventListener("change", () => {
  if (currentPath) openPath(currentPath);
});

function setMode(mode: DisplayMode) {
  viewer.setMode(mode);
  $$("[data-mode]").forEach((b) => b.classList.toggle("active", b.dataset.mode === mode));
}
$$("[data-mode]").forEach((b) => b.addEventListener("click", () => setMode(b.dataset.mode as DisplayMode)));
$$("[data-view]").forEach((b) => b.addEventListener("click", () => viewer.setView(b.dataset.view as ViewName)));

function toggle(id: string, on?: boolean) {
  const b = $(id);
  const next = on ?? !b.classList.contains("on");
  b.classList.toggle("on", next);
  return next;
}

$("#btn-ortho").addEventListener("click", () => viewer.setProjection(toggle("#btn-ortho")));
$("#btn-grid").addEventListener("click", () => viewer.setGrid(toggle("#btn-grid")));

function setSection(on: boolean) {
  toggle("#btn-section", on);
  $("#section-bar").hidden = !on;
  viewer.setClip(on);
}
$("#btn-section").addEventListener("click", () => setSection(!$("#btn-section").classList.contains("on")));
$$("[data-axis]").forEach((b) =>
  b.addEventListener("click", () => {
    $$("[data-axis]").forEach((x) => x.classList.toggle("active", x === b));
    viewer.setClip(true, b.dataset.axis as Axis);
  }),
);
$<HTMLInputElement>("#section-pos").addEventListener("input", (e) => {
  viewer.setClip(true, viewer.clipAxis, viewer.clipFlip, Number((e.target as HTMLInputElement).value) / 1000);
});
$("#section-flip").addEventListener("click", () => viewer.setClip(true, viewer.clipAxis, !viewer.clipFlip));

// ---------------------------------------------------------------- keyboard

window.addEventListener("keydown", (e) => {
  const target = e.target as HTMLElement;
  if (target.tagName === "INPUT" || target.tagName === "SELECT") return;
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === "o") {
    e.preventDefault();
    chooseFile();
    return;
  }
  if (mod || e.altKey) return;
  const sel = viewer.selection;
  const selNode = sel.length ? (sel[0].userData as MeshInfo).node : null;
  switch (e.key) {
    case "f":
    case "F":
      viewer.fit(undefined, true, sel.length ? sel : undefined);
      break;
    case "0":
      viewer.setView("iso");
      break;
    case "1":
      viewer.setView("front");
      break;
    case "2":
      viewer.setView("top");
      break;
    case "3":
      viewer.setView("right");
      break;
    case "e":
      setMode(viewer.mode === "shaded" ? "shaded-edges" : "shaded");
      break;
    case "x":
      setMode(viewer.mode === "xray" ? "shaded-edges" : "xray");
      break;
    case "g":
      viewer.setGrid(toggle("#btn-grid"));
      break;
    case "p":
      viewer.setProjection(toggle("#btn-ortho"));
      break;
    case "s":
      setSection(!$("#btn-section").classList.contains("on"));
      break;
    case "h":
      if (selNode) setVisible(selNode, false);
      break;
    case "H":
      showAll();
      break;
    case "i":
      if (selNode) isolate(selNode);
      break;
    case "Escape":
      viewer.select(null);
      break;
  }
});

// ------------------------------------------------------------- drag & drop

const isStep = (p: string) => /\.(step|stp)$/i.test(p);

appWindow.onDragDropEvent(({ payload }) => {
  const drop = $("#drop");
  if (payload.type === "enter" || payload.type === "over") {
    drop.hidden = false;
  } else if (payload.type === "drop") {
    drop.hidden = true;
    const file = payload.paths.find(isStep);
    if (file) openPath(file);
    else if (payload.paths.length) toast("That doesn't look like a STEP file (.step / .stp).", true);
  } else {
    drop.hidden = true;
  }
});

// ------------------------------------------------------------------- toast

let toastTimer = 0;
function toast(msg: string, error = false) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.toggle("error", error);
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (t.hidden = true), error ? 9000 : 5000);
}
$("#toast").addEventListener("click", () => ($("#toast").hidden = true));

// --------------------------------------------------------- files from the OS

async function openPending() {
  const p = await invoke<string | null>("take_pending_file");
  if (p) await openPath(p);
}
listen("open-file", openPending);
openPending();
