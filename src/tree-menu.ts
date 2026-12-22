// The menu of a tree row: show, hide, isolate, and the appearance of its parts.

import type { Appearance } from "./appearance";

/** Colours to pick from without opening the colour picker. */
const COLORS: [name: string, color: string][] = [
  ["Red", "#d64541"],
  ["Orange", "#e8872e"],
  ["Yellow", "#e6c229"],
  ["Green", "#4caf50"],
  ["Teal", "#1fa39a"],
  ["Blue", "#3d7fd6"],
  ["Purple", "#8e5bd0"],
  ["Pink", "#d9629f"],
  ["White", "#f2f2f2"],
  ["Light grey", "#b4bac2"],
  ["Dark grey", "#5b626c"],
  ["Black", "#23262b"],
];

export interface MenuTarget {
  title: string;
  visible: boolean;
  /** What its bodies have in common; see `common`. */
  look: { color: string | null; opacity: number | null };
  /** Whether there is anything to reset. */
  changed: boolean;
}

export interface MenuActions {
  isolate(): void;
  setVisible(visible: boolean): void;
  /** Returns the target as it is afterwards. */
  setLook(change: Partial<Appearance>): MenuTarget;
  closed(): void;
}

export class TreeMenu {
  private el: HTMLElement | null = null;
  private actions: MenuActions | null = null;

  constructor() {
    window.addEventListener(
      "pointerdown",
      (e) => {
        if (this.el && !this.el.contains(e.target as Node)) this.close();
      },
      true,
    );
    window.addEventListener("resize", () => this.close());
  }

  get isOpen() {
    return !!this.el;
  }

  close() {
    const { el, actions } = this;
    if (!el) return;
    this.el = this.actions = null;
    el.remove();
    actions!.closed();
  }

  /** Opens at a page position. */
  open(x: number, y: number, target: MenuTarget, actions: MenuActions) {
    this.close();
    const el = document.createElement("div");
    el.className = "floating tree-menu";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-label", target.title);

    const title = document.createElement("div");
    title.className = "tree-menu-title";
    title.textContent = title.title = target.title;

    const item = (text: string, run: () => void) => {
      const b = document.createElement("button");
      b.className = "ghost small";
      b.textContent = text;
      b.addEventListener("click", run);
      return b;
    };
    const isolate = item("Isolate", () => {
      this.close();
      actions.isolate();
    });
    const show = item(target.visible ? "Hide" : "Show", () => {
      this.close();
      actions.setVisible(!target.visible);
    });

    const swatches = COLORS.map(([name, color]) => {
      const b = document.createElement("button");
      b.className = "color";
      b.style.background = color;
      b.title = name;
      b.setAttribute("aria-label", name);
      b.addEventListener("click", () => sync(actions.setLook({ color })));
      return b;
    });
    const colors = document.createElement("div");
    colors.className = "colors";
    colors.setAttribute("role", "group");
    colors.setAttribute("aria-label", "Colour");
    colors.append(...swatches);

    const other = document.createElement("input");
    other.type = "color";
    other.addEventListener("input", () => sync(actions.setLook({ color: other.value })));
    const otherLabel = document.createElement("label");
    otherLabel.append("Other colour", other);

    const slider = document.createElement("input");
    slider.type = "range";
    slider.min = "0";
    slider.max = "90";
    slider.step = "5";
    slider.addEventListener("input", () => sync(actions.setLook({ opacity: 1 - Number(slider.value) / 100 })));
    const amount = document.createElement("output");
    const sliderLabel = document.createElement("label");
    sliderLabel.append("Transparency", slider, amount);

    const reset = item("Reset appearance", () => sync(actions.setLook({ color: null, opacity: 1 })));

    const sync = ({ look, changed }: MenuTarget) => {
      swatches.forEach((b, i) => b.setAttribute("aria-pressed", String(COLORS[i][1] === look.color)));
      if (look.color) other.value = look.color;
      const percent = look.opacity === null ? null : Math.round((1 - look.opacity) * 100);
      slider.value = String(percent ?? 0);
      amount.textContent = percent === null ? "mixed" : `${percent}%`;
      reset.disabled = !changed;
    };
    sync(target);

    const top = document.createElement("div");
    top.className = "tree-menu-actions";
    top.append(isolate, show);
    el.append(title, top, colors, otherLabel, sliderLabel, reset);
    document.body.append(el);
    // Inside the window, whatever row it is for.
    el.style.left = `${Math.max(4, Math.min(x, window.innerWidth - el.offsetWidth - 4))}px`;
    el.style.top = `${Math.max(4, Math.min(y, window.innerHeight - el.offsetHeight - 4))}px`;
    this.el = el;
    this.actions = actions;
    isolate.focus({ preventScroll: true });
  }
}
