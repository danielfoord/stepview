// The parts of a circuit board in its STEP file.

interface Placed<T> {
  occurrence?: string;
  parent: T | null;
}

/** The references of these parts on the board, such as J1. A body inside a part counts as the part. */
export function referencesOf<T extends Placed<T>>(nodes: T[]): string[] {
  const of = (node: T): string | undefined => node.occurrence ?? (node.parent ? of(node.parent) : undefined);
  return [...new Set(nodes.map(of))].filter((r) => r !== undefined);
}
