// The slider that takes the model apart.

import { $ } from "./dom";
import { measureTool } from "./measure";
import { fmt } from "./table";
import { viewer } from "./viewer";

const explodeAmount = $<HTMLInputElement>("#explode-amount");
const explodeLevel = $<HTMLSelectElement>("#explode-level");

/** Shows the current tab's exploded view settings, if it has parts to move. */
export function syncExplode() {
  const { parts, levels } = viewer.explodeChoices();
  const { amount, level } = viewer.explosion;
  $("#explode").hidden = parts < 2;
  explodeLevel.replaceChildren(
    new Option(`Every part (${fmt.format(parts)})`, "0"),
    ...levels.map((l) => new Option(`Tree level ${l.level} (${fmt.format(l.groups)} groups)`, String(l.level))),
  );
  explodeLevel.hidden = !levels.length;
  explodeLevel.value = String(level);
  explodeAmount.value = String(Math.round(amount * 100));
  $("#explode-percent").textContent = `${explodeAmount.value}%`;
  // A reloaded file can have other levels.
  if (explodeLevel.selectedIndex < 0) {
    explodeLevel.value = "0";
    setExplode(Number(explodeAmount.value));
  }
}

function setExplode(percent: number) {
  explodeAmount.value = String(percent);
  $("#explode-percent").textContent = `${percent}%`;
  viewer.setExplosion({ amount: percent / 100, level: Number(explodeLevel.value) });
  measureTool.refresh();
}
explodeAmount.addEventListener("input", () => setExplode(Number(explodeAmount.value)));
explodeLevel.addEventListener("change", () => setExplode(Number(explodeAmount.value)));
explodeAmount.addEventListener("dblclick", () => setExplode(0));

// So that F and the other shortcuts work after dragging.
explodeAmount.addEventListener("pointerup", () => explodeAmount.blur());
