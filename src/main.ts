import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import * as THREE from "three";
import { type Appearance, common, isOriginal } from "./appearance";
import { composeCanvas, composeImage, imageName, saveImage } from "./export-image";
import { type MeshFormat, meshName, meshNote, meshSummary, saveMesh } from "./export-mesh";
import { massRows, total } from "./mass";
import { report } from "./mesh-check";
import { dialogFilters, formatOf, isMesh, lacksUnits } from "./formats";
import { type Box, PAPERS, type Page, type Paper, type PartRow, type Sheet, contain, countParts, cover, layOut, mmPerUnit, paperSize, scaleText, usualPaper, viewArea } from "./page";
import { drawPage, measure, pdfName, printPdf, savePdf, toPdf } from "./print";
import { sections } from "./metadata";
import { lengthFormat } from "./measure-math";
import { MeasureTool } from "./measure";
import { decodeModel, type DecodedModel } from "./model";
import { TreeView, countLeaves } from "./tree";
import { MAX_PLANES, axisPlane, nextPlane, type SectionPlane } from "./section";
import { THEMES, type Theme, ThemeSetting, isTheme, viewColors } from "./theme";
import { shortcutText } from "./shortcuts";
import { type MenuTarget, TreeMenu } from "./tree-menu";
import { referencesOf } from "./boardview";
import { offerUpdates } from "./updates";
import { matchTrees } from "./tree-match";
import { labelOf, named } from "./tree-search";
import {
  Viewer,
  collectMeshes,
  type DisplayMode,
  type DisplaySettings,
  type MeshInfo,
  type ModelScene,
  type SceneNode,
  type ViewName,
} from "./viewer";

type Progress =
  | { stage: "reading" | "parsing" | "structure" | "packing" }
  | { stage: "meshing"; done: number; total: number };

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const $$ = <T extends HTMLElement = HTMLElement>(sel: string) => [...document.querySelectorAll<T>(sel)];

const viewer = new Viewer($("#viewport"), viewColors());
const appWindow = getCurrentWindow();

/** In the macOS app, ⌘O and ⌘W are menu items (see lib.rs) rather than page shortcuts. */
const nativeMenu = !("__STEPVIEW_MOCK__" in window) && navigator.userAgent.includes("Mac");
/** Only macOS has a print dialog for a PDF; elsewhere the saved file can be printed. */
const canPrint = navigator.userAgent.includes("Mac");
for (const name of ["title", "placeholder"]) {
  for (const e of document.querySelectorAll(`[${name}]`)) {
    e.setAttribute(name, shortcutText(e.getAttribute(name)!, navigator.userAgent.includes("Mac")));
  }
}

// --------------------------------------------------------------------- tabs

/** One open file. Its scene, tree and selection live as long as the tab. */
interface Tab {
  path: string;
  name: string;
  quality: string;
  /** What the lengths of an STL or OBJ file are in, as the user says; the file doesn't. */
  units: string | null;
  /** Display settings when it was opened, used when it is first shown. */
  settings: DisplaySettings;
  /** Waiting for its turn to load, loading, or shown. A ready tab may be reloading. */
  status: "queued" | "loading" | "ready";
  stage: { text: string; frac: number };
  model: DecodedModel | null;
  scene: ModelScene | null;
  loadMs: number;
  tree: TreeView;
  treeHost: HTMLElement;
  treeScroll: number;
  selNodes: SceneNode[];
  selMesh: THREE.Mesh | null;
  el: HTMLElement;
  closed: boolean;
  /** There is a newer version on disk than the one shown. */
  stale: boolean;
  /** Reloading because the file changed: the old version stays on screen meanwhile. */
  quiet: boolean;
  /** Asked to reload while it was loading. */
  again: boolean;
  /** Parts to select once it is loaded. */
  parts: string[];
  /** The KiCad board that it is the STEP file of. */
  board: string | null;
}

/** Mirrors `Request` in `src-tauri/src/link.rs`. */
interface OpenRequest {
  path: string;
  parts: string[];
}

/** Where the last units chosen for a file without them are kept, for the next one. */
const MESH_UNITS = "stl-units";
const meshUnits = (s: string | null) => (s && ["mm", "cm", "m", "in"].includes(s) ? s : null);

const tabs: Tab[] = [];
let active: Tab | null = null;
/** Files load one at a time, in the order they were opened. */
const queue: Tab[] = [];
let loadingTab: Tab | null = null;

const root = () => active?.scene?.root ?? null;
/** Mesh tabs have no tessellation quality: by the loaded model, else by extension. */
const isMeshTab = (t: Tab) => isMesh(t.model ? t.model.header.format : formatOf(t.path));

function addTab(path: string): Tab {
  const name = path.split(/[\\/]/).pop() ?? path;
  const treeHost = document.createElement("div");
  treeHost.hidden = true;
  $("#tree").append(treeHost);
  const tree = new TreeView(treeHost);
  tree.onSelect = (n) => viewer.select([n]);
  tree.onToggle = (n, v) => setVisible([n], v);
  tree.onFocus = (n) => viewer.fit(undefined, true, collectMeshes(n));
  tree.onMenu = showTreeMenu;

  const el = document.createElement("div");
  el.className = "tab";
  el.setAttribute("role", "tab");
  el.title = path;
  const close = document.createElement("button");
  close.className = "tab-close";
  close.title = nativeMenu ? "Close (⌘W)" : "Close";
  close.setAttribute("aria-label", `Close ${name}`);
  close.textContent = "×";
  el.append(close);

  const tab: Tab = {
    path,
    name,
    quality: $<HTMLSelectElement>("#sel-quality").value,
    units: meshUnits(localStorage.getItem(MESH_UNITS)),
    settings: viewer.settings(),
    status: "queued",
    stage: { text: "Waiting for other files…", frac: 0 },
    model: null,
    scene: null,
    loadMs: 0,
    tree,
    treeHost,
    treeScroll: 0,
    selNodes: [],
    selMesh: null,
    el,
    closed: false,
    stale: false,
    quiet: false,
    again: false,
    parts: [],
    board: null,
  };
  el.addEventListener("mousedown", (e) => {
    if (e.button === 1) e.preventDefault(); // no autoscroll on middle click
  });
  el.addEventListener("mouseup", (e) => {
    if (e.button === 1) closeTab(tab);
  });
  el.addEventListener("click", () => activate(tab));
  close.addEventListener("click", (e) => {
    e.stopPropagation();
    closeTab(tab);
  });
  tabs.push(tab);
  $("#tab-list").append(el);
  queue.push(tab);
  renderTabs();
  return tab;
}

/** Re-renders tab labels: name, a folder hint when names clash, and a spinner. */
function renderTabs() {
  const counts = new Map<string, number>();
  for (const t of tabs) counts.set(t.name, (counts.get(t.name) ?? 0) + 1);
  for (const t of tabs) {
    const parts = [];
    if (t.status !== "ready") {
      const s = document.createElement("span");
      s.className = "tab-spinner";
      parts.push(s);
    }
    if (t.stale && t.status === "ready") {
      const dot = document.createElement("span");
      dot.className = "tab-stale";
      dot.title = "Changed on disk. Reload to show the new version.";
      parts.push(dot);
    }
    const name = document.createElement("span");
    name.className = "tab-name";
    name.textContent = t.name;
    parts.push(name);
    if ((counts.get(t.name) ?? 0) > 1) {
      const hint = document.createElement("span");
      hint.className = "tab-hint";
      hint.textContent = t.path.split(/[\\/]/).slice(-2, -1)[0] ?? "";
      parts.push(hint);
    }
    t.el.replaceChildren(...parts, t.el.querySelector(".tab-close")!);
    t.el.classList.toggle("active", t === active);
    t.el.setAttribute("aria-selected", String(t === active));
  }
  $("#tabs").hidden = tabs.length === 0;
}

