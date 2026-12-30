import * as THREE from 'three';

import type { Assembler } from './builder.ts';
import { PLACEMENT_ROWS } from './level/placements/index.ts';

type Vec3 = [number, number, number];
interface Placement {
  prototype: string;
  position: Vec3;
  rotationDeg: Vec3;
  scale: Vec3;
}

/** Authored row: [prototype, position, rotationDeg, scale]; a scalar scale is uniform. */
export type PlacementRow = [string, Vec3, Vec3, number | Vec3];

const PLACEMENTS = PLACEMENT_ROWS.map(([prototype, position, rotationDeg, scale]): Placement => ({
  prototype,
  position,
  rotationDeg,
  scale: typeof scale === 'number' ? [scale, scale, scale] : scale,
}));

const position = new THREE.Vector3();
const rotation = new THREE.Euler();
const quaternion = new THREE.Quaternion();
const scale = new THREE.Vector3();

function transform(placement: Placement): THREE.Matrix4 {
  const [x, y, z] = placement.rotationDeg.map(THREE.MathUtils.degToRad);
  return new THREE.Matrix4().compose(
    position.fromArray(placement.position),
    quaternion.setFromEuler(rotation.set(x, y, z)),
    scale.fromArray(placement.scale)
  );
}

/** Level-space transforms of a prop, for geometry that hangs off it. */
export function placed(prototype: string): THREE.Matrix4[] {
  return PLACEMENTS.filter((placement): boolean => placement.prototype === prototype).map(
    transform
  );
}

export function placeBaked(A: Assembler): void {
  for (const placement of PLACEMENTS) A.place(placement.prototype, transform(placement));
  A.dust();
}
