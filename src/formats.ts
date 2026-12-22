// The files this viewer opens. Mirrors `is_model` in src-tauri/src/lib.rs.

export type ModelFormat = "step" | "stl" | "obj" | "3mf";

const EXTENSIONS: Record<ModelFormat, string[]> = { step: ["step", "stp"], stl: ["stl"], obj: ["obj"], "3mf": ["3mf"] };
const NAMES: Record<ModelFormat, string> = { step: "STEP", stl: "STL", obj: "OBJ", "3mf": "3MF" };
const FORMATS = Object.keys(EXTENSIONS) as ModelFormat[];

/** By its extension; null if this viewer doesn't open it. */
export function formatOf(path: string): ModelFormat | null {
  const extension = path.match(/\.([^./\\]+)$/)?.[1].toLowerCase() ?? "";
  return FORMATS.find((f) => EXTENSIONS[f].includes(extension)) ?? null;
}

/** Triangles from the start, unlike STEP. Payloads packed before STL support have no format. */
export const isMesh = (f: ModelFormat | null | undefined) => !!f && f !== "step";

/** The file can't say what its lengths are in. */
export const lacksUnits = (f: ModelFormat | null | undefined) => f === "stl" || f === "obj";

/** For the file dialog, which takes upper case as another extension. */
export function dialogFilters() {
  const both = (f: ModelFormat) => EXTENSIONS[f].flatMap((e) => [...new Set([e, e.toUpperCase()])]);
  return [
    { name: "3D models", extensions: FORMATS.flatMap(both) },
    ...FORMATS.map((f) => ({ name: NAMES[f], extensions: both(f) })),
    { name: "All files", extensions: ["*"] },
  ];
}
