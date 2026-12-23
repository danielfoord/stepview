// The theme setting. `data-theme` on the root element selects the colours in
// styles.css; everything drawn on a canvas takes its colours from there too.

export const THEMES = ["system", "light", "dark"] as const;
/** What the user chose. */
export type Theme = (typeof THEMES)[number];

const KEY = "theme"; // also read by public/theme.js

export const isTheme = (s: unknown): s is Theme => THEMES.includes(s as Theme);

/** The colours to show for a choice. */
export function resolveTheme(choice: Theme, systemIsLight: boolean): "light" | "dark" {
  return choice === "system" ? (systemIsLight ? "light" : "dark") : choice;
}

export class ThemeSetting {
  choice: Theme;
  private onChange: () => void;
  private system = matchMedia("(prefers-color-scheme: light)");

  /** `onChange` is called when other colours are showing. */
  constructor(onChange: () => void) {
    this.onChange = onChange;
    const saved = localStorage.getItem(KEY);
    this.choice = isTheme(saved) ? saved : "system";
    this.system.addEventListener("change", () => this.apply());
  }

  set(choice: Theme) {
    this.choice = choice;
    localStorage.setItem(KEY, choice);
    this.apply();
  }

  private apply() {
    const root = document.documentElement;
    const theme = resolveTheme(this.choice, this.system.matches);
    if (root.dataset.theme === theme) return;
    root.dataset.theme = theme;
    this.onChange();
  }
}

/** Colours of the 3D view, from the variables of the same names in styles.css. */
export function viewColors() {
  const css = getComputedStyle(document.documentElement);
  const get = (name: string) => css.getPropertyValue(`--${name}`).trim();
  return {
    /** From the middle of the background to its edge. */
    background: [get("view-1"), get("view-2"), get("view-3")] as const,
    gridAxis: get("grid-axis"),
    grid: get("grid"),
    edge: get("edge"),
    /** Edges in the edges-only mode, against the background. */
    wire: get("wire"),
    /** Parts without a colour of their own. */
    part: get("part"),
    /** Their cut faces in a section. */
    cut: get("brand"),
    cubeFace: get("cube-face"),
    cubeText: get("cube-text"),
    cubeLine: get("cube-line"),
    /** Edges found by the mesh check. */
    open: get("problem-open"),
    nonManifold: get("problem-many"),
    flipped: get("problem-flipped"),
    accent: get("accent"),
    x: get("axis-x"),
    y: get("axis-y"),
    z: get("axis-z"),
  };
}
export type ViewColors = ReturnType<typeof viewColors>;
