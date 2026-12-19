import type { StaticWorld } from '../../src/physics/bvh.ts';
import { firstHit, makeRayTree, type RayTree } from './transfer-ray-tree.ts';

/** Support of this sample in its tangent plane. Four short rays stop a lookup
 * from crossing a perpendicular wall, including the BACK of a thin panel.
 * This clips interpolation weights; it is not multiplied into irradiance. */
export function supportTracer(
  w: StaticWorld,
  m: readonly number[],
  tree: RayTree = makeRayTree(w)
): (face: number, x: number, y: number, z: number, nx: number, ny: number, nz: number) => number {
  const intersect = firstHit(tree, 2),
    hit = { triangle: 0, distance: 0, back: false };
  return (face, x, y, z, nx, ny, nz): number => {
    let mask = 0;
    const axis = face >> 1;
    for (let k = 0; k < 4; k++) {
      const a = k < 2 ? (axis === 0 ? 2 : 0) : axis === 1 ? 2 : 1,
        sg = k & 1 ? 1 : -1;
      // Lift the 2-D chart direction onto this receiver's actual tangent plane.
      const g =
        -(m[4 * a] * nx + m[4 * a + 1] * ny + m[4 * a + 2] * nz) /
        (m[4 * axis] * nx + m[4 * axis + 1] * ny + m[4 * axis + 2] * nz);
      const dx = sg * (m[4 * a] + g * m[4 * axis]),
        dy = sg * (m[4 * a + 1] + g * m[4 * axis + 1]),
        dz = sg * (m[4 * a + 2] + g * m[4 * axis + 2]);
      const len = Math.hypot(dx, dy, dz),
        bias = 0.008;
      const blocked =
        intersect(x + bias * nx, y + bias * ny, z + bias * nz, dx / len, dy / len, dz / len, hit) &&
        hit.distance <= 1.05 * len;
      const tr = hit.triangle,
        sign = hit.back ? -1 : 1;
      // Ignore grazing self-intersection on rough render/plaster collision.
      const edge =
        blocked &&
        Math.abs(sign * (w.nrm[3 * tr] * nx + w.nrm[3 * tr + 1] * ny + w.nrm[3 * tr + 2] * nz)) <
          0.85;
      mask |=
        (edge
          ? Math.min(
              14,
              Math.max(
                0,
                !hit.back
                  ? Math.ceil((hit.distance / len) * 14)
                  : Math.floor((hit.distance / len) * 14)
              )
            )
          : 15) <<
        (4 * k);
    }
    return mask;
  };
}
