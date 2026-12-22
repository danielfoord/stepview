// The exploded view: which bodies move together, and where to.

import * as THREE from "three";

export interface Explosion {
  /** 0 is assembled, 1 is as far apart as it goes. */
  amount: number;
  /** Assemblies this deep in the tree stay whole; 0 moves every part. */
  level: number;
}

export const ASSEMBLED: Readonly<Explosion> = { amount: 0, level: 0 };

/** How far things move at the most, times their distance from the centre. */
const SPREAD = 1.5;

/** A node of the tree. */
interface Node {
  parent: Node | null;
}

/** The node above (or at) `node` that is `level` deep, the root being 0. */
function atLevel(node: Node, level: number): Node {
  const path: Node[] = [];
  for (let n: Node | null = node; n; n = n.parent) path.unshift(n);
  return path[Math.min(level, path.length - 1)];
}

/** Puts bodies that move together (`units`) with the rest of their assembly at that level. */
export function groupUnits<T>(units: T[][], nodeOf: (body: T) => Node, level: number): T[][] {
  if (!level) return units;
  const groups = new Map<Node, T[]>();
  for (const unit of units) {
    const key = atLevel(nodeOf(unit[0]), level);
    const group = groups.get(key);
    if (group) group.push(...unit);
    else groups.set(key, [...unit]);
  }
  return [...groups.values()];
}

/** Levels worth offering besides every part, each splitting the model further than the one before. */
export function levelChoices<T>(units: T[][], nodeOf: (body: T) => Node): { level: number; groups: number }[] {
  const choices: { level: number; groups: number }[] = [];
  let most = 1;
  for (let level = 1; ; level++) {
    const nodes = new Set(units.map(([body]) => atLevel(nodeOf(body), level)));
    const deeper = units.some(([body]) => atLevel(nodeOf(body), level + 1) !== atLevel(nodeOf(body), level));
    if (nodes.size > most && nodes.size < units.length) choices.push({ level, groups: nodes.size });
    most = Math.max(most, nodes.size);
    if (!deeper) return choices;
  }
}

/** How far each body moves when fully exploded: straight out from the centre. */
export function directions<T>(
  groups: T[][],
  middle: (bodies: T[]) => THREE.Vector3 | null,
  centre: THREE.Vector3,
): Map<T, THREE.Vector3> {
  const out = new Map<T, THREE.Vector3>();
  for (const group of groups) {
    const to = middle(group)?.clone().sub(centre).multiplyScalar(SPREAD) ?? new THREE.Vector3();
    for (const body of group) out.set(body, to);
  }
  return out;
}
