// The measure tool's button and panel.

import { MeasureTool } from "../measure";
import { $, toggle } from "./dom";
import { propsTable } from "./table";
import { viewer } from "./viewer";

export const measureTool = new MeasureTool(viewer, $("#viewport"));

measureTool.onChange = (sections) => {
  $<HTMLButtonElement>("#measure-clear").disabled = !sections.length;
  if (!sections.length) {
    $("#measure").innerHTML =
      '<p class="muted">Click a face, edge or corner to inspect it, then a second one to measure between them.</p>';
    return;
  }
  $("#measure").replaceChildren(
    ...sections.flatMap(({ title, rows, distance }) => {
      const head = document.createElement("div");
      head.className = "sel-title";
      head.textContent = title;
      const table = propsTable(rows);
      table.classList.toggle("distance", !!distance);
      return [head, table];
    }),
  );
};

export function setMeasure(on: boolean) {
  toggle("#btn-measure", on);
  $("#measure-panel").hidden = !on;
  measureTool.setOn(on);
}
$("#btn-measure").addEventListener("click", () => setMeasure(!measureTool.on));
$("#measure-clear").addEventListener("click", () => measureTool.clear());
