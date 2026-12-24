// The mouse on the view: clicks, apart from dragging, which turns the model.

export interface PointerActions {
  click(x: number, y: number): void;
  doubleClick(x: number, y: number): void;
  /** Without a position when it leaves, and while dragging (also when that starts on the view cube). */
  hover(at: { x: number; y: number } | null): void;
}

export function listen(el: HTMLElement, to: PointerActions) {
  let down: { x: number; y: number } | null = null;
  el.addEventListener("pointerdown", (e) => {
    down = { x: e.clientX, y: e.clientY };
  });
  el.addEventListener("pointerup", (e) => {
    if (!down || e.button !== 0) return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    down = null;
    if (moved <= 4) to.click(e.clientX, e.clientY);
  });
  el.addEventListener("pointermove", (e) => to.hover(e.buttons ? null : { x: e.clientX, y: e.clientY }));
  el.addEventListener("pointerleave", () => to.hover(null));
  el.addEventListener("dblclick", (e) => to.doubleClick(e.clientX, e.clientY));
}
