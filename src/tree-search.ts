// Finds nodes of the model tree by name.

/** The parts of a tree node that searching needs. */
export interface Named<T> {
  name: string;
  parent: T | null;
  children: T[];
}

export interface Found<T> {
  /** Nodes whose own name matches, in tree order. */
  matches: T[];
  /** Matches, everything above them, and what is inside them. */
  shown: Set<T>;
  /** Nodes to open so that every match can be seen. */
  open: Set<T>;
}

export const labelOf = (n: { name: string }) => n.name || "(unnamed)";

/** Matches `query` as typed, ignoring case. Null for a blank query. */
export function pattern(query: string): RegExp | null {
  const text = query.trim();
  return text ? new RegExp(text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&"), "giu") : null;
}

/** Splits `text` into pieces, saying which of them match. */
export function pieces(text: string, find: RegExp): { text: string; hit: boolean }[] {
  const out = [];
  let end = 0;
  for (const m of text.matchAll(find)) {
    if (m.index > end) out.push({ text: text.slice(end, m.index), hit: false });
    out.push({ text: m[0], hit: true });
    end = m.index + m[0].length;
  }
  if (end < text.length) out.push({ text: text.slice(end), hit: false });
  return out;
}

export function search<T extends Named<T>>(root: T, find: RegExp): Found<T> {
  const found: Found<T> = { matches: [], shown: new Set(), open: new Set() };
  const walk = (node: T, inside: boolean) => {
    // `search` ignores the position a global pattern remembers.
    const hit = labelOf(node).search(find) >= 0;
    if (hit) {
      found.matches.push(node);
      for (let p = node.parent; p && !found.open.has(p); p = p.parent) {
        found.open.add(p);
        found.shown.add(p);
      }
    }
    if (hit || inside) found.shown.add(node);
    for (const c of node.children) walk(c, hit || inside);
  };
  walk(root, false);
  return found;
}

/**
 * What selecting all matches should select: an assembly only counts if nothing
 * inside it matches, so "bolt" picks the bolts and not all of "nut-bolt-assembly".
 */
export function innermost<T extends Named<T>>(found: Found<T>): T[] {
  return found.matches.filter((n) => !found.open.has(n));
}
