import { invoke } from "@tauri-apps/api/core";

export type MeshFormat = "stl" | "obj" | "glb";

/** Mirrors `MeshOptions` in src-tauri/src/export.rs. */
export interface MeshOptions {
  format: MeshFormat;
  quality: string;
  separate: boolean;
  /** Numbers of the bodies to write (`InstanceData.body`). */
  bodies: number[];
  /** `ModelHeader.bodies`: tells whether the file is still the one on screen. */
  total: number;
  /** What the lengths are in; the file's own units come first. */
  units: string | null;
}

export interface MeshExport {
  path: string;
  parts: number;
  triangles: number;
  /** Bodies left out because they could not be tessellated. */
  missing: number;
}

/** Suggested file name: the model's, with the format's extension. */
export function meshName(model: string, format: MeshFormat): string {
  return `${model.replace(/\.[^.]+$/, "") || "model"}.${format}`;
}

/** What the dialog says about the file it will write. */
export function meshNote(format: MeshFormat, separate: boolean, units: string | null): string {
  if (format === "glb") {
    return `${separate ? "One node per part" : "One mesh"}, with colours. In metres${units ? "" : " (the file has no units: read as mm)"}.`;
  }
  const what =
    format === "obj"
      ? `${separate ? "One object per part" : "One object"}, with colours on the vertices.`
      : separate
        ? "One solid per part, as text: a larger file."
        : "One solid, binary: for 3D printing.";
  return `${what} ${units ? "In millimetres." : "Lengths as in the file, which has no units."}`;
}

/** What to tell about an export that succeeded. */
export function meshSummary(e: MeshExport): string {
  const n = (v: number, one: string, many: string) => `${v.toLocaleString("en-US")} ${v === 1 ? one : many}`;
  const left = e.missing ? ` ${n(e.missing, "body", "bodies")} could not be tessellated and ${e.missing === 1 ? "is" : "are"} not in it.` : "";
  return `Saved ${e.path} (${n(e.parts, "part", "parts")}, ${n(e.triangles, "triangle", "triangles")}).${left}`;
}

/** Asks where to save, then writes the mesh; null if cancelled. */
export function saveMesh(path: string, name: string, options: MeshOptions): Promise<MeshExport | null> {
  return invoke<MeshExport | null>("export_mesh", { path, name, options });
}
