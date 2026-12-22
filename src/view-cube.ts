import * as THREE from "three";
import type { ViewColors } from "./theme";

/** Size of the square the cube is drawn in, and its gap to the edges, in CSS pixels. */
const SIZE = 150;
const MARGIN = 6;
/** Half the height the cube's camera sees; the cube itself spans -1 to 1. */
const EXTENT = 2.35;
/** Beyond this, a spot on a face belongs to the edge or corner next to it. */
const INNER = 0.62;

const FACES: { label: string; normal: [number, number, number]; up: [number, number, number] }[] = [
  // `up` is what is up on screen in that view (see `Viewer.lookFrom`).
  { label: "FRONT", normal: [0, -1, 0], up: [0, 0, 1] },
  { label: "BACK", normal: [0, 1, 0], up: [0, 0, 1] },
  { label: "RIGHT", normal: [1, 0, 0], up: [0, 0, 1] },
  { label: "LEFT", normal: [-1, 0, 0], up: [0, 0, 1] },
  { label: "TOP", normal: [0, 0, 1], up: [0, 1, 0] },
  { label: "BOTTOM", normal: [0, 0, -1], up: [0, -1, 0] },
];

/**
 * Which of the cube's 26 regions is at a position, as the direction to look
 * from: one non-zero component for a face, two for an edge, three for a corner.
 * `x` and `y` run from -1 to 1 over the cube's square, y up.
 */
export function cubeRegion(x: number, y: number, camera: THREE.Quaternion): THREE.Vector3 | null {
  const ray = new THREE.Ray(
    new THREE.Vector3(x * EXTENT, y * EXTENT, 5).applyQuaternion(camera),
    new THREE.Vector3(0, 0, -1).applyQuaternion(camera),
  );
  const box = new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1));
  const p = ray.intersectBox(box, new THREE.Vector3());
  if (!p) return null;
  const side = (c: number) => (Math.abs(c) > INNER ? Math.sign(c) : 0);
  return new THREE.Vector3(side(p.x), side(p.y), side(p.z));
}

/** The orientation cube in the viewport's top right corner. */
export class ViewCube {
  private scene = new THREE.Scene();
  private camera = new THREE.OrthographicCamera(-EXTENT, EXTENT, EXTENT, -EXTENT, 0.1, 10);
  private cube = new THREE.Group();
  private highlight: THREE.Mesh;
  private hovered: THREE.Vector3 | null = null;

  constructor(colors: ViewColors) {
    this.camera.position.set(0, 0, 5);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(0, 0, 0);
    this.scene.add(this.cube);

    for (const f of FACES) {
      const face = new THREE.Mesh(
        new THREE.PlaneGeometry(2, 2),
        new THREE.MeshBasicMaterial({ map: textTexture(256, 256, 54, f.label, colors.cubeText, colors.cubeFace), toneMapped: false }),
      );
      const z = new THREE.Vector3(...f.normal);
      const y = new THREE.Vector3(...f.up);
      face.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(y.clone().cross(z), y, z));
      face.position.copy(z);
      this.cube.add(face);
    }
    this.cube.add(
      new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(2, 2, 2)),
        new THREE.LineBasicMaterial({ color: colors.cubeLine, toneMapped: false }),
      ),
    );

    this.highlight = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial({ color: colors.accent, transparent: true, opacity: 0.6, toneMapped: false }),
    );
    this.highlight.visible = false;
    this.cube.add(this.highlight);
    this.addAxes(colors);
  }

  /** X, Y and Z along the cube's edges, from its lower front left corner. */
  private addAxes(colors: ViewColors) {
    const origin = new THREE.Vector3(-1.08, -1.08, -1.08);
    for (const [label, color, dir] of [
      ["X", colors.x, new THREE.Vector3(1, 0, 0)],
      ["Y", colors.y, new THREE.Vector3(0, 1, 0)],
      ["Z", colors.z, new THREE.Vector3(0, 0, 1)],
    ] as const) {
      const length = 2.45;
      const shaft = new THREE.Mesh(
        new THREE.CylinderGeometry(0.04, 0.04, length, 10),
        new THREE.MeshBasicMaterial({ color, toneMapped: false }),
      );
      shaft.position.copy(origin).addScaledVector(dir, length / 2);
      shaft.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
      const letter = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: textTexture(64, 64, 46, label, color), toneMapped: false }),
      );
      letter.position.copy(origin).addScaledVector(dir, length + 0.25);
      letter.scale.setScalar(0.5);
      this.cube.add(shaft, letter);
    }
  }

  /** Frees its GPU resources. */
  dispose() {
    this.cube.traverse((o) => {
      if (!(o instanceof THREE.Mesh || o instanceof THREE.LineSegments || o instanceof THREE.Sprite)) return;
      // Sprites share one geometry, which belongs to three.js.
      if (!(o instanceof THREE.Sprite)) o.geometry.dispose();
      const m = o.material as THREE.MeshBasicMaterial;
      m.map?.dispose();
      m.dispose();
    });
  }

  /** The region under a position in the viewport (CSS pixels, y down), if any. */
  regionAt(x: number, y: number, width: number, camera: THREE.Quaternion): THREE.Vector3 | null {
    const nx = ((x - (width - SIZE - MARGIN)) / SIZE) * 2 - 1;
    const ny = 1 - ((y - MARGIN) / SIZE) * 2;
    if (Math.abs(nx) > 1 || Math.abs(ny) > 1) return null;
    return cubeRegion(nx, ny, camera);
  }

  /** Highlights a region (or none); returns whether that changed anything. */
  hover(region: THREE.Vector3 | null): boolean {
    if (region === this.hovered || (region && this.hovered?.equals(region))) return false;
    this.hovered = region;
    this.highlight.visible = !!region;
    if (region) {
      // Slightly larger than the cube, so it covers its faces.
      const outer = 1.02;
      const span = (c: number) => (c ? outer - INNER : 2 * INNER);
      const mid = (c: number) => (c * (outer + INNER)) / 2;
      this.highlight.scale.set(span(region.x), span(region.y), span(region.z));
      this.highlight.position.set(mid(region.x), mid(region.y), mid(region.z));
    }
    return true;
  }

  render(renderer: THREE.WebGLRenderer, width: number, height: number, camera: THREE.Quaternion) {
    this.cube.quaternion.copy(camera).invert();
    const x = width - SIZE - MARGIN;
    const y = height - SIZE - MARGIN;
    renderer.clearDepth();
    renderer.setScissorTest(true);
    renderer.setScissor(x, y, SIZE, SIZE);
    renderer.setViewport(x, y, SIZE, SIZE);
    renderer.render(this.scene, this.camera);
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, width, height);
  }
}

function textTexture(w: number, h: number, size: number, text: string, color: string, background?: string) {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  if (background) {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, w, h);
  }
  ctx.fillStyle = color;
  ctx.font = `bold ${size}px system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, w / 2, h / 2 + size * 0.05);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}
