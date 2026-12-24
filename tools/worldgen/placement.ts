import * as THREE from 'three';

import type { Assembler } from './builder.ts';
import { PLACEMENT_ROWS } from './level/placements/index.ts';

type Vec3 = [number, number, number];
interface Placement {
  id: string;
  prototype: string;
  position: Vec3;
  rotationDeg: Vec3;
  scale: Vec3;
}

/** Authored row: [prototype, id, position, rotationDeg, scale]. An id without
 * a `/` is shorthand for `prototype/id`; a scalar scale is uniform. */
export type PlacementRow = [string, string, Vec3, Vec3, number | Vec3];

export const PLACEMENTS = PLACEMENT_ROWS.map(
  ([prototype, id, position, rotationDeg, scale]): Placement => ({
    id: id.includes('/') ? id : `${prototype}/${id}`,
    prototype,
    position,
    rotationDeg,
    scale: typeof scale === 'number' ? [scale, scale, scale] : scale,
  })
);
// Row shapes are type-checked; identity is the one invariant types cannot express.
const ids = new Set<string>();
for (const { id } of PLACEMENTS) {
  if (ids.has(id)) throw new Error(`[world] duplicate placement id ${id}`);
  ids.add(id);
}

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

/** Whether a prop stands on another one rather than on the ground. */
function stacked({ position: [x, y, z] }: Placement): boolean {
  return PLACEMENTS.some(
    ({ position: [px, py, pz] }): boolean =>
      y - py > 0.1 && y - py < 1.6 && Math.hypot(x - px, z - pz) < 0.3
  );
}

export function placeBaked(A: Assembler): void {
  for (const placement of PLACEMENTS) {
    if (!A.has(placement.prototype)) {
      throw new Error(
        `[world] ${placement.id} references unknown prototype ${placement.prototype}`
      );
    }
    A.place(placement.prototype, transform(placement));
    if (!stacked(placement)) A.dust(placement.prototype, ...placement.position, placement.scale[0]);
  }
}
