// Loading files again when they change on disk.

import { listen } from "@tauri-apps/api/event";
import { $ } from "./dom";
import { files } from "./files";
import { reload } from "./load";
import { renderTabs } from "./tabs";
import { toast } from "./toast";

const AUTO_RELOAD = "auto-reload";
let autoReload = localStorage.getItem(AUTO_RELOAD) !== "off";

function setAutoReload(on: boolean) {
  autoReload = on;
  localStorage.setItem(AUTO_RELOAD, on ? "on" : "off");
  $("#btn-autoreload").classList.toggle("on", on);
  $("#btn-autoreload").setAttribute("aria-pressed", String(on));
  if (on) for (const t of files.tabs) if (t.stale) reload(t, true);
}
$("#btn-autoreload").addEventListener("click", () => setAutoReload(!autoReload));
setAutoReload(autoReload);

listen<string>("file-changed", ({ payload }) => {
  const tab = files.tabs.find((t) => t.path === payload);
  if (!tab) return;
  tab.stale = true;
  if (autoReload) reload(tab, true);
  else {
    renderTabs();
    toast(`${tab.name} changed on disk. Reload it with ${navigator.userAgent.includes("Mac") ? "⌘R" : "Ctrl+R"}.`);
  }
});
