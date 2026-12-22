// How a body is drawn when the user has changed it from what the file says.

export interface Appearance {
  /** As "#rrggbb"; null for the file's colour. */
  color: string | null;
  /** 1 is solid. */
  opacity: number;
}

/** As in the file. */
export const ORIGINAL: Readonly<Appearance> = { color: null, opacity: 1 };

export const isOriginal = (a: Appearance) => a.color === null && a.opacity === 1;

/** Opacity of surfaces in the X-ray mode. */
const XRAY = 0.22;

/** Opacity to draw a body with: X-ray never makes a see-through one more solid. */
export function shownOpacity(own: number, xray: boolean) {
  return xray ? Math.min(XRAY, own) : own;
}

/** What several bodies have in common: null where they differ, or have no colour of their own. */
export function common(all: Appearance[]): { color: string | null; opacity: number | null } {
  const same = <T>(values: T[]) => (new Set(values).size === 1 ? values[0] : null);
  return { color: same(all.map((a) => a.color)), opacity: same(all.map((a) => a.opacity)) };
}