function activate(tab: Tab | null) {
  treeMenu.close();
  if (active && active !== tab) {
    active.treeScroll = $("#tree").scrollTop;
    active.treeHost.hidden = true;
  }
  active = tab;
  viewer.show(tab?.scene ?? null);
  // A reload in the background couldn't highlight its selection.
  if (tab?.scene && tab.selNodes.length && !viewer.selection.length) viewer.select(tab.selNodes, tab.selMesh);
  if (tab) {
    tab.treeHost.hidden = false;
    $("#tree").scrollTop = tab.treeScroll;
    tab.el.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  $("#tree-empty").hidden = !!tab;
  $("#empty").hidden = !!tab;
  $("#viewport").classList.toggle("has-model", !!tab);
  syncToolbar();
  syncSearch();
  syncExplode();
  renderSelection(tab?.selNodes ?? [], tab?.selMesh ?? null);
  renderStats();
  renderTabs();
  syncLoading();
  appWindow.setTitle(tab ? `${tab.name} — StepView` : "StepView").catch(() => {});
}

function closeTab(tab: Tab) {
  const i = tabs.indexOf(tab);
  if (i < 0) return;
  tab.closed = true;
  invoke("unwatch", { path: tab.path });
  tabs.splice(i, 1);
  const q = queue.indexOf(tab);
  if (q >= 0) queue.splice(q, 1);
  tab.el.remove();
  tab.treeHost.remove();
  if (active === tab) activate(tabs[Math.min(i, tabs.length - 1)] ?? null);
  else renderTabs();
  if (tab.scene) viewer.dispose(tab.scene);
  tab.scene = null;
  tab.model = null;
}

/** Moves `by` tabs along, wrapping around. */
function cycle(by: number) {
  if (!active || tabs.length < 2) return;
  const i = tabs.indexOf(active);
  activate(tabs[(i + by + tabs.length) % tabs.length]);
}

// ------------------------------------------------------------------ loading

async function chooseFiles() {
  const picked = await open({
    multiple: true,
    directory: false,
    filters: dialogFilters(),
  });
  if (picked?.length) openPaths(picked);
}

/** Opens each file in a tab (or finds its tab) and shows the first. */
function openPaths(paths: string[]) {
  let first: Tab | null = null;
  for (const path of paths) {
    const tab = tabs.find((t) => t.path === path) ?? addTab(path);
    first ??= tab;
  }
  if (first) activate(first);
  pump();
}

async function pump() {
  if (loadingTab) return;
  while (queue.length) {
    const tab = queue.shift()!;
    loadingTab = tab;
    try {
      await load(tab);
    } finally {
      loadingTab = null;
    }
  }
}

async function load(tab: Tab) {
  tab.status = "loading";
  setStage(tab, "Reading file…", 0);
  renderTabs();
  syncToolbar();
  const t0 = performance.now();
  const wasStale = tab.stale;
  tab.stale = false; // unless it changes again from here on
  try {
    const buf = await invoke<ArrayBuffer>("open_model", { path: tab.path, quality: tab.quality, reload: !!tab.scene });
    if (tab.closed) return;
    setStage(tab, "Uploading to GPU…", 1);
    await nextFrame();
    if (tab.closed) return;
    const decoded = decodeModel(buf);
    if (lacksUnits(decoded.header.format)) decoded.header.units = tab.units;
    const old = tab.scene;
    const scene = viewer.load(decoded);
    scene.settings = tab.settings;
    // A reload (new quality) keeps the camera and settings it had.
    if (old) scene.view = viewer.viewOf(old);
    tab.model = decoded;
    tab.scene = scene;
    tab.loadMs = performance.now() - t0;
    if (old?.root && scene.root) {
      keepTreeState(tab, old, matchTrees(old.root, scene.root));
    } else {
      tab.selNodes = [];
      tab.selMesh = null;
      tab.tree.set(scene.root);
    }
    tab.status = "ready";
    if (active === tab) activate(tab);
    else renderTabs();
    showParts(tab);
    void findBoard(tab);
    if (old) viewer.dispose(old);
    if (tab.quiet) toast(`${tab.name} changed on disk and was reloaded.`);
    if (decoded.header.failedShells > 0) {
      toast(`${tab.name}: ${decoded.header.failedShells} body(ies) could not be tessellated and are not shown.`);
    }
  } catch (err) {
    console.error(err);
    if (tab.closed) return;
    toast(tab.quiet ? `${tab.name} changed, but the new version can't be opened: ${err}` : `${tab.name}: ${err}`, true);
    if (tab.scene) {
      // A failed reload keeps the model it had.
      tab.status = "ready";
      tab.stale ||= wasStale || tab.quiet;
      renderTabs();
      if (active === tab) syncLoading();
    } else {
      closeTab(tab);
    }
  } finally {
    tab.quiet = false;
    if (active === tab) syncToolbar();
    if (tab.again && !tab.closed) reload(tab, true);
    tab.again = false;
  }
}

/** Selects the parts that a link asked for, and moves the camera to them. */
function showParts(tab: Tab) {
  if (!tab.scene?.root || !tab.parts.length) return;
  const { nodes, missing } = named(tab.scene.root, tab.parts);
  tab.parts = [];
  if (missing.length) toast(`${tab.name} has no part called ${missing.map((m) => `“${m}”`).join(", ")}.`, true);
  if (!nodes.length) return;
  if (tab !== active) {
    tab.selNodes = nodes; // selected when the tab is shown
    tab.selMesh = null;
    return;
  }
  viewer.select(nodes);
  viewer.fit(undefined, true, nodes.flatMap((n) => collectMeshes(n)));
}

/** Loads a tab's file again. `quiet` leaves the old version usable meanwhile. */
function reload(tab: Tab, quiet: boolean) {
  if (tab.status === "loading") tab.again = true;
  if (tab.status !== "ready") return; // waiting to be loaded anyway
  tab.status = "queued";
  tab.quiet = quiet;
  tab.stage = { text: "Waiting for other files…", frac: 0 };
  queue.push(tab);
  renderTabs();
  if (tab === active) syncLoading();
  pump();
}

/** Carries what is hidden, recoloured, selected and open over to the nodes of a reloaded model, and how far it is exploded. */
function keepTreeState(tab: Tab, old: ModelScene, pairs: Map<SceneNode, SceneNode>) {
  const same = (nodes: SceneNode[]) => nodes.flatMap((n) => pairs.get(n) ?? []);
  for (const [from, to] of pairs) if (!from.visible) viewer.setNodeVisible(to, false);
  const looks: [THREE.Mesh, Appearance][] = [];
  for (const [from, to] of pairs) {
    from.meshes.forEach((m, i) => {
      const look = old.looks.get(m);
      if (look && to.meshes[i]) looks.push([to.meshes[i], look]);
    });
  }
  viewer.setAppearance(looks, tab.scene!);
  if (old.explosion.amount) viewer.setExplosion(old.explosion, tab.scene!);
  const mesh = tab.selMesh ? (tab.selNodes[0]?.meshes.indexOf(tab.selMesh) ?? -1) : -1;
  const open = same(tab.tree.openNodes);
  if (tab === active) tab.treeScroll = $("#tree").scrollTop;
  tab.selNodes = same(tab.selNodes);
  tab.selMesh = tab.selNodes[0]?.meshes[mesh] ?? null;
  tab.tree.set(tab.scene!.root, open);
}

// ---------------------------------------------------------- changes on disk

const AUTO_RELOAD = "auto-reload";
let autoReload = localStorage.getItem(AUTO_RELOAD) !== "off";

function setAutoReload(on: boolean) {
  autoReload = on;
  localStorage.setItem(AUTO_RELOAD, on ? "on" : "off");
  $("#btn-autoreload").classList.toggle("on", on);
  $("#btn-autoreload").setAttribute("aria-pressed", String(on));
  if (on) for (const t of tabs) if (t.stale) reload(t, true);
}
$("#btn-autoreload").addEventListener("click", () => setAutoReload(!autoReload));
setAutoReload(autoReload);

listen<string>("file-changed", ({ payload }) => {
  const tab = tabs.find((t) => t.path === payload);
  if (!tab) return;
  tab.stale = true;
  if (autoReload) reload(tab, true);
  else {
    renderTabs();
    toast(`${tab.name} changed on disk. Reload it with ${navigator.userAgent.includes("Mac") ? "⌘R" : "Ctrl+R"}.`);
  }
});

const STAGES: Record<string, string> = {
  reading: "Reading file…",
  parsing: "Parsing STEP entities…",
  structure: "Resolving assembly structure…",
  packing: "Packing geometry…",
};

listen<Progress>("load-progress", ({ payload }) => {
  if (!loadingTab) return;
  if (payload.stage === "meshing") {
    const frac = payload.total ? payload.done / payload.total : 0;
    setStage(loadingTab, `Tessellating bodies… ${payload.done} / ${payload.total}`, 0.1 + frac * 0.85);
  } else {
    const frac = { reading: 0.02, parsing: 0.04, structure: 0.08, packing: 0.96 }[payload.stage];
    setStage(loadingTab, STAGES[payload.stage] ?? "Working…", frac);
  }
});

function setStage(tab: Tab, text: string, frac: number) {
  tab.stage = { text, frac };
  if (tab === active) syncLoading();
}

/** The loading card shows while the current tab is queued or loading. */
function syncLoading() {
  const tab = active;
  const show = !!tab && tab.status !== "ready" && !tab.quiet;
  $("#loading").hidden = !show;
  if (!show) return;
  $("#loading-file").textContent = tab.name;
  $("#loading-stage").textContent = tab.stage.text;
  $("#loading-bar").style.width = `${Math.round(tab.stage.frac * 100)}%`;
}

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r(null)));

