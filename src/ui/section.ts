// The bar for the section planes.

import { axisPlane, MAX_PLANES, nextPlane, type SectionPlane } from "../section";
import { $, toggle } from "./dom";
import { viewer } from "./viewer";

/** The section plane that waits for a click on a face. */
export let pickingPlane: number | null = null;

export function setSection(on: boolean) {
  viewer.setSection(on);
  toggle("#btn-section", on);
  stopPickingPlane();
}

export function stopPickingPlane() {
  pickingPlane = null;
  viewer.pickFace(null);
  showSection();
}

function showSection() {
  $("#section-bar").hidden = !viewer.sectionOn;
  $("#section-add").hidden = viewer.sectionPlanes.length >= MAX_PLANES;
  $("#section-planes").replaceChildren(...viewer.sectionPlanes.map(planeRow));
}

function planeRow(plane: SectionPlane, i: number) {
  const change = (to: Partial<SectionPlane>) =>
    viewer.setSection(true, viewer.sectionPlanes.map((p, j) => (j === i ? { ...p, ...to } : p)));
  const button = (text: string, title: string, on: boolean, click: () => void) => {
    const b = document.createElement("button");
    b.textContent = text;
    b.title = title;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", String(on));
    b.addEventListener("click", click);
    return b;
  };
  const picking = pickingPlane === i;
  const row = document.createElement("div");
  row.className = "section-plane";
  row.setAttribute("role", "group");
  row.setAttribute("aria-label", `Section plane ${i + 1}`);

  const kinds = document.createElement("div");
  kinds.className = "group small";
  for (const axis of ["x", "y", "z"] as const) {
    const { normal } = axisPlane(axis);
    kinds.append(
      button(axis.toUpperCase(), `Cut across ${axis.toUpperCase()}`, !picking && plane.axis === axis, () => {
        change({ axis, normal });
        stopPickingPlane();
      }),
    );
  }
  kinds.append(
    button(picking ? "Click a face…" : "Face", "Cut along a face of the model", picking || !plane.axis, () => {
      if (picking) return stopPickingPlane();
      pickingPlane = i;
      viewer.pickFace((face) => {
        if (face) change(face);
        stopPickingPlane();
      });
      showSection();
    }),
  );

  const pos = document.createElement("input");
  pos.type = "range";
  pos.min = "0";
  pos.max = "1000";
  pos.value = String(Math.round(plane.pos * 1000));
  pos.setAttribute("aria-label", `Position of section plane ${i + 1}`);
  pos.addEventListener("input", () => change({ pos: Number(pos.value) / 1000 }));

  const flip = button("Flip", "Cut away the other side", false, () => change({ flip: !viewer.sectionPlanes[i].flip }));
  flip.className = "ghost small";
  flip.removeAttribute("aria-pressed");
  row.append(kinds, pos, flip);
  if (viewer.sectionPlanes.length > 1) {
    const remove = button("×", "Remove this plane", false, () => {
      viewer.setSection(true, viewer.sectionPlanes.filter((_, j) => j !== i));
      stopPickingPlane();
    });
    remove.className = "ghost small";
    remove.removeAttribute("aria-pressed");
    remove.setAttribute("aria-label", `Remove section plane ${i + 1}`);
    row.append(remove);
  }
  return row;
}
$("#btn-section").addEventListener("click", () => setSection(!viewer.sectionOn));

$("#section-add").addEventListener("click", () => {
  viewer.setSection(true, [...viewer.sectionPlanes, nextPlane([...viewer.sectionPlanes])]);
  stopPickingPlane();
});
