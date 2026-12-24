// The exploded view: moving the bodies of a scene.

import * as THREE from "three";
import { directions, type Explosion, groupUnits, levelChoices } from "../explode";
import { total } from "../mass";
import { boxOf, type MeshInfo, type ModelScene, nodeOf } from "./scene";

/** Whether there is anything to take apart, and the tree levels to do it at. */
export function explodeChoices({ units }: ModelScene) {
  return { parts: units.length, levels: levelChoices(units, nodeOf) };
}

/** Moves the parts of a scene away from its centre. */
export function explode(scene: ModelScene, explosion: Explosion) {
  const { level, amount } = explosion;
  scene.explosion = explosion;
  if (scene.moves?.level !== level) {
    const middle = (meshes: THREE.Mesh[]) => middleOf(meshes, scene);
    const groups = groupUnits(scene.units, nodeOf, level);
    scene.moves = { level, by: directions(groups, middle, middle(scene.meshes) ?? new THREE.Vector3()) };
  }
  const shift = new THREE.Matrix4();
  for (const [mesh, home] of scene.homes) {
    shift.makeTranslation(scene.moves.by.get(mesh)!.clone().multiplyScalar(amount));
    mesh.matrix.multiplyMatrices(shift, home);
    mesh.updateMatrixWorld(true);
  }
  boxOf(scene.meshes, (m) => m.matrixWorld, scene.shownBox);
}

/** The centroid of bodies in the assembled model, or the middle of their box if they have none. */
function middleOf(meshes: THREE.Mesh[], scene: ModelScene): THREE.Vector3 | null {
  const shells = scene.model!.header.shells;
  const bodies = meshes.flatMap((m) => {
    const { mass } = shells[(m.userData as MeshInfo).shell];
    return mass ? [{ mass, matrix: scene.homeOf(m) }] : [];
  });
  const centroid = bodies.length === meshes.length ? total(bodies).centroid : null;
  if (centroid?.toArray().every(Number.isFinite)) return centroid;
  const box = boxOf(meshes, (m) => scene.homeOf(m));
  return box.isEmpty() ? null : box.getCenter(new THREE.Vector3());
}