// ------------------------------------------------------------------ panels

const fmt = new Intl.NumberFormat();

function fmtLen(v: number) {
  const units = active?.model?.header.units ?? "";
  const abs = Math.abs(v);
  const digits = abs >= 1000 ? 0 : abs >= 100 ? 1 : abs >= 1 ? 2 : 4;
  return `${v.toFixed(digits)}${units ? " " + units : ""}`;
}

function dims(box: THREE.Box3) {
  if (box.isEmpty()) return "—";
  const s = box.getSize(new THREE.Vector3());
  return `${fmtLen(s.x)} × ${fmtLen(s.y)} × ${fmtLen(s.z)}`;
}

/** Volume, area and centroid of the given bodies as placed in the model. */
function massOf(meshes: THREE.Mesh[]): [string, string | null][] {
  const m = active?.model;
  if (!m || !meshes.length) return [];
  const bodies = meshes.flatMap((x) => {
    const mass = m.header.shells[(x.userData as MeshInfo).shell].mass;
    return mass ? [{ mass, matrix: viewer.homeOf(x) }] : [];
  });
  if (bodies.length < meshes.length) return [];
  const len = lengthFormat(Math.max(...[...viewer.box.min.toArray(), ...viewer.box.max.toArray()].map(Math.abs)), null);
  return massRows(total(bodies), m.header.units, (v) => v.toArray().map(len).join(", "));
}

function propsTable(rows: [string, string | number | Node | null | undefined][]) {
  const dl = document.createElement("dl");
  for (const [k, v] of rows) {
    if (v === null || v === undefined || v === "") continue;
    const dt = document.createElement("dt");
    dt.textContent = k;
    const dd = document.createElement("dd");
    if (v instanceof Node) {
      dd.append(v);
    } else {
      dd.textContent = typeof v === "number" ? fmt.format(v) : v;
      dd.title = String(v);
    }
    dl.append(dt, dd);
  }
  return dl;
}

/** Has the user say what the lengths of an STL or OBJ file are in. */
function unitsChoice(tab: Tab) {
  const select = document.createElement("select");
  select.id = "mesh-units";
  select.title = "This file doesn't say what its lengths are in";
  select.setAttribute("aria-label", "Units");
  for (const [value, label] of [["", "not set"], ["mm", "mm"], ["cm", "cm"], ["m", "m"], ["in", "inch"]]) {
    select.add(new Option(label, value, false, value === (tab.units ?? "")));
  }
  select.addEventListener("change", () => {
    tab.units = meshUnits(select.value);
    localStorage.setItem(MESH_UNITS, select.value);
    if (tab.model) tab.model.header.units = tab.units;
    renderStats();
    renderSelection(tab.selNodes, tab.selMesh);
    measureTool.refresh();
    $("#mesh-units").focus();
  });
  return select;
}

function renderCheck(meshes: THREE.Mesh[]) {
  const shells = active?.model?.header.shells;
  const checks = meshes.flatMap((m) => shells?.[(m.userData as MeshInfo).shell].check ?? []);
  const button = $<HTMLButtonElement>("#btn-problems");
  button.disabled = true;
  if (!checks.length) {
    $("#check").innerHTML = '<p class="muted">—</p>';
    return;
  }
  const r = report(checks, isMesh(active?.model?.header.format));
  button.disabled = !r.edges;
  const verdict = document.createElement("p");
  verdict.textContent = r.problems.length ? "This mesh has problems:" : "No problems found.";
  const table = propsTable([...r.problems.map((p): [string, number] => [p.label, p.value]), ["Shells", r.shells]]);
  r.problems.forEach((p, i) => {
    const dt = table.children[2 * i] as HTMLElement;
    dt.title = p.hint;
    if (!p.edges) return;
    const swatch = document.createElement("span");
    swatch.className = `swatch ${p.edges}`;
    dt.prepend(swatch);
  });
  $("#check").replaceChildren(verdict, table);
}

$("#btn-problems").addEventListener("click", () => {
  viewer.setProblems(toggle("#btn-problems"));
  $("#btn-problems").setAttribute("aria-pressed", String(viewer.showProblems));
});

