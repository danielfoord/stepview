import { isMesh } from "./formats";
import * as THREE from "three";
import {
  EdgeIndex,
  describe,
  faceOfTriangle,
  formatAngle,
  lengthFormat,
  measure,
  movePick,
  placeEdge,
  placeGeom,
  unpackGeom,
  type FaceGeom,
  type Pick,
  type Row,
} from "./measure-math";
import type { Viewer } from "./viewer";
import type { MeshInfo, ModelScene } from "./viewer/scene";

/** How near the pointer must be to snap, in CSS pixels. */
const VERTEX_SNAP = 10;
const EDGE_SNAP = 7;
/** Snap candidates to test for being hidden, nearest first. */
const MAX_TESTS = 4;

const SVG = "http://www.w3.org/2000/svg";

export interface Section {
  title: string;
  rows: Row[];
  /** Whether the first row is the distance that was measured. */
  distance?: boolean;
}

/** A clicked spot, in the assembled model, and the body it is on. */
interface Placed {
  pick: Pick;
  mesh: THREE.Mesh;
}

/** The hovered or clicked spot, and the B-rep face to highlight, if any. */
interface Target {
  pick: Pick;
  mesh: THREE.Mesh;
  face: number;
}

/**
 * The measure tool: click one thing to inspect it, a second to measure between
 * them. Each open model keeps its own measurement. In an exploded view, spots are
 * shown where the parts are now, but measured where the parts belong.
 */
export class MeasureTool {
  private enabled = false;
  private picks = new WeakMap<ModelScene, Placed[]>();
  private shown: ModelScene | null = null;
  private hover: Target | null = null;
  private pointer: { x: number; y: number } | null = null;
  private queued = false;
  private edges = new WeakMap<THREE.BufferGeometry, EdgeIndex>();
  private highlights = new WeakMap<THREE.BufferGeometry, THREE.BufferGeometry>();
  private highlight: THREE.Mesh;
  private svg = document.createElementNS(SVG, "svg");

  /** Called with what to list in the panel whenever the measurement changes. */
  onChange: (sections: Section[]) => void = () => {};

  constructor(
    private viewer: Viewer,
    host: HTMLElement,
  ) {
    this.svg.setAttribute("class", "measure-overlay");
    host.append(this.svg);

    const material = new THREE.MeshBasicMaterial({
      color: "#5aa9f0",
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
      depthWrite: false,
      toneMapped: false,
    });
    viewer.clipped.push(material);
    this.highlight = new THREE.Mesh(new THREE.BufferGeometry(), material);
    this.highlight.matrixAutoUpdate = false;
    this.highlight.visible = false;
    viewer.scene.add(this.highlight);

    const el = viewer.renderer.domElement;
    el.addEventListener("pointermove", (e) => {
      // Not while dragging: that turns the model.
      this.pointer = e.buttons ? null : { x: e.clientX, y: e.clientY };
      this.queueHover();
    });
    el.addEventListener("pointerleave", () => {
      this.pointer = null;
      this.queueHover();
    });
    viewer.onFrame = () => {
      if (viewer.current !== this.shown) {
        this.shown = viewer.current;
        this.setHover(null);
        this.changed();
      }
      this.draw();
    };
  }

  /** The measurement as drawn over the viewport. */
  get overlay() {
    return this.svg;
  }

  get on() {
    return this.enabled;
  }

  /** Whether there is anything for `clear` to remove. */
  get hasPicks() {
    return this.current().length > 0;
  }

  setOn(on: boolean) {
    this.enabled = on;
    this.viewer.onClick = on ? (x, y) => this.click(x, y) : null;
    this.viewer.renderer.domElement.classList.toggle("measuring", on);
    this.setHover(null);
    this.changed();
  }

  clear() {
    const scene = this.viewer.current;
    if (scene) this.picks.delete(scene);
    this.changed();
  }

  private current(): Placed[] {
    const scene = this.viewer.current;
    return (scene && this.picks.get(scene)) ?? [];
  }

