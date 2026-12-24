// The tabs: adding, showing and closing them.

import { invoke } from "@tauri-apps/api/core";
import { TreeView } from "../tree";
import { collectMeshes } from "../viewer/scene";
import { $, appWindow, nativeMenu } from "./dom";
import { syncExplode } from "./explode";
import { files, MESH_UNITS, meshUnits, type Tab } from "./files";
import { syncLoading } from "./progress";
import { syncSearch } from "./search";
import { renderSelection } from "./selection";
import { renderStats } from "./stats";
import { syncToolbar } from "./toolbar";
import { showTreeMenu, treeMenu } from "./tree-menu";
import { viewer } from "./viewer";
import { setVisible } from "./visibility";

export function addTab(path: string): Tab {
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
  files.tabs.push(tab);
  $("#tab-list").append(el);
  files.queue.push(tab);
  renderTabs();
  return tab;
}

/** Re-renders tab labels: name, a folder hint when names clash, and a spinner. */
export function renderTabs() {
  const counts = new Map<string, number>();
  for (const t of files.tabs) counts.set(t.name, (counts.get(t.name) ?? 0) + 1);
  for (const t of files.tabs) {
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
    t.el.classList.toggle("active", t === files.active);
    t.el.setAttribute("aria-selected", String(t === files.active));
  }
  $("#tabs").hidden = files.tabs.length === 0;
}

export function activate(tab: Tab | null) {
  treeMenu.close();
  if (files.active && files.active !== tab) {
    files.active.treeScroll = $("#tree").scrollTop;
    files.active.treeHost.hidden = true;
  }
  files.active = tab;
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

export function closeTab(tab: Tab) {
  const i = files.tabs.indexOf(tab);
  if (i < 0) return;
  tab.closed = true;
  invoke("unwatch", { path: tab.path });
  files.tabs.splice(i, 1);
  const q = files.queue.indexOf(tab);
  if (q >= 0) files.queue.splice(q, 1);
  tab.el.remove();
  tab.treeHost.remove();
  if (files.active === tab) activate(files.tabs[Math.min(i, files.tabs.length - 1)] ?? null);
  else renderTabs();
  if (tab.scene) viewer.dispose(tab.scene);
  tab.scene = null;
  tab.model = null;
}

/** Moves `by` tabs along, wrapping around. */
export function cycle(by: number) {
  if (!files.active || files.tabs.length < 2) return;
  const i = files.tabs.indexOf(files.active);
  activate(files.tabs[(i + by + files.tabs.length) % files.tabs.length]);
}