function renderStats() {
  const m = active?.model;
  const r = root();
  if (!active || !m || !r) {
    $("#stats").innerHTML = '<p class="muted">—</p>';
    renderCheck([]);
    return;
  }
  const h = m.header;
  const mesh = isMesh(h.format);
  const meshes = collectMeshes(r);
  const tris = meshes.reduce((s, x) => s + (x.userData as MeshInfo).triangles, 0);
  const visible = meshes.filter((x) => x.visible);
  renderCheck(visible);
  const failedFaces = h.shells.reduce((s, x) => s + x.failedFaces, 0);
  const faces = h.shells.reduce((s, x) => s + x.faces, 0);
  $("#stats").replaceChildren(
    propsTable([
      ["File", h.fileName],
      [mesh ? "Format" : "Schema", h.schema],
      [h.format === "stl" ? "Header" : "Created by", h.originatingSystem],
      ["Units", lacksUnits(h.format) ? unitsChoice(active) : (h.units ?? "unknown")],
      ["Size", dims(viewer.box)],
      ...massOf(visible),
      ["Volume and area of", visible.length && visible.length < meshes.length ? "visible parts" : null],
      ["Parts", countLeaves(r)],
      [h.format === "stl" ? "Solids" : mesh ? "Unique meshes" : "Unique bodies", h.shells.length],
      ["B-rep faces", mesh ? null : faces],
      ["Triangles", tris],
      ["Failed faces", failedFaces || null],
      [h.format === "stl" ? "Empty solids" : mesh ? "Empty meshes" : "Failed bodies", h.failedShells || null],
      ["Parse", `${fmt.format(h.parseMs)} ms`],
      [mesh ? "Mesh prep" : "Tessellate", `${fmt.format(h.meshMs)} ms`],
      ["Total load", `${fmt.format(Math.round(active.loadMs))} ms`],
      ["Payload", `${(m.bytes / 1e6).toFixed(2)} MB`],
    ]),
  );
}

/** What the file says about a part besides its shape. */
function metadata(node: SceneNode, meshes: THREE.Mesh[]) {
  const header = active?.model?.header;
  // A body of a part with several has the product above it.
  const index = node.product ?? (node.children.length ? undefined : node.parent?.product);
  const product = index === undefined ? null : (header?.products?.[index] ?? null);
  const info = meshes.length === 1 ? (meshes[0].userData as MeshInfo).info : undefined;
  const body = info === undefined ? null : (header?.bodyInfos?.[info] ?? null);
  return sections(node.name, product, body, node.product !== undefined).flatMap(({ title, rows }) => {
    const head = document.createElement("div");
    head.className = "sel-section";
    head.textContent = title;
    return [head, propsTable(rows)];
  });
}

function renderSelection(nodes: SceneNode[], mesh: THREE.Mesh | null) {
  const host = $("#selection");
  if (!nodes.length) {
    host.innerHTML = '<p class="muted">Click a part to inspect it.</p>';
    return;
  }
  const one = nodes.length === 1 ? nodes[0] : null;
  const meshes = mesh ? [mesh] : nodes.flatMap((n) => collectMeshes(n));
  const box = new THREE.Box3();
  let tris = 0;
  let faces = 0;
  let failed = 0;
  const shells = new Set<number>();
  for (const m of meshes) {
    const info = m.userData as MeshInfo;
    m.geometry.boundingBox && box.union(m.geometry.boundingBox.clone().applyMatrix4(viewer.homeOf(m)));
    tris += info.triangles;
    faces += info.faces;
    failed += info.failedFaces;
    shells.add(info.shell);
  }
  const path: string[] = [];
  for (let p = one?.parent; p; p = p.parent) path.unshift(p.name);
  const header = active?.model?.header.shells[(meshes[0]?.userData as MeshInfo | undefined)?.shell ?? -1];
  const meshModel = isMesh(active?.model?.header.format);
  const look = common(meshes.map((m) => viewer.appearanceOf(m)));
  const color =
    look.color ??
    (header?.color ? "#" + new THREE.Color().setRGB(...header.color, THREE.SRGBColorSpace).getHexString() : null);

  const title = document.createElement("div");
  title.className = "sel-title";
  title.textContent = one ? labelOf(one) : `${fmt.format(nodes.length)} selected`;
  const actions = document.createElement("div");
  actions.className = "sel-actions";
  for (const [label, fn] of [
    ["Focus", () => viewer.fit(undefined, true, meshes)],
    ["Isolate", () => isolate(nodes)],
    ["Hide", () => setVisible(nodes, false)],
  ] as const) {
    const b = document.createElement("button");
    b.className = "ghost small";
    b.textContent = label;
    b.addEventListener("click", fn);
    actions.append(b);
  }
  const references = active?.board ? referencesOf(nodes) : [];
  if (references.length) {
    const b = document.createElement("button");
    b.className = "ghost small";
    b.textContent = "Open in BoardView";
    b.title = `Show ${references.join(", ")} on the circuit board`;
    b.addEventListener("click", () => showBoard(references));
    actions.append(b);
  }
  const table = propsTable([
    ["Path", path.join(" › ") || null],
    ["Instances", meshes.length > 1 ? meshes.length : null],
    ["Unique bodies", shells.size > 1 ? shells.size : null],
    ["Size", dims(box)],
    ...massOf(meshes),
    ["B-rep faces", meshModel ? null : faces],
    ["Triangles", tris],
    ["Failed faces", failed || null],
    ["Transparency", look.opacity !== null && look.opacity < 1 ? `${Math.round((1 - look.opacity) * 100)}%` : null],
    ["STEP shell", !meshModel && meshes.length === 1 && header ? `#${header.stepId}` : null],
  ]);
  if (color && meshes.length === 1) {
    const dt = document.createElement("dt");
    dt.textContent = "Colour";
    const dd = document.createElement("dd");
    dd.innerHTML = `<span class="swatch" style="background:${color}"></span>${color}`;
    table.append(dt, dd);
  }
  host.replaceChildren(title, actions, table, ...(one ? metadata(one, meshes) : []));
}

viewer.onSelect = (nodes, mesh) => {
  if (active) {
    active.selNodes = nodes;
    active.selMesh = mesh;
    active.tree.select(nodes);
  }
  renderSelection(nodes, mesh);
};

// --------------------------------------------------------- circuit boards

/** Asks for the board of a STEP file. It can come and go while the file is open. */
async function findBoard(tab: Tab) {
  if (isMeshTab(tab)) return;
  const board = await invoke<string | null>("board_of", { path: tab.path });
  if (tab.closed || board === tab.board) return;
  tab.board = board;
  if (tab !== active) return;
  syncToolbar();
  renderSelection(tab.selNodes, tab.selMesh);
}

async function showBoard(parts: string[]) {
  if (!active) return;
  try {
    await invoke("show_board", { path: active.path, parts });
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), true);
  }
}
$("#btn-board").addEventListener("click", () => showBoard(referencesOf(active?.selNodes ?? [])));
window.addEventListener("focus", () => active?.scene && void findBoard(active));

// ------------------------------------------------------------------- theme

const THEME_ICONS: Record<Theme, string> = {
  system: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor"/>',
  light:
    '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M18.7 5.3l-2.1 2.1M7.4 16.6l-2.1 2.1"/>',
  dark: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z"/>',
};
const theme = new ThemeSetting(() => viewer.setColors(viewColors()));