  private click(x: number, y: number) {
    const scene = this.viewer.current;
    const target = this.find(x, y);
    if (!scene || !target) return;
    const picks = this.current();
    // The second click of a double-click is not a second point.
    const placed = { pick: movePick(target.pick, this.viewer.moved(target.mesh).negate()), mesh: target.mesh };
    if (picks.length === 1 && picks[0].mesh === placed.mesh && picks[0].pick.point.distanceTo(placed.pick.point) < 1e-9) return;
    this.picks.set(scene, picks.length === 1 ? [picks[0], placed] : [placed]);
    this.changed();
  }

  // --------------------------------------------------------------- finding

  private find(x: number, y: number): Target | null {
    const hit = this.viewer.hit(x, y);
    const scene = this.viewer.current;
    if (!hit || !scene?.model) return null;
    const mesh = hit.object as THREE.Mesh;
    const shell = scene.model.shells[(mesh.userData as MeshInfo).shell];
    const face = hit.cap ? -1 : faceOfTriangle(shell.faceRanges, hit.faceIndex ?? -1);

    const snapped = this.snap(x, y, mesh, scene);
    if (snapped) return { pick: snapped, mesh, face };

    if (hit.cap) {
      const geom: FaceGeom = { kind: "plane", point: hit.point.clone(), normal: hit.cap.normal.clone().negate() };
      return { pick: { on: "face", point: hit.point.clone(), geom, cut: true }, mesh, face: -1 };
    }

    let geom: FaceGeom | null = null;
    if (isMesh(scene.model.header.format)) {
      // No faces in a mesh: use the flat triangle itself.
      if (hit.face) {
        geom = placeGeom({ kind: "plane", point: new THREE.Vector3(), normal: hit.face.normal }, mesh.matrixWorld);
      }
    } else if (face >= 0) {
      const local = unpackGeom(shell.faceGeoms, face);
      geom = local && placeGeom(local, mesh.matrixWorld);
    }
    return { pick: { on: "face", point: hit.point.clone(), geom }, mesh, face };
  }

  /** The nearest visible corner of the body under the pointer, or else its nearest edge. */
  private snap(x: number, y: number, mesh: THREE.Mesh, scene: ModelScene): Pick | null {
    const lines = mesh.getObjectByName("edges") as THREE.LineSegments | undefined;
    if (!lines) return null;
    let index = this.edges.get(lines.geometry);
    if (!index) {
      index = new EdgeIndex(lines.geometry.getAttribute("position").array as Float32Array);
      this.edges.set(lines.geometry, index);
    }
    const { renderer, camera } = this.viewer;
    const rect = renderer.domElement.getBoundingClientRect();
    const px = x - rect.left;
    const py = y - rect.top;
    const m = new THREE.Matrix4()
      .multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
      .multiply(mesh.matrixWorld).elements;
    const { seg, count } = index;
    // Screen x, y and clip w of the two ends of a segment, without allocating.
    const s = [0, 0, 0, 0, 0, 0];
    const project = (i: number, o: number) => {
      const X = seg[i], Y = seg[i + 1], Z = seg[i + 2];
      const w = m[3] * X + m[7] * Y + m[11] * Z + m[15];
      s[o] = (((m[0] * X + m[4] * Y + m[8] * Z + m[12]) / w + 1) / 2) * rect.width;
      s[o + 1] = ((1 - (m[1] * X + m[5] * Y + m[9] * Z + m[13]) / w) / 2) * rect.height;
      s[o + 2] = w;
    };
    const corners: { d: number; e: number }[] = [];
    const near: { d: number; seg: number; t: number }[] = [];
    for (let i = 0; i < count; i++) {
      project(i * 6, 0);
      project(i * 6 + 3, 3);
      if (!(s[2] > 0 && s[5] > 0)) continue;
      const dx = s[3] - s[0];
      const dy = s[4] - s[1];
      const l2 = dx * dx + dy * dy;
      const t = l2 > 0 ? Math.min(1, Math.max(0, ((px - s[0]) * dx + (py - s[1]) * dy) / l2)) : 0;
      const d = Math.hypot(s[0] + dx * t - px, s[1] + dy * t - py);
      if (d > VERTEX_SNAP) continue;
      // `t` is along the screen; undo the perspective to get it along the edge.
      if (d <= EDGE_SNAP) near.push({ d, seg: i, t: (t * s[2]) / (t * s[2] + (1 - t) * s[5]) });
      for (const end of [0, 1]) {
        const c = Math.hypot(s[end * 3] - px, s[end * 3 + 1] - py);
        if (c <= VERTEX_SNAP && index.isCorner(i * 2 + end)) corners.push({ d: c, e: i * 2 + end });
      }
    }
    const tol = scene.box.getSize(new THREE.Vector3()).length() * 1e-3;
    const visible = (p: THREE.Vector3) => !this.viewer.isCut(p) && !this.viewer.isHidden(p, mesh, tol);
    const tried = new Set<string>();
    for (const c of corners.sort((a, b) => a.d - b.d)) {
      const point = index.end(c.e).applyMatrix4(mesh.matrixWorld);
      const key = point.toArray().map((v) => v.toPrecision(6)).join();
      if (tried.has(key)) continue; // several edges meet at a corner
      if (tried.size >= MAX_TESTS) break;
      tried.add(key);
      if (visible(point)) return { on: "vertex", point };
    }
    for (const n of near.sort((a, b) => a.d - b.d).slice(0, MAX_TESTS)) {
      const point = index.end(n.seg * 2).lerp(index.end(n.seg * 2 + 1), n.t).applyMatrix4(mesh.matrixWorld);
      if (visible(point)) return { on: "edge", point, edge: placeEdge(index.shape(n.seg), mesh.matrixWorld) };
    }
    return null;
  }

