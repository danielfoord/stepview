import { type Found, innermost, labelOf, pattern, pieces, search } from "./tree-search";
import type { SceneNode } from "./viewer/scene";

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
  private selected: SceneNode[] = [];
  private find: RegExp | null = null;
  private found: Found<SceneNode> | null = null;
  /** Rows that were open before searching. */
  private openBefore: SceneNode[] = [];
  /** The search text; set it with `filter`. */
  query = "";
  root: SceneNode | null = null;

  onSelect: (n: SceneNode) => void = () => {};
  onToggle: (n: SceneNode, visible: boolean) => void = () => {};
  onFocus: (n: SceneNode) => void = () => {};
  /** A right click, with its page position. */
  onMenu: (n: SceneNode, x: number, y: number) => void = () => {};

  constructor(private host: HTMLElement) {}

  /** Shows a new tree, with the given nodes open if there are any. */
  set(root: SceneNode | null, open: SceneNode[] = []) {
    this.rows.clear();
    this.selected = [];
    this.find = null;
    this.found = null;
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
    if (open.length) {
      open.forEach((n) => this.expand(n)); // parents first, as `openNodes` has them
    } else {
      this.expand(root);
      // Open the first level of big assemblies too.
      if (root.children.length === 1) this.expand(root.children[0]);
    }
    if (this.query) this.filter(this.query);
  }

  /** Nodes that are open, parents first; while searching, those that were open before. */
  get openNodes(): SceneNode[] {
    if (this.find) return this.openBefore;
    // Rows are made when their parent is opened, so they are in this order.
    return [...this.rows].filter(([, r]) => r.expanded).map(([n]) => n);
  }

  /** Shows only the nodes whose name contains `query`, and what is around them. */
  filter(query: string) {
    this.query = query;
    if (!this.root) return;
    const find = pattern(query);
    if (!find && !this.find) return;
    const open = [...this.rows].filter(([, r]) => r.expanded).map(([n]) => n);
    if (!this.find) this.openBefore = open;
    this.find = find;
    this.found = find && search(this.root, find);
    const { found } = this;
    // Rows made while opening come out filtered; the ones there already need it.
    for (const [node, row] of this.rows) this.applyFilter(node, row.el);
    const wanted = found?.open ?? new Set(this.openBefore);
    for (const n of open) if (!wanted.has(n)) this.collapse(n);
    // From the top down: a row exists only once its parent has been opened.
    const expand = (n: SceneNode) => {
      if (!wanted.has(n)) return;
      this.expand(n);
      n.children.forEach(expand);
    };
    expand(this.root);
    // Show where the selection is once the whole tree is back.
    if (!found) this.select(this.selected);
  }

  /** How many names match, or null when not searching. */
  get matchCount() {
    return this.found?.matches.length ?? null;
  }

  /** What selecting all matches selects. */
  get matches(): SceneNode[] {
    return this.found ? innermost(this.found) : [];
  }

  private applyFilter(node: SceneNode, li: HTMLElement) {
    li.hidden = !!this.found && !this.found.shown.has(node);
    const label = li.querySelector<HTMLElement>(":scope > .row > .label")!;
    if (!this.find) {
      if (label.childElementCount) label.textContent = labelOf(node);
      return;
    }
    if (li.hidden) return;
    label.replaceChildren(
      ...pieces(labelOf(node), this.find).map(({ text, hit }) => {
        if (!hit) return text;
        const mark = document.createElement("mark");
        mark.textContent = text;
        return mark;
      }),
    );
  }

  /** Re-syncs eye icons after visibility changed elsewhere. */
  refresh() {
    for (const [node, row] of this.rows) {
      row.el.classList.toggle("hidden-node", !node.visible);
      const eye = row.el.querySelector<HTMLElement>(":scope > .row > .eye");
      if (eye) eye.innerHTML = node.visible ? EYE_OPEN : EYE_SHUT;
    }
  }

  /** Marks the nodes as selected, and opens the tree to show them. */
  select(nodes: SceneNode[]) {
    for (const n of this.selected) this.rows.get(n)?.el.classList.remove("selected");
    this.selected = nodes;
    for (const node of nodes) {
      const path: SceneNode[] = [];
      for (let p = node.parent; p; p = p.parent) path.unshift(p);
      path.forEach((p) => this.expand(p));
      this.rows.get(node)?.el.classList.add("selected");
    }
    if (nodes.length) this.rows.get(nodes[0])?.el.querySelector(".row")?.scrollIntoView({ block: "nearest" });
  }

  /** Marks the rows that a menu is open for. */
  mark(nodes: SceneNode[]) {
    for (const [node, row] of this.rows) row.el.classList.toggle("menu-open", nodes.includes(node));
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
    label.textContent = labelOf(node);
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
      this.onMenu(node, e.clientX, e.clientY);
    });

    li.append(row);
    if (!node.visible) li.classList.add("hidden-node");
    this.applyFilter(node, li);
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
