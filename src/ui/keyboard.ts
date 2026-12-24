// The keyboard.

import { shortcutText } from "../shortcuts";
import { dialogOpen, nativeMenu, toggle } from "./dom";
import { showExport } from "./export-image";
import { showMeshExport } from "./export-mesh";
import { files } from "./files";
import { chooseFiles, reload } from "./load";
import { measureTool, setMeasure } from "./measure";
import { showPrint } from "./print";
import { focusSearch } from "./search";
import { pickingPlane, setSection, stopPickingPlane } from "./section";
import { activate, closeTab, cycle } from "./tabs";
import { setMode } from "./toolbar";
import { treeMenu } from "./tree-menu";
import { viewer } from "./viewer";
import { isolate, setVisible, showAll } from "./visibility";

for (const name of ["title", "placeholder"]) {
  for (const e of document.querySelectorAll(`[${name}]`)) {
    e.setAttribute(name, shortcutText(e.getAttribute(name)!, navigator.userAgent.includes("Mac")));
  }
}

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
    const tab = n === 9 ? files.tabs[files.tabs.length - 1] : files.tabs[n - 1];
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
    if (files.active) closeTab(files.active);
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
    if (files.active) reload(files.active, false);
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
  const selNodes = files.active?.selNodes ?? [];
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