  // -------------------------------------------------------------- hovering

  /** Looks under the pointer at most once per frame. */
  private queueHover() {
    if (!this.enabled || this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      this.setHover(this.enabled && this.pointer ? this.find(this.pointer.x, this.pointer.y) : null);
    });
  }

  private setHover(target: Target | null) {
    if (!target && !this.hover) return;
    this.hover = target;
    const range = target && target.pick.on === "face" && target.face >= 0 ? this.faceRange(target) : null;
    this.highlight.visible = !!range;
    if (target && range) {
      const base = target.mesh.geometry;
      let g = this.highlights.get(base);
      if (!g) {
        // Shares the body's buffers and draws one face's part of them.
        g = new THREE.BufferGeometry();
        g.setAttribute("position", base.getAttribute("position"));
        g.setIndex(base.getIndex());
        g.boundingSphere = base.boundingSphere;
        this.highlights.set(base, g);
        this.viewer.current?.geometries.push(g);
      }
      g.setDrawRange(range[0] * 3, range[1] * 3);
      this.highlight.geometry = g;
      this.highlight.matrix.copy(target.mesh.matrixWorld);
      this.highlight.matrixWorldNeedsUpdate = true;
    }
    this.viewer.requestRender();
  }

  private faceRange({ mesh, face }: Target): [number, number] | null {
    const r = this.viewer.current?.model?.shells[(mesh.userData as MeshInfo).shell].faceRanges;
    return r ? [r[face * 2], r[face * 2 + 1]] : null;
  }

  // --------------------------------------------------------------- showing

  private format() {
    const scene = this.viewer.current;
    const { min, max } = scene?.box ?? new THREE.Box3();
    const size = Math.max(...[...min.toArray(), ...max.toArray()].map(Math.abs));
    return lengthFormat(Number.isFinite(size) ? size : 1, scene?.model?.header.units ?? null);
  }

  /** Shows the measurement again, as when the units are others or the parts have moved. */
  refresh() {
    this.changed();
  }

  private changed() {
    this.viewer.requestRender();
    const len = this.format();
    const mesh = isMesh(this.viewer.current?.model?.header.format);
    const picks = this.current().map((k) => k.pick);
    const sections: Section[] = picks.map((k, i) => {
      const d = describe(k, len);
      const title = k.on !== "face" ? d.title : k.cut ? "Cut surface" : mesh ? "Triangle" : d.title;
      return { title: picks.length > 1 ? `${i + 1}. ${title}` : title, rows: d.rows };
    });
    if (picks.length === 2) {
      const m = measure(picks[0], picks[1]);
      const rows: Row[] = [[m.label, len(m.distance)]];
      if (m.angle !== null) {
        rows.push(["Angle", m.angle > 0 && m.angle < 90 ? `${formatAngle(m.angle)} / ${formatAngle(180 - m.angle)}` : formatAngle(m.angle)]);
      }
      if (m.label !== "Point to point") rows.push(["Between clicks", len(m.points)]);
      rows.push(["ΔX", len(m.delta.x)], ["ΔY", len(m.delta.y)], ["ΔZ", len(m.delta.z)]);
      const [a, b] = this.current().map((k) => this.viewer.moved(k.mesh));
      sections.unshift({ title: a.distanceTo(b) > 1e-9 ? "Measurement (assembled)" : "Measurement", rows, distance: true });
    }
    this.onChange(sections);
  }

  /** Redraws the markers, line and label over the current view. */
  private draw() {
    this.svg.replaceChildren();
    if (!this.enabled) return;
    const add = (name: string, attrs: Record<string, string | number>, text?: string) => {
      const el = document.createElementNS(SVG, name);
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
      if (text !== undefined) el.textContent = text;
      this.svg.append(el);
      return el;
    };
    const dot = (p: THREE.Vector3, cls: string) => {
      const s = this.viewer.toScreen(p);
      if (s) add("circle", { cx: s.x, cy: s.y, r: 5, class: cls });
    };
    const label = (at: THREE.Vector2, text: string) => {
      const t = add("text", { x: at.x, y: at.y - 14, class: "measure-label" }, text) as SVGTextElement;
      const b = t.getBBox();
      const r = add("rect", { x: b.x - 7, y: b.y - 4, width: b.width + 14, height: b.height + 8, rx: 5, class: "measure-tag" });
      this.svg.insertBefore(r, t);
    };

    const picks = this.current().map((k) => k.pick);
    const moved = this.current().map((k) => this.viewer.moved(k.mesh));
    const screen = (p: THREE.Vector3, i: number) => this.viewer.toScreen(p.clone().add(moved[i]));
    const len = this.format();
    if (picks.length === 2) {
      const m = measure(picks[0], picks[1]);
      const from = screen(m.from, 0);
      const to = screen(m.to, 1);
      // Dashed leaders from the clicks to where the distance is measured.
      for (const [i, end] of [from, to].entries()) {
        const s = screen(picks[i].point, i);
        if (s && end) add("line", { x1: s.x, y1: s.y, x2: end.x, y2: end.y, class: "measure-leader" });
      }
      if (from && to) {
        const line = { x1: from.x, y1: from.y, x2: to.x, y2: to.y };
        add("line", { ...line, class: "measure-line under" });
        add("line", { ...line, class: "measure-line" });
        const angle = m.angle ? ` · ${formatAngle(m.angle)}` : "";
        label(from.clone().add(to).divideScalar(2), len(m.distance) + angle);
      }
    } else if (picks.length === 1) {
      const k = picks[0];
      const radius =
        k.on === "edge" && k.edge.kind === "circle"
          ? k.edge.radius
          : k.on === "face" && (k.geom?.kind === "cylinder" || k.geom?.kind === "sphere")
            ? k.geom.radius
            : null;
      const s = screen(k.point, 0);
      if (s && radius !== null) label(s, `Ø ${len(2 * radius)}`);
    }
    picks.forEach((k, i) => dot(k.point.clone().add(moved[i]), "measure-dot"));
    if (this.hover) dot(this.hover.pick.point, `measure-hover ${this.hover.pick.on}`);
  }
}
