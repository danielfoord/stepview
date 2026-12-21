import type { SceneNode } from "./viewer";

interface Row {
  el: HTMLElement;
  childList: HTMLElement | null;
  expanded: boolean;
}

const EYE_OPEN =
  '<svg viewBox="0 0 24 24"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>';
const EYE_SHUT =
  '<svg viewBox="0 0 24 24"><path d="M3 3l18 18M10.6 5.1A10.8 10.8 0 0 1 12 5c6.4 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.1M6.6 6.6C3.8 8.4 2 12 2 12s3.6 7 10 7c1.9 0 3.5-.6 4.9-1.4" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>';

/** Lazily rendered product tree with visibility toggles. */
export class TreeView {
  private rows = new Map<SceneNode, Row>();
  private selected: SceneNode | null = null;
  root: SceneNode | null = null;

  onSelect: (n: SceneNode) => void = () => {};
  onToggle: (n: SceneNode, visible: boolean) => void = () => {};
  onFocus: (n: SceneNode) => void = () => {};
  onIsolate: (n: SceneNode) => void = () => {};

  constructor(private host: HTMLElement) {}

  set(root: SceneNode | null) {
    this.rows.clear();
    this.selected = null;
    this.root = root;
    this.host.replaceChildren();
    if (!root) {
      this.host.innerHTML = '<p class="muted pad">No model loaded.</p>';
      return;
    }
    const ul = document.createElement("ul");
    ul.className = "tree-list";
    ul.append(this.renderNode(root, 0));
    this.host.append(ul);
    this.expand(root);
    // Open the first level of big assemblies too.
    if (root.children.length === 1) this.expand(root.children[0]);
  }

  /** Re-syncs eye icons after visibility changed elsewhere. */
  refresh() {
    for (const [node, row] of this.rows) {
      row.el.classList.toggle("hidden-node", !node.visible);
      const eye = row.el.querySelector<HTMLElement>(":scope > .row > .eye");
      if (eye) eye.innerHTML = node.visible ? EYE_OPEN : EYE_SHUT;
    }
  }

  select(node: SceneNode | null, reveal = true) {
    if (this.selected) this.rows.get(this.selected)?.el.classList.remove("selected");
    this.selected = node;
    if (!node) return;
    if (reveal) {
      const path: SceneNode[] = [];
      for (let p = node.parent; p; p = p.parent) path.unshift(p);
      path.forEach((p) => this.expand(p));
    }
    const row = this.rows.get(node);
    if (row) {
      row.el.classList.add("selected");
      if (reveal) row.el.querySelector(".row")?.scrollIntoView({ block: "nearest" });
    }
  }

  private expand(node: SceneNode) {
    const row = this.rows.get(node);
    if (!row || row.expanded || !node.children.length) return;
    row.expanded = true;
    row.el.classList.add("open");
    if (!row.childList) {
      const ul = document.createElement("ul");
      for (const c of node.children) ul.append(this.renderNode(c, depthOf(c)));
      row.childList = ul;
      row.el.append(ul);
    }
    row.childList.hidden = false;
  }

  private collapse(node: SceneNode) {
    const row = this.rows.get(node);
    if (!row || !row.expanded) return;
    row.expanded = false;
    row.el.classList.remove("open");
    if (row.childList) row.childList.hidden = true;
  }

  private renderNode(node: SceneNode, depth: number): HTMLElement {
    const li = document.createElement("li");
    const row = document.createElement("div");
    row.className = "row";
    row.style.paddingLeft = `${6 + depth * 14}px`;

    const twisty = document.createElement("span");
    twisty.className = "twisty";
    if (node.children.length) twisty.textContent = "▸";
    twisty.addEventListener("click", (e) => {
      e.stopPropagation();
      const r = this.rows.get(node)!;
      r.expanded ? this.collapse(node) : this.expand(node);
    });

    const icon = document.createElement("span");
    icon.className = `icon ${node.children.length ? "asm" : "part"}`;

    const label = document.createElement("span");
    label.className = "label";
    label.textContent = node.name || "(unnamed)";
    label.title = node.name;

    const count = document.createElement("span");
    count.className = "count";
    const leaves = countLeaves(node);
    if (node.children.length) count.textContent = String(leaves);

    const eye = document.createElement("button");
    eye.className = "eye";
    eye.title = "Show / hide";
    eye.innerHTML = node.visible ? EYE_OPEN : EYE_SHUT;
    eye.addEventListener("click", (e) => {
      e.stopPropagation();
      this.onToggle(node, !node.visible);
    });

    row.append(twisty, icon, label, count, eye);
    row.addEventListener("click", () => this.onSelect(node));
    row.addEventListener("dblclick", (e) => {
      e.preventDefault();
      this.onFocus(node);
    });
    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      this.onIsolate(node);
    });

    li.append(row);
    if (!node.visible) li.classList.add("hidden-node");
    this.rows.set(node, { el: li, childList: null, expanded: false });
    return li;
  }
}

function depthOf(n: SceneNode) {
  let d = 0;
  for (let p = n.parent; p; p = p.parent) d++;
  return d;
}

export function countLeaves(n: SceneNode): number {
  if (!n.children.length) return 1;
  return n.children.reduce((s, c) => s + countLeaves(c), 0);
}
