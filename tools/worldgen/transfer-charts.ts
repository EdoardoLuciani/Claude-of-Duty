import type { StaticWorld } from '../../src/physics/bvh.ts';
import { makeHitRecord } from '../../src/physics/math.ts';
import { MASK } from '../../src/physics/surfaces.ts';
import { chartKey } from '../lib/transfer-format.ts';
import type { BuildingInfo } from './buildings.ts';

export type Region = [number, number, number, number, number, number];
export function openingRegions(buildings: BuildingInfo[]): Region[] {
  const boxes: Region[] = [];
  for (const { spec, facadeOpenings, balconies, awnings } of buildings) {
    if (!spec.enterable) continue;
    for (const o of facadeOpenings) {
      if (o.reserved || o.f >= Math.max(1, spec.interiorFloors ?? 1)) continue;
      const dx = o.side % 2 ? 1.55 : o.w / 2 + 0.7,
        dz = o.side % 2 ? o.w / 2 + 0.7 : 1.55;
      boxes.push([o.x - dx, o.y0 - 1.45, o.z - dz, o.x + dx, o.y1 + 1.25, o.z + dz]);
    }
    for (const q of [...balconies, ...awnings]) {
      const t = q.pm.elements,
        x = t[12] + t[0] * q.x,
        z = t[14] + t[2] * q.x,
        y = t[13] + q.y;
      boxes.push([x - 2, y - 3.5, z - 2, x + 2, y + 0.6, z + 2]);
    }
  }
  return boxes;
}
/** Training is authored directly in world space. Subdivide under its overhead faces. */
export function overheadRegions(w: StaticWorld): Region[] {
  const boxes: Region[] = [];
  for (let tr = 0; tr < w.triCount; tr++) {
    if (w.nrm[3 * tr + 1] >= -0.92) continue;
    const i = 9 * tr,
      p = w.pos;
    const area =
      Math.abs(
        (p[i + 3] - p[i]) * (p[i + 8] - p[i + 2]) - (p[i + 6] - p[i]) * (p[i + 5] - p[i + 2])
      ) /
      (-2 * w.nrm[3 * tr + 1]);
    if (area <= 0.8 || Math.min(p[i + 1], p[i + 4], p[i + 7]) <= 1.5) continue;
    const lo = (a: number): number => Math.min(p[i + a], p[i + 3 + a], p[i + 6 + a]),
      hi = (a: number): number => Math.max(p[i + a], p[i + 3 + a], p[i + 6 + a]);
    boxes.push([lo(0) - 0.55, lo(1) - 3.7, lo(2) - 0.55, hi(0) + 0.55, hi(1) + 0.75, hi(2) + 0.55]);
  }
  return boxes;
}
export interface Chart {
  key: number;
  depth: number;
  surface: number;
  nx: number;
  ny: number;
  nz: number;
  x: number;
  y: number;
  z: number;
}
export function chartNodes(
  w: StaticWorld,
  transform: readonly number[],
  bounds: Region,
  regions: Region[]
): Chart[] {
  const nodes: Chart[] = [],
    hit = makeHitRecord();
  for (let face = 0; face < 6; face++) {
    const axis = face >> 1,
      a = axis === 0 ? 2 : 0,
      b = axis === 1 ? 2 : 1,
      sg = face % 2 ? -1 : 1,
      dx = transform[axis * 4] * sg,
      dy = transform[axis * 4 + 1] * sg,
      dz = transform[axis * 4 + 2] * sg;
    const local = [0, 0, 0];
    function sample(layer: number, u: number, v: number): void {
      local[axis] = layer;
      local[a] = u * 0.5;
      local[b] = v * 0.5;
      const origin = (k: number): number =>
        transform[k + 12] +
        local[0] * transform[k] +
        local[1] * transform[4 + k] +
        local[2] * transform[8 + k];
      if (
        !w.raycast(
          origin(0) + 0.515 * dx,
          origin(1) + 0.515 * dy,
          origin(2) + 0.515 * dz,
          -dx,
          -dy,
          -dz,
          1.03,
          MASK.SIGHT,
          hit
        ) ||
        !hit.frontFace ||
        dx * hit.nx + dy * hit.ny + dz * hit.nz < 0.55
      )
        return;
      nodes.push({
        key: chartKey(face, layer, u, v),
        depth: sg * (0.515 - hit.t),
        surface: hit.surface,
        nx: hit.nx,
        ny: hit.ny,
        nz: hit.nz,
        x: hit.px + 0.12 * hit.nx,
        y: hit.py + 0.12 * hit.ny,
        z: hit.pz + 0.12 * hit.nz,
      });
    }
    for (let j = bounds[axis]; j <= bounds[axis + 3]; j++)
      for (let v = bounds[b]; v <= bounds[b + 3]; v++)
        for (let u = bounds[a]; u <= bounds[a + 3]; u++) sample(j, 2 * u, 2 * v);
    const seen = new Set<number>();
    for (const box of regions) {
      for (
        let j = Math.max(bounds[axis], Math.ceil(box[axis] - 0.515));
        j <= Math.min(bounds[axis + 3], Math.floor(box[axis + 3] + 0.515));
        j++
      )
        for (
          let u = Math.max(2 * bounds[a], Math.floor(2 * box[a]));
          u <= Math.min(2 * bounds[a + 3], Math.ceil(2 * box[a + 3]));
          u++
        )
          for (
            let v = Math.max(2 * bounds[b], Math.floor(2 * box[b]));
            v <= Math.min(2 * bounds[b + 3], Math.ceil(2 * box[b + 3]));
            v++
          ) {
            if (u % 2 === 0 && v % 2 === 0) continue;
            const key = chartKey(face, j, u, v);
            if (!seen.has(key)) {
              seen.add(key);
              sample(j, u, v);
            }
          }
    }
  }
  return nodes.sort((a, b): number => a.key - b.key);
}
