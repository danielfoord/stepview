// Making the scene of a model: its geometry on the GPU, and the tree of its parts.

import * as THREE from "three";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { type Check, EDGE_KINDS, lineRanges } from "../mesh-check";
import type { DecodedModel, TreeData } from "../model";
import { bodyUnits, type ClosedBody, solids, winding } from "../section";
import { type Looks, PROBLEMS } from "./looks";
import { boxOf, type MeshInfo, ModelScene, type SceneNode } from "./scene";

export function buildScene(model: DecodedModel, looks: Looks): ModelScene {
  const scene = new ModelScene();
  scene.model = model;
  const shellGeo = model.shells.map((s) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(s.positions, 3));
    g.setAttribute("normal", new THREE.BufferAttribute(s.normals, 3));
    const colors = s.colors && linearColors(s.colors);
    if (colors) g.setAttribute("color", new THREE.BufferAttribute(colors, 3, true));
    g.setIndex(new THREE.BufferAttribute(s.indices, 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    scene.geometries.push(g);
    let edges: THREE.BufferGeometry | null = null;
    if (s.edges.length) {
      edges = new THREE.BufferGeometry();
      edges.setAttribute("position", new THREE.BufferAttribute(s.edges, 3));
      scene.geometries.push(edges);
    }
    // Open meshes have no inside to fill.
    const problems = s.header.check ? problemGeometries(s.header.check, s.problems) : [];
    scene.geometries.push(...problems.map((p) => p.geometry));
    const facing = winding(s.positions, s.indices);
    const closed = facing && { winding: facing, void: !!s.header.mass?.void };
    return { g, edges, problems, closed, capColor: colors && averageColor(colors), header: s.header, triangles: s.indices.length / 3 };
  });

  const closed: ClosedBody[] = [];
  let nextId = 0;
  const build = (t: TreeData, parent: SceneNode | null): SceneNode => {
    const node: SceneNode = { id: nextId++, name: t.name, parent, children: [], meshes: [], visible: true, product: t.product, occurrence: t.occurrence };
    const makeMesh = (inst: TreeData["instances"][number], owner: SceneNode) => {
      const sg = shellGeo[inst.shell];
      if (!sg) return;
      const rgb = sg.header.color;
      const color = rgb && new THREE.Color().setRGB(...rgb, THREE.SRGBColorSpace);
      const mat = looks.material(scene, color, !!model.shells[inst.shell].colors);
      const mesh = new THREE.Mesh(sg.g, mat);
      scene.original.set(mesh, mat);
      scene.base.set(mesh, mat);
      mesh.matrixAutoUpdate = false;
      mesh.matrix.fromArray(inst.matrix);
      scene.homes.set(mesh, mesh.matrix.clone());
      if (sg.edges) {
        const lines = new THREE.LineSegments(sg.edges, looks.edges);
        lines.raycast = () => {};
        lines.name = "edges";
        mesh.add(lines);
      }
      if (sg.problems.length) {
        const group = new THREE.Group();
        group.name = PROBLEMS;
        for (const { kind, geometry } of sg.problems) {
          const lines = new LineSegments2(geometry, looks.problems[kind]);
          lines.raycast = () => {};
          lines.renderOrder = 10;
          group.add(lines);
        }
        mesh.add(group);
      }
      const info: MeshInfo = {
        node: owner,
        body: inst.body,
        shell: inst.shell,
        triangles: sg.triangles,
        faces: sg.header.faces,
        failedFaces: sg.header.failedFaces,
        info: inst.info,
      };
      mesh.userData = info;
      if (sg.closed) closed.push({ mesh, ...sg.closed });
      if (sg.capColor) scene.capColors.set(mesh, sg.capColor);
      scene.group.add(mesh);
      scene.meshes.push(mesh);
      owner.meshes.push(mesh);
    };

    const collapse = t.children.length === 0 && t.instances.length === 1;
    if (collapse) {
      makeMesh(t.instances[0], node);
    } else {
      for (const inst of t.instances) {
        const leaf: SceneNode = { id: nextId++, name: inst.name, parent: node, children: [], meshes: [], visible: true };
        node.children.push(leaf);
        makeMesh(inst, leaf);
      }
    }
    for (const c of t.children) node.children.push(build(c, node));
    return node;
  };
  scene.root = build(model.header.tree, null);
  scene.solids = solids(closed);

  scene.group.updateMatrixWorld(true);
  boxOf(scene.meshes, (m) => m.matrixWorld, scene.box);
  scene.shownBox.copy(scene.box);
  scene.units = bodyUnits(scene.meshes.map((mesh) => ({ mesh, void: !!model.shells[(mesh.userData as MeshInfo).shell].header.mass?.void })));
  return scene;
}

function problemGeometries(check: Check, lines: Float32Array) {
  const ranges = lineRanges(check);
  return EDGE_KINDS.filter((kind) => check[kind]).map((kind) => {
    const [first, count] = ranges[kind];
    return { kind, geometry: new LineSegmentsGeometry().setPositions(lines.slice(first, first + count)) };
  });
}

/** Vertex colours are used as they are, so they have to be linear: three.js converts only materials. */
function linearColors(srgb: Uint8Array): Uint16Array {
  const linear = Uint16Array.from({ length: 256 }, (_, v) => Math.round(new THREE.Color().setRGB(v / 255, 0, 0, THREE.SRGBColorSpace).r * 65535));
  return Uint16Array.from(srgb, (v) => linear[v]);
}

/** The average of a body's vertex colours. */
function averageColor(rgb: Uint16Array) {
  const sum = [0, 0, 0];
  for (let i = 0; i < rgb.length; i++) sum[i % 3] += rgb[i];
  const [r, g, b] = sum.map((s) => s / (rgb.length / 3) / 65535);
  return new THREE.Color(r, g, b);
}
