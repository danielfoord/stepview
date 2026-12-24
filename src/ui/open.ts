// Files opened from elsewhere: the recent ones, links, the system, and dropped on the window.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { formatOf } from "../formats";
import { $, appWindow } from "./dom";
import { files } from "./files";
import { openPaths, showParts } from "./load";
import { toast } from "./toast";

appWindow.onDragDropEvent(({ payload }) => {
  const drop = $("#drop");
  if (payload.type === "enter" || payload.type === "over") {
    drop.hidden = false;
  } else if (payload.type === "drop") {
    drop.hidden = true;
    const models = payload.paths.filter(formatOf);
    if (models.length) openPaths(models);
    if (models.length < payload.paths.length) {
      const skipped = payload.paths.length - models.length;
      toast(
        models.length
          ? `Skipped ${skipped} file(s) that aren't STEP, STL, OBJ or 3MF.`
          : "That doesn't look like a STEP, STL, OBJ or 3MF file.",
        !models.length,
      );
    }
  } else {
    drop.hidden = true;
  }
});

interface RecentFile {
  path: string;
  name: string;
  folder: string;
  exists: boolean;
}

/** The list on the empty screen. */
function renderRecent(recent: RecentFile[]) {
  $("#recent").hidden = !recent.length;
  $("#recent-list").replaceChildren(
    ...recent.map((f) => {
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

/** Mirrors `Request` in `src-tauri/src/link.rs`. */
interface OpenRequest {
  path: string;
  parts: string[];
}

async function openPending() {
  const asked = await invoke<OpenRequest[]>("take_pending_files");
  if (!asked.length) return;
  openPaths(asked.map((f) => f.path));
  for (const { path, parts } of asked) {
    const tab = files.tabs.find((t) => t.path === path);
    if (!tab || !parts.length) continue;
    tab.parts = parts;
    if (tab.status === "ready") showParts(tab);
  }
}
listen("open-file", openPending);
openPending();
