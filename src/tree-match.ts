// Finds the same nodes in two versions of a model tree.

interface Node<T> {
  name: string;
  children: T[];
}

/**
 * Pairs nodes by their path of names; the first "bolt" of an assembly goes with
 * the first one in the other version, and so on. The roots always match.
 */
export function matchTrees<T extends Node<T>>(from: T, to: T): Map<T, T> {
  const pairs = new Map<T, T>();
  const pair = (a: T, b: T) => {
    pairs.set(a, b);
    const byName = new Map<string, T[]>();
    for (const c of b.children) {
      const same = byName.get(c.name);
      if (same) same.push(c);
      else byName.set(c.name, [c]);
    }
    const used = new Map<string, number>();
    for (const c of a.children) {
      const n = used.get(c.name) ?? 0;
      used.set(c.name, n + 1);
      const other = byName.get(c.name)?.[n];
      if (other) pair(c, other);
    }
  };
  pair(from, to);
  return pairs;
}