function setTheme(choice: Theme) {
  theme.set(choice);
  const next = nextTheme();
  const b = $("#btn-theme");
  b.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${THEME_ICONS[choice]}</svg>`;
  b.title = `Theme: ${choice}. Click for ${next}.`;
  b.setAttribute("aria-label", `Theme: ${choice}`);
  invoke("set_theme", { theme: choice });
}
const nextTheme = () => THEMES[(THEMES.indexOf(theme.choice) + 1) % THEMES.length];
$("#btn-theme").addEventListener("click", () => setTheme(nextTheme()));
setTheme(theme.choice);

// ------------------------------------------------------------------ search

const searchBox = $<HTMLInputElement>("#tree-search");

/** Shows the current tab's search. */
function syncSearch() {
  const tree = active?.scene ? active.tree : null;
  searchBox.disabled = !tree;
  const query = tree?.query ?? "";
  if (searchBox.value !== query) searchBox.value = query;
  const n = tree?.matchCount ?? null;
  $("#tree-count").textContent = n === null ? "" : n === 0 ? "No matches" : n === 1 ? "1 match" : `${fmt.format(n)} matches`;
}

function setSearch(query: string) {
  if (!active) return;
  active.tree.filter(query);
  if (query) $("#tree").scrollTop = 0;
  syncSearch();
}

function focusSearch() {
  searchBox.focus();
  searchBox.select();
}

searchBox.addEventListener("input", () => setSearch(searchBox.value));
searchBox.addEventListener("keydown", (e) => {
  if (e.isComposing) return;
  if (e.key === "Enter") {
    const nodes = active?.tree.matches ?? [];
    if (!nodes.length) return;
    viewer.select(nodes);
    searchBox.blur(); // so that H, I and F act on the selection
  } else if (e.key === "Escape") {
    e.preventDefault();
    if (searchBox.value) setSearch("");
    else searchBox.blur();
  }
});

// ------------------------------------------------------------- visibility

function setVisible(nodes: SceneNode[], visible: boolean) {
  for (const n of nodes) viewer.setNodeVisible(n, visible);
  active?.tree.refresh();
  renderStats();
}

function isolate(nodes: SceneNode[]) {
  const r = root();
  if (!r) return;
  viewer.setNodeVisible(r, false);
  for (const n of nodes) viewer.setNodeVisible(n, true);
  active?.tree.refresh();
  renderStats();
  viewer.fit(undefined, true, nodes.flatMap((n) => collectMeshes(n)));
}

function showAll() {
  const r = root();
  if (!r) return;
  viewer.showAll(r);
  active?.tree.refresh();
  renderStats();
}

// --------------------------------------------------------------- exploding

const explodeAmount = $<HTMLInputElement>("#explode-amount");
const explodeLevel = $<HTMLSelectElement>("#explode-level");

/** Shows the current tab's exploded view settings, if it has parts to move. */
function syncExplode() {
  const { parts, levels } = viewer.explodeChoices();
  const { amount, level } = viewer.explosion;
  $("#explode").hidden = parts < 2;
  explodeLevel.replaceChildren(
    new Option(`Every part (${fmt.format(parts)})`, "0"),
    ...levels.map((l) => new Option(`Tree level ${l.level} (${fmt.format(l.groups)} groups)`, String(l.level))),
  );
  explodeLevel.hidden = !levels.length;
  explodeLevel.value = String(level);
  explodeAmount.value = String(Math.round(amount * 100));
  $("#explode-percent").textContent = `${explodeAmount.value}%`;
  // A reloaded file can have other levels.
  if (explodeLevel.selectedIndex < 0) {
    explodeLevel.value = "0";
    setExplode(Number(explodeAmount.value));
  }
}

function setExplode(percent: number) {
  explodeAmount.value = String(percent);
  $("#explode-percent").textContent = `${percent}%`;
  viewer.setExplosion({ amount: percent / 100, level: Number(explodeLevel.value) });
  measureTool.refresh();
}
explodeAmount.addEventListener("input", () => setExplode(Number(explodeAmount.value)));
explodeLevel.addEventListener("change", () => setExplode(Number(explodeAmount.value)));
explodeAmount.addEventListener("dblclick", () => setExplode(0));
// So that F and the other shortcuts work after dragging.
explodeAmount.addEventListener("pointerup", () => explodeAmount.blur());

// -------------------------------------------------------------- tree menu

const treeMenu = new TreeMenu();

/** The menu of a row; for all selected parts if it is one of them. */
function showTreeMenu(node: SceneNode, x: number, y: number) {
  const tab = active;
  if (!tab) return;
  const nodes = tab.selNodes.includes(node) ? tab.selNodes : [node];
  const meshes = [...new Set(nodes.flatMap((n) => collectMeshes(n)))];
  const target = (): MenuTarget => {
    const looks = meshes.map((m) => viewer.appearanceOf(m));
    return {
      title: nodes.length === 1 ? labelOf(node) : `${fmt.format(nodes.length)} selected`,
      visible: nodes.some((n) => n.visible),
      look: common(looks),
      changed: !looks.every(isOriginal),
    };
  };
  treeMenu.open(x, y, target(), {
    isolate: () => isolate(nodes),
    setVisible: (v) => setVisible(nodes, v),
    setLook: (change) => {
      viewer.setAppearance(meshes.map((m) => [m, { ...viewer.appearanceOf(m), ...change }]));
      renderSelection(tab.selNodes, tab.selMesh);
      return target();
    },
    closed: () => {
      tab.tree.mark([]);
      viewer.setSelectionShown(true);
    },
  });
  tab.tree.mark(nodes);
  // The selection colour would hide the one being chosen.
  viewer.setSelectionShown(false);
}

// ----------------------------------------------------------------- toolbar

$("#btn-open").addEventListener("click", chooseFiles);
$("#tab-add").addEventListener("click", chooseFiles);
$("#link-open").addEventListener("click", (e) => {
  e.preventDefault();
  chooseFiles();
});
$("#btn-fit").addEventListener("click", () => viewer.fit());
$("#btn-showall").addEventListener("click", showAll);
$<HTMLSelectElement>("#sel-quality").addEventListener("change", (e) => {
  const quality = (e.target as HTMLSelectElement).value;
  if (!active || active.quality === quality || isMeshTab(active)) return;
  active.quality = quality;
  reload(active, false);
});

/** Makes the toolbar show the current tab's display settings. */
function syncToolbar() {
  $$("[data-mode]").forEach((b) => b.classList.toggle("active", b.dataset.mode === viewer.mode));
  toggle("#btn-ortho", viewer.isOrtho);
  toggle("#btn-section", viewer.sectionOn);
  stopPickingPlane();
  $<HTMLButtonElement>("#btn-export").disabled = !active?.scene;
  syncMeshButton();
  const board = $("#btn-board");
  board.hidden = !active?.scene || !active.board;
  board.title = active?.board ? `Open ${active.board.split(/[\\/]/).pop()}, with the selected parts` : "";
  const sel = $<HTMLSelectElement>("#sel-quality");
  if (active) sel.value = active.quality;
  // Quality changes reload the current file, so wait until it has loaded.
  // The other formats are triangles already: quality does not apply.
  sel.disabled = !!active && (active.status === "loading" || isMeshTab(active));
  sel.parentElement!.title = active && isMeshTab(active)
    ? "Quality applies to STEP files; this one is triangles already"
    : "Tessellation quality (reloads the model)";
}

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

/** The section plane that waits for a click on a face. */
let pickingPlane: number | null = null;

function setSection(on: boolean) {
  viewer.setSection(on);
  toggle("#btn-section", on);
  stopPickingPlane();
}

function stopPickingPlane() {
  pickingPlane = null;
  viewer.pickFace(null);
  showSection();
}

function showSection() {
  $("#section-bar").hidden = !viewer.sectionOn;
  $("#section-add").hidden = viewer.sectionPlanes.length >= MAX_PLANES;
  $("#section-planes").replaceChildren(...viewer.sectionPlanes.map(planeRow));
}

function planeRow(plane: SectionPlane, i: number) {
  const change = (to: Partial<SectionPlane>) =>
    viewer.setSection(true, viewer.sectionPlanes.map((p, j) => (j === i ? { ...p, ...to } : p)));
  const button = (text: string, title: string, on: boolean, click: () => void) => {
    const b = document.createElement("button");
    b.textContent = text;
    b.title = title;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", String(on));
    b.addEventListener("click", click);
    return b;
  };
  const picking = pickingPlane === i;
  const row = document.createElement("div");
  row.className = "section-plane";
  row.setAttribute("role", "group");
  row.setAttribute("aria-label", `Section plane ${i + 1}`);

  const kinds = document.createElement("div");
  kinds.className = "group small";
  for (const axis of ["x", "y", "z"] as const) {
    const { normal } = axisPlane(axis);
    kinds.append(
      button(axis.toUpperCase(), `Cut across ${axis.toUpperCase()}`, !picking && plane.axis === axis, () => {
        change({ axis, normal });
        stopPickingPlane();
      }),
    );
  }
  kinds.append(
    button(picking ? "Click a face…" : "Face", "Cut along a face of the model", picking || !plane.axis, () => {
      if (picking) return stopPickingPlane();
      pickingPlane = i;
      viewer.pickFace((face) => {
        if (face) change(face);
        stopPickingPlane();
      });
      showSection();
    }),
  );

  const pos = document.createElement("input");
  pos.type = "range";
  pos.min = "0";
  pos.max = "1000";
  pos.value = String(Math.round(plane.pos * 1000));
  pos.setAttribute("aria-label", `Position of section plane ${i + 1}`);
  pos.addEventListener("input", () => change({ pos: Number(pos.value) / 1000 }));

  const flip = button("Flip", "Cut away the other side", false, () => change({ flip: !viewer.sectionPlanes[i].flip }));
  flip.className = "ghost small";
  flip.removeAttribute("aria-pressed");
  row.append(kinds, pos, flip);
  if (viewer.sectionPlanes.length > 1) {
    const remove = button("×", "Remove this plane", false, () => {
      viewer.setSection(true, viewer.sectionPlanes.filter((_, j) => j !== i));
      stopPickingPlane();
    });
    remove.className = "ghost small";
    remove.removeAttribute("aria-pressed");
    remove.setAttribute("aria-label", `Remove section plane ${i + 1}`);
    row.append(remove);
  }
  return row;
}
$("#btn-section").addEventListener("click", () => setSection(!viewer.sectionOn));
$("#section-add").addEventListener("click", () => {
  viewer.setSection(true, [...viewer.sectionPlanes, nextPlane([...viewer.sectionPlanes])]);
  stopPickingPlane();
});

const measureTool = new MeasureTool(viewer, $("#viewport"));
measureTool.onChange = (sections) => {
  $<HTMLButtonElement>("#measure-clear").disabled = !sections.length;
  if (!sections.length) {
    $("#measure").innerHTML =
      '<p class="muted">Click a face, edge or corner to inspect it, then a second one to measure between them.</p>';
    return;
  }
  $("#measure").replaceChildren(
    ...sections.flatMap(({ title, rows, distance }) => {
      const head = document.createElement("div");
      head.className = "sel-title";
      head.textContent = title;
      const table = propsTable(rows);
      table.classList.toggle("distance", !!distance);
      return [head, table];
    }),
  );
};

function setMeasure(on: boolean) {
  toggle("#btn-measure", on);
  $("#measure-panel").hidden = !on;
  measureTool.setOn(on);
}
$("#btn-measure").addEventListener("click", () => setMeasure(!measureTool.on));
$("#measure-clear").addEventListener("click", () => measureTool.clear());

// ------------------------------------------------------------ export image

const exportDialog = $<HTMLDialogElement>("#export");
const exportGrid = $<HTMLInputElement>("#export-grid");

function showExport() {
  if (!active?.scene || dialogOpen()) return;
  const { x, y } = viewer.size;
  for (const o of $<HTMLSelectElement>("#export-scale").options) {
    const s = Number(o.value);
    o.textContent = `${s}× (${Math.floor(x * s)} × ${Math.floor(y * s)} pixels)`;
  }
  exportGrid.checked = viewer.showGrid;
  exportDialog.showModal();
}

async function exportImage() {
  if (!active) return;
  const name = imageName(active.name);
  try {
    const model = viewer.snapshot(Number($<HTMLSelectElement>("#export-scale").value), exportGrid.checked && viewer.showGrid);
    const transparent = $<HTMLInputElement>("#export-transparent").checked;
    const png = await composeImage(model, measureTool.overlay, transparent ? null : viewColors().background);
    const path = await saveImage(png, name);
    if (path) toast(`Saved ${path}`);
  } catch (e) {
    toast(`Could not export the image: ${e instanceof Error ? e.message : e}`, true);
  }
}
$("#btn-export").addEventListener("click", showExport);
$("#export-cancel").addEventListener("click", () => exportDialog.close());
$("#export-form").addEventListener("submit", exportImage);

// ------------------------------------------------------------- export mesh

const meshDialog = $<HTMLDialogElement>("#export-mesh");
const meshParts = $<HTMLSelectElement>("#mesh-parts");
const meshFormat = $<HTMLSelectElement>("#mesh-format");
const meshQuality = $<HTMLSelectElement>("#mesh-quality");
const meshSeparate = $<HTMLInputElement>("#mesh-separate");
/** One export at a time. */
let exportingMesh = false;
const dialogOpen = () => exportDialog.open || meshDialog.open || printDialog.open;

function syncMeshButton() {
  $<HTMLButtonElement>("#btn-export-mesh").disabled = !active?.scene || exportingMesh;
}

function meshBodies(which: string): number[] {
  const r = root();
  if (!r) return [];
  const meshes = which === "selected" ? viewer.selection : collectMeshes(r).filter((m) => m.visible);
  return meshes.map((m) => (m.userData as MeshInfo).body);
}

function showMeshExport() {
  if (!active?.scene || dialogOpen() || exportingMesh) return;
  if (active.stale) {
    toast(`${active.name} has changed on disk. Reload it, then export.`, true);
    return;
  }
  for (const o of meshParts.options) {
    const n = meshBodies(o.value).length;
    o.textContent = `${o.value === "visible" ? "All visible" : "Selected"} (${fmt.format(n)} ${n === 1 ? "body" : "bodies"})`;
    o.disabled = !n;
  }
  meshParts.value = meshParts.options[0].disabled ? "selected" : "visible";
  $("#mesh-quality-field").hidden = isMeshTab(active);
  meshQuality.value = active.quality;
  syncMeshDialog();
  meshDialog.showModal();
}

function syncMeshDialog() {
  $("#mesh-note").textContent = meshNote(meshFormat.value as MeshFormat, meshSeparate.checked, active?.model?.header.units ?? null);
  $<HTMLButtonElement>("#export-mesh-ok").disabled = !meshBodies(meshParts.value).length;
}

async function exportMesh() {
  if (!active?.model || exportingMesh) return;
  const { path, name, model } = active;
  const format = meshFormat.value as MeshFormat;
  exportingMesh = true;
  syncMeshButton();
  try {
    const written = await saveMesh(path, meshName(name, format), {
      format,
      quality: meshQuality.value,
      separate: meshSeparate.checked,
      bodies: meshBodies(meshParts.value),
      total: model.header.bodies,
      units: model.header.units,
    });
    if (written) toast(meshSummary(written));
  } catch (e) {
    toast(`Could not export the mesh: ${e instanceof Error ? e.message : e}`, true);
  } finally {
    exportingMesh = false;
    syncMeshButton();
  }
}

listen<Progress>("export-progress", ({ payload }) => {
  if (!exportingMesh) return;
  const share = payload.stage === "meshing" && payload.total ? ` ${Math.round((payload.done / payload.total) * 100)}%` : "";
  toast(payload.stage === "packing" ? "Exporting: writing the file…" : `Exporting: ${payload.stage}…${share}`, false, true);
});

$("#btn-export-mesh").addEventListener("click", showMeshExport);
$("#export-mesh-cancel").addEventListener("click", () => meshDialog.close());
$("#export-mesh-form").addEventListener("submit", exportMesh);
$("#export-mesh-form").addEventListener("change", syncMeshDialog);

// ------------------------------------------------------------------- print

const printDialog = $<HTMLDialogElement>("#print");
const printPaper = $<HTMLSelectElement>("#print-paper");
const printLayout = $<HTMLSelectElement>("#print-layout");
const printScale = $<HTMLSelectElement>("#print-scale");
const printParts = $<HTMLInputElement>("#print-parts");
const printGrid = $<HTMLInputElement>("#print-grid");
const printName = $<HTMLInputElement>("#print-name");
const PRINT_PAPER = "print-paper";
/** Length on paper per length; more than fit are of no use. */
const PRINT_SCALES = [10, 5, 2, 1, 1 / 2, 1 / 5, 1 / 10, 1 / 20, 1 / 50, 1 / 100];
/** For the view on paper; screens show about 100. */
const PRINT_DPI = 240;
const PREVIEW_DPI = 60;
let printPage = 0;
/** Only the latest preview counts. */
let previews = 0;

function showPrint() {
  if (!active?.scene || dialogOpen()) return;
  const saved = localStorage.getItem(PRINT_PAPER);
  printPaper.value = saved && saved in PAPERS ? saved : usualPaper(navigator.language);
  const size = viewer.size;
  printLayout.value = size.x >= size.y ? "landscape" : "portrait";
  printName.value = active.name.replace(/\.[^.]+$/, "");
  const units = mmPerUnit(active.model?.header.units ?? null);
  printScale.replaceChildren(new Option("Fit to page", "fit"));
  if (viewer.orthoHeight && units) for (const s of PRINT_SCALES) printScale.add(new Option(scaleText(s), String(s)));
  printScale.disabled = printScale.options.length === 1;
  const rows = shownParts();
  printParts.nextElementSibling!.textContent = `Parts list (${fmt.format(rows.length)} ${rows.length === 1 ? "row" : "rows"})`;
  printPage = 0;
  $("#print-ok").hidden = !canPrint;
  $("#print-save").classList.toggle("primary", !canPrint);
  printDialog.showModal();
  previewPrint();
}

/** The visible parts. The bodies of one product are one part. */
function shownParts(): PartRow[] {
  const header = active?.model?.header;
  const out: Omit<PartRow, "count">[] = [];
  const add = (n: SceneNode) => {
    const meshes = collectMeshes(n);
    if (!meshes.some((m) => m.visible)) return;
    const product = n.product === undefined ? null : header?.products?.[n.product];
    const info = (meshes[0].userData as MeshInfo).info;
    const properties = [...(product?.properties ?? []), ...((info !== undefined && header?.bodyInfos?.[info]?.properties) || [])];
    const value = (name: string) => properties.find((p) => p.name === name)?.value ?? "";
    out.push({ name: labelOf(n), number: product?.id && product.id !== n.name ? product.id : value("Part number"), material: value("Material") });
  };
  const walk = (n: SceneNode) => {
    const bodies = n.product !== undefined && n.children.every((c) => c.product === undefined && !c.children.length);
    if (!n.children.length || bodies) add(n);
    else n.children.forEach(walk);
  };
  const r = root();
  if (r) walk(r);
  return countParts(out);
}

interface Printed {
  pages: Page[];
  size: [number, number];
  view: HTMLCanvasElement;
  title: string;
  /** The model goes past the edge of the paper at this scale. */
  cut: boolean;
}

/** The pages as the dialog says, with the view at this resolution. */
async function makePages(dpi: number): Promise<Printed | null> {
  const header = active?.model?.header;
  if (!active || !header) return null;
  const sheet: Sheet = { paper: printPaper.value as Paper, landscape: printLayout.value === "landscape" };
  const area = viewArea(sheet);
  const { x: w, y: h } = viewer.size;
  const unit = mmPerUnit(header.units);
  const fit = printScale.value === "fit";
  const at: Box = (fit ? contain : cover)(area, w / h);
  const shown = viewer.orthoHeight;
  // Units of the model from top to bottom of the view on paper.
  const units = !shown ? null : fit || !unit ? shown : at.h / (unit * Number(printScale.value));
  const reach = viewer.reach();
  const perUnit = units ? at.h / units : 0;
  const cut = !fit && (reach.x * perUnit > area.w / 2 + 0.1 || reach.y * perUnit > area.h / 2 + 0.1);

  // The light theme, for a moment that is never painted.
  const html = document.documentElement;
  const theme = html.dataset.theme;
  let composed: Promise<HTMLCanvasElement>;
  html.dataset.theme = "light";
  try {
    composed = viewer.onPaper(viewColors(), fit ? null : units, () => {
      const model = viewer.snapshot(Math.max(0.2, (at.w / 25.4) * dpi) / w, printGrid.checked);
      return composeCanvas(model, measureTool.overlay, ["#fff", "#fff", "#fff"]);
    });
  } finally {
    if (theme) html.dataset.theme = theme;
    else delete html.dataset.theme;
  }
  const title = printName.value.trim() || active.name;
  const pages = layOut(sheet, {
    title,
    file: active.name,
    date: new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date()),
    units: header.units ?? "not set",
    scale: units && unit ? scaleText(perUnit / unit) : "Not to scale",
    projection: shown ? "Orthographic" : "Perspective",
    parts: printParts.checked ? shownParts() : [],
  }, at, measure);
  return { pages, size: paperSize(sheet), view: await composed, title, cut };
}

async function previewPrint() {
  const id = ++previews;
  const made = await makePages(PREVIEW_DPI * devicePixelRatio).catch((e) => void toast(`Could not draw the page: ${e}`, true));
  if (!made || id !== previews) return;
  const { pages, size, view, cut } = made;
  printPage = Math.min(printPage, pages.length - 1);
  drawPage(pages[printPage], $<HTMLCanvasElement>("#print-page"), size, (PREVIEW_DPI / 25.4) * devicePixelRatio * 1.2, view);
  $("#print-pages").hidden = pages.length === 1;
  $("#print-number").textContent = `Page ${printPage + 1} of ${pages.length}`;
  $<HTMLButtonElement>("#print-back").disabled = !printPage;
  $<HTMLButtonElement>("#print-next").disabled = printPage === pages.length - 1;
  $("#print-note").textContent = cut
    ? "At this scale the model goes past the edge of the paper."
    : !viewer.orthoHeight
      ? "For a drawing to scale, turn on Ortho first."
      : !mmPerUnit(active?.model?.header.units ?? null)
        ? "For a drawing to scale, set the units of the file first."
        : printScale.value !== "fit"
          ? "Print at 100% to keep the scale."
          : "";
}

async function finishPrint(print: boolean) {
  const name = active && pdfName(active.name);
  if (!name) return;
  try {
    const made = makePages(PRINT_DPI); // takes the view before the tab can change
    printDialog.close();
    const { pages, size, view, title } = (await made)!;
    const pdf = await toPdf(pages, size, view, title);
    if (print) await printPdf(pdf, name);
    else {
      const path = await savePdf(pdf, name);
      if (path) toast(`Saved ${path}`);
    }
  } catch (e) {
    toast(`Could not ${print ? "print" : "save the PDF"}: ${e instanceof Error ? e.message : e}`, true);
  }
}
$("#print-form").addEventListener("input", previewPrint);
printPaper.addEventListener("change", () => localStorage.setItem(PRINT_PAPER, printPaper.value));
$("#print-back").addEventListener("click", () => (printPage--, previewPrint()));
$("#print-next").addEventListener("click", () => (printPage++, previewPrint()));
$("#print-cancel").addEventListener("click", () => printDialog.close());
$("#print-save").addEventListener("click", () => finishPrint(false));
$("#print-form").addEventListener("submit", (e) => {
  e.preventDefault();
  finishPrint(canPrint);
});

// ---------------------------------------------------------------- keyboard

window.addEventListener("keydown", (e) => {
  if (dialogOpen()) return;
  if (treeMenu.isOpen) {
    if (e.key === "Escape") {
      e.preventDefault();
      treeMenu.close();
    }
    return;
  }
  const mod = e.metaKey || e.ctrlKey;
  const key = e.key.toLowerCase();

  // Tabs: ⌃Tab / ⌃⇧Tab, ⌘⇧] / ⌘⇧[, ⌘1–⌘8, ⌘9 for the last one.
  if (e.ctrlKey && e.key === "Tab") {
    e.preventDefault();
    cycle(e.shiftKey ? -1 : 1);
    return;
  }
  if (mod && e.shiftKey && (e.code === "BracketRight" || e.code === "BracketLeft")) {
    e.preventDefault();
    cycle(e.code === "BracketRight" ? 1 : -1);
    return;
  }
  if (mod && !e.shiftKey && !e.altKey && /^Digit[1-9]$/.test(e.code)) {
    e.preventDefault();
    const n = Number(e.code.slice(5));
    const tab = n === 9 ? tabs[tabs.length - 1] : tabs[n - 1];
    if (tab) activate(tab);
    return;
  }
  if (!nativeMenu && mod && !e.shiftKey && key === "p") {
    e.preventDefault();
    showPrint();
    return;
  }
  if (!nativeMenu && mod && !e.shiftKey && key === "o") {
    e.preventDefault();
    chooseFiles();
    return;
  }
  if (!nativeMenu && mod && !e.shiftKey && key === "w") {
    e.preventDefault();
    if (active) closeTab(active);
    return;
  }
  if (!nativeMenu && mod && e.shiftKey && key === "s") {
    e.preventDefault();
    showExport();
    return;
  }
  if (!nativeMenu && mod && e.shiftKey && key === "e") {
    e.preventDefault();
    showMeshExport();
    return;
  }
  if (!nativeMenu && mod && !e.shiftKey && key === "r") {
    e.preventDefault();
    if (active) reload(active, false);
    return;
  }
  if (!nativeMenu && mod && !e.shiftKey && key === "f") {
    e.preventDefault();
    focusSearch();
    return;
  }
  if (mod || e.altKey) return;
  // Typing in a field, or changing it with the keyboard.
  const target = e.target as HTMLElement;
  if (target.tagName === "INPUT" || target.tagName === "SELECT") return;
  const sel = viewer.selection;
  const selNodes = active?.selNodes ?? [];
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
    case "w":
      setMode(viewer.mode === "wireframe" ? "shaded-edges" : "wireframe");
      break;
    case "g":
      viewer.setGrid(toggle("#btn-grid"));
      break;
    case "p":
      viewer.setProjection(toggle("#btn-ortho"));
      break;
    case "s":
      setSection(!viewer.sectionOn);
      break;
    case "m":
      setMeasure(!measureTool.on);
      break;
    case "h":
      if (selNodes.length) setVisible(selNodes, false);
      break;
    case "H":
      showAll();
      break;
    case "i":
      if (selNodes.length) isolate(selNodes);
      break;
    case "Escape":
      if (pickingPlane !== null) stopPickingPlane();
      else if (measureTool.on && measureTool.hasPicks) measureTool.clear();
      else if (measureTool.on) setMeasure(false);
      else viewer.select([]);
      break;
  }
});

// Windows and Linux have no menu bar: there it is only offered.
const checkForUpdates = offerUpdates("StepView", $("#btn-ortho"), "Installing closes your open tabs.");

listen<string>("menu", ({ payload }) => {
  const choice = payload.replace("theme-", "");
  if (isTheme(choice)) setTheme(choice);
  if (dialogOpen()) return;
  if (payload === "updates") void checkForUpdates();
  else if (payload === "open") chooseFiles();
  else if (payload === "export-image") showExport();
  else if (payload === "export-mesh") showMeshExport();
  else if (payload === "print") showPrint();
  else if (payload === "find") focusSearch();
  else if (payload === "reload" && active) reload(active, false);
  else if (payload === "close-tab" && active) closeTab(active);
});

// ------------------------------------------------------------- drag & drop

appWindow.onDragDropEvent(({ payload }) => {
  const drop = $("#drop");
  if (payload.type === "enter" || payload.type === "over") {
    drop.hidden = false;
  } else if (payload.type === "drop") {
    drop.hidden = true;
    const files = payload.paths.filter(formatOf);
    if (files.length) openPaths(files);
    if (files.length < payload.paths.length) {
      const skipped = payload.paths.length - files.length;
      toast(
        files.length
          ? `Skipped ${skipped} file(s) that aren't STEP, STL, OBJ or 3MF.`
          : "That doesn't look like a STEP, STL, OBJ or 3MF file.",
        !files.length,
      );
    }
  } else {
    drop.hidden = true;
  }
});

