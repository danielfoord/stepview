// Which part the selected body is in JobView, another app.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { SceneNode } from "../viewer/scene";
import { markOf } from "./dom";
import { files } from "./files";
import { propsTable } from "./table";
import { toast } from "./toast";

/** As src-tauri/src/jobview.rs has it. */
interface Part {
  project: string;
  key: string;
  name: string;
  state: string | null;
  order: [title: string, status: string] | null;
}

/** Apps get links only on macOS. */
const hasLinks = navigator.userAgent.includes("Mac");

async function show(part: Part) {
  try {
    await invoke("show_in_jobview", { project: part.project, part: part.key });
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), true);
  }
}

/** A place in the panel that fills once JobView's project has been read. It stays empty without one. */
export function jobviewPart(node: SceneNode): HTMLElement {
  const host = document.createElement("div");
  const names: string[] = [];
  for (let n: SceneNode | null = node; n; n = n.parent) names.push(n.name);
  const head = document.createElement("div");
  head.className = "sel-section";
  head.textContent = "JobView";
  invoke<Part | null>("jobview_part", { path: files.active?.path, names }).then(
    (part) => {
      if (!part) return;
      host.append(head, propsTable([["Part", part.name], ["State", part.state ?? "not needed"], ["Works order", part.order && part.order.join(", ")]]));
      if (!hasLinks) return;
      const actions = document.createElement("div");
      actions.className = "sel-actions";
      const b = document.createElement("button");
      b.className = "ghost small";
      b.append(markOf("jobview"), "Open in JobView");
      b.addEventListener("click", () => show(part));
      actions.append(b);
      host.append(actions);
    },
    (why) => {
      const p = document.createElement("p");
      p.className = "muted";
      p.textContent = `The project can't be read. ${String(why).split("\n")[0]}`;
      host.append(head, p);
    },
  );
  return host;
}

/** Calls back when parts or works orders have changed. */
export const onJobviewChange = (then: () => void) => void listen("jobview-changed", then);
