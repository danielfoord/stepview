// The card that shows how far a file is loaded.

import { listen } from "@tauri-apps/api/event";
import { $ } from "./dom";
import { files, type Tab } from "./files";

export type Progress =
  | { stage: "reading" | "parsing" | "structure" | "packing" }
  | { stage: "meshing"; done: number; total: number };

const STAGES: Record<string, string> = {
  reading: "Reading file…",
  parsing: "Parsing STEP entities…",
  structure: "Resolving assembly structure…",
  packing: "Packing geometry…",
};

listen<Progress>("load-progress", ({ payload }) => {
  if (!files.loading) return;
  if (payload.stage === "meshing") {
    const frac = payload.total ? payload.done / payload.total : 0;
    setStage(files.loading, `Tessellating bodies… ${payload.done} / ${payload.total}`, 0.1 + frac * 0.85);
  } else {
    const frac = { reading: 0.02, parsing: 0.04, structure: 0.08, packing: 0.96 }[payload.stage];
    setStage(files.loading, STAGES[payload.stage] ?? "Working…", frac);
  }
});

export function setStage(tab: Tab, text: string, frac: number) {
  tab.stage = { text, frac };
  if (tab === files.active) syncLoading();
}

/** The loading card shows while the current tab is queued or loading. */
export function syncLoading() {
  const tab = files.active;
  const show = !!tab && tab.status !== "ready" && !tab.quiet;
  $("#loading").hidden = !show;
  if (!show) return;
  $("#loading-file").textContent = tab.name;
  $("#loading-stage").textContent = tab.stage.text;
  $("#loading-bar").style.width = `${Math.round(tab.stage.frac * 100)}%`;
}
