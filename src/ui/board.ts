// The circuit board of a STEP file.

import { invoke } from "@tauri-apps/api/core";
import { referencesOf } from "../boardview";
import { $ } from "./dom";
import { files, isMeshTab, type Tab } from "./files";
import { renderSelection, showBoard } from "./selection";
import { syncToolbar } from "./toolbar";

/** Asks for the board of a STEP file. It can come and go while the file is open. */
export async function findBoard(tab: Tab) {
  if (isMeshTab(tab)) return;
  const board = await invoke<string | null>("board_of", { path: tab.path });
  if (tab.closed || board === tab.board) return;
  tab.board = board;
  if (tab !== files.active) return;
  syncToolbar();
  renderSelection(tab.selNodes, tab.selMesh);
}
$("#btn-board").addEventListener("click", () => showBoard(referencesOf(files.active?.selNodes ?? [])));
window.addEventListener("focus", () => files.active?.scene && void findBoard(files.active));
