// The message at the bottom of the window.

import { $ } from "./dom";

let toastTimer = 0;

/** `busy` keeps the message up until the next one. */
export function toast(msg: string, error = false, busy = false) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.toggle("error", error);
  t.hidden = false;
  clearTimeout(toastTimer);
  if (!busy) toastTimer = window.setTimeout(() => (t.hidden = true), error ? 9000 : 5000);
}
$("#toast").addEventListener("click", () => ($("#toast").hidden = true));
