// The search above the tree.

import { $ } from "./dom";
import { files } from "./files";
import { fmt } from "./table";
import { viewer } from "./viewer";

const searchBox = $<HTMLInputElement>("#tree-search");

/** Shows the current tab's search. */
export function syncSearch() {
  const tree = files.active?.scene ? files.active.tree : null;
  searchBox.disabled = !tree;
  const query = tree?.query ?? "";
  if (searchBox.value !== query) searchBox.value = query;
  const n = tree?.matchCount ?? null;
  $("#tree-count").textContent = n === null ? "" : n === 0 ? "No matches" : n === 1 ? "1 match" : `${fmt.format(n)} matches`;
}

function setSearch(query: string) {
  if (!files.active) return;
  files.active.tree.filter(query);
  if (query) $("#tree").scrollTop = 0;
  syncSearch();
}

export function focusSearch() {
  searchBox.focus();
  searchBox.select();
}

searchBox.addEventListener("input", () => setSearch(searchBox.value));

searchBox.addEventListener("keydown", (e) => {
  if (e.isComposing) return;
  if (e.key === "Enter") {
    const nodes = files.active?.tree.matches ?? [];
    if (!nodes.length) return;
    viewer.select(nodes);
    searchBox.blur(); // so that H, I and F act on the selection
  } else if (e.key === "Escape") {
    e.preventDefault();
    if (searchBox.value) setSearch("");
    else searchBox.blur();
  }
});