// ------------------------------------------------------------------- toast

let toastTimer = 0;
/** `busy` keeps the message up until the next one. */
function toast(msg: string, error = false, busy = false) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.toggle("error", error);
  t.hidden = false;
  clearTimeout(toastTimer);
  if (!busy) toastTimer = window.setTimeout(() => (t.hidden = true), error ? 9000 : 5000);
}
$("#toast").addEventListener("click", () => ($("#toast").hidden = true));

// ------------------------------------------------------------ recent files

interface RecentFile {
  path: string;
  name: string;
  folder: string;
  exists: boolean;
}

/** The list on the empty screen. */
function renderRecent(files: RecentFile[]) {
  $("#recent").hidden = !files.length;
  $("#recent-list").replaceChildren(
    ...files.map((f) => {
      const b = document.createElement("button");
      b.className = "ghost";
      b.disabled = !f.exists;
      b.title = f.exists ? f.path : `Not found: ${f.path}`;
      const name = document.createElement("span");
      name.className = "recent-name";
      name.textContent = f.name;
      const folder = document.createElement("span");
      folder.className = "recent-folder";
      folder.textContent = f.exists ? f.folder : "not found";
      b.append(name, folder);
      b.addEventListener("click", () => openPaths([f.path]));
      const li = document.createElement("li");
      li.append(b);
      return li;
    }),
  );
}
$("#recent-clear").addEventListener("click", () => invoke("clear_recent_files"));
listen<RecentFile[]>("recent-files", ({ payload }) => renderRecent(payload)).then(async () =>
  renderRecent(await invoke<RecentFile[]>("recent_files")),
);

// --------------------------------------------------------- files from the OS

async function openPending() {
  const files = await invoke<OpenRequest[]>("take_pending_files");
  if (!files.length) return;
  openPaths(files.map((f) => f.path));
  for (const { path, parts } of files) {
    const tab = tabs.find((t) => t.path === path);
    if (!tab || !parts.length) continue;
    tab.parts = parts;
    if (tab.status === "ready") showParts(tab);
  }
}
listen("open-file", openPending);
openPending();
