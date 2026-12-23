// Decodes the binary payload produced by `src-tauri/loader/src/step/pack.rs`.

import type { Mass } from "./mass";
import type { ModelFormat } from "./formats";
import type { Check } from "./mesh-check";
import type { BodyInfo, Product } from "./metadata";

export type Range = [offset: number, length: number];

export interface ShellHeader {
  stepId: number;
  color: [number, number, number] | null;
  faces: number;
  failedFaces: number;
  bbox: [number, number, number, number, number, number];
  /** Absent in payloads packed before mass properties. */
  mass?: Mass;
  /** Absent in payloads packed before mesh checks. `lines`: see `lineRanges`. */
  check?: Check & { lines: Range };
  positions: Range;
  normals: Range;
  indices: Range;
  colors: Range | null;
  edges: Range;
  /** `[first triangle, count]` per B-rep face. */
  faceRanges: Range;
  /** Analytic surface per face; absent in payloads packed before measuring. */
  faceGeoms?: Range;
}

export interface InstanceData {
  /** Its number for exporting; counts bodies that failed too. */
  body: number;
  shell: number;
  name: string;
  matrix: number[];
  /** Index into `ModelHeader.bodyInfos`. */
  info?: number;
}

export interface TreeData {
  name: string;
  children: TreeData[];
  instances: InstanceData[];
  /** Index into `ModelHeader.products`. */
  product?: number;
  /** What the assembly calls this one of the product, such as J1 on a circuit board. */
  occurrence?: string;
}

export interface ModelHeader {
  /** Absent in payloads packed before STL support: treat as "step". */
  format?: ModelFormat;
  fileName: string;
  /** For files that have none, what the user says they are in. */
  units: string | null;
  schema: string | null;
  originatingSystem: string | null;
  parseMs: number;
  meshMs: number;
  failedShells: number;
  /** Bodies in the file, with those that failed. */
  bodies: number;
  shells: ShellHeader[];
  /** Both absent in payloads packed before metadata. */
  products?: Product[];
  bodyInfos?: BodyInfo[];
  tree: TreeData;
}

export interface ShellData {
  header: ShellHeader;
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  colors: Uint8Array | null;
  edges: Float32Array;
  /** Both empty for meshes, which have no B-rep faces. */
  faceRanges: Uint32Array;
  faceGeoms: Float32Array;
  /** Both ends of each edge that `header.check` counts. */
  problems: Float32Array;
}

export interface DecodedModel {
  header: ModelHeader;
  shells: ShellData[];
  bytes: number;
}

export function decodeModel(buf: ArrayBuffer): DecodedModel {
  const view = new DataView(buf);
  const magic = String.fromCharCode(...new Uint8Array(buf, 0, 4));
  if (magic !== "STPV") throw new Error("Unexpected payload from loader");
  const jsonLen = view.getUint32(4, true);
  const json = new TextDecoder().decode(new Uint8Array(buf, 8, jsonLen));
  const header = JSON.parse(json) as ModelHeader;
  const blob = 8 + Math.ceil(jsonLen / 4) * 4;

  const f32 = ([off, len]: Range) => new Float32Array(buf, blob + off, len);
  const u32 = ([off, len]: Range) => new Uint32Array(buf, blob + off, len);
  const shells = header.shells.map((h) => ({
    header: h,
    positions: f32(h.positions),
    normals: f32(h.normals),
    indices: u32(h.indices),
    colors: h.colors ? new Uint8Array(buf, blob + h.colors[0], h.colors[1]) : null,
    edges: f32(h.edges),
    faceRanges: u32(h.faceRanges),
    faceGeoms: h.faceGeoms ? f32(h.faceGeoms) : new Float32Array(),
    problems: h.check ? f32(h.check.lines) : new Float32Array(),
  }));
  return { header, shells, bytes: buf.byteLength };
}
