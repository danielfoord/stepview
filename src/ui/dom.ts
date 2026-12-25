// Finding things in the window.

import { getCurrentWindow } from "@tauri-apps/api/window";

export const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
export const $$ = <T extends HTMLElement = HTMLElement>(sel: string) => [...document.querySelectorAll<T>(sel)];
export const appWindow = getCurrentWindow();

/** In the macOS app, ⌘O and ⌘W are menu items (see lib.rs) rather than page shortcuts. */
export const nativeMenu = !("__STEPVIEW_MOCK__" in window) && navigator.userAgent.includes("Mac");

/** Only macOS has a print dialog for a PDF; elsewhere the saved file can be printed. */
export const canPrint = navigator.userAgent.includes("Mac");

export function toggle(id: string, on?: boolean) {
  const b = $(id);
  const next = on ?? !b.classList.contains("on");
  b.classList.toggle("on", next);
  return next;
}

/** Whether one of the dialogs for exporting and printing is open. */
export const dialogOpen = () => ["#export", "#export-mesh", "#print"].some((id) => $<HTMLDialogElement>(id).open);

/** The mark of another app, for a button that opens it. The marks are in index.html. */
export function markOf(app: "jobview" | "boardview"): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#${app}`);
  svg.append(use);
  return svg;
}
