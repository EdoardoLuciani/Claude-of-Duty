import type { StaticWorld } from '../physics/bvh.ts';
import { REFLECTANCE } from '../physics/diffuse-reflectance.ts';
import { makeHitRecord } from '../physics/math.ts';
import { restoreSnapshot } from '../physics/query-snapshot.ts';
import { MASK } from '../physics/surfaces.ts';
import { RAYS, ROW, directions, type TraceMessage } from './local-sky-rays.ts';

const dirs = directions(),
  hit = makeHitRecord();
let world: StaticWorld;

self.onmessage = ({ data }: MessageEvent<TraceMessage>): void => {
  if (!('sites' in data)) {
    world = restoreSnapshot(data);
    return;
  }
  const {
    sun: [sx, sy, sz],
    rows,
    count,
    sites,
  } = data;
  for (let k = 0; k < count; k++) {
    const { x, y, z, primary } = sites[k];
    const base = 2 * ROW * k;
    for (let i = 0; i < RAYS; i++) {
      const d = 4 * i,
        o = base + d,
        q = o + ROW;
      if (primary) {
        if (!world.raycast(x, y, z, dirs[d], dirs[d + 1], dirs[d + 2], 1000, MASK.SIGHT, hit)) {
          rows[o + 3] = -1;
          continue;
        }
        rows[o] = hit.px;
        rows[o + 1] = hit.py;
        rows[o + 2] = hit.pz;
        rows[o + 3] = REFLECTANCE[hit.surface];
        rows[q] = hit.nx;
        rows[q + 1] = hit.ny;
        rows[q + 2] = hit.nz;
      }
      if (rows[o + 3] < 0) continue;
      const nx = rows[q],
        ny = rows[q + 1],
        nz = rows[q + 2],
        cos = sx * nx + sy * ny + sz * nz;
      rows[q + 3] =
        cos > 0 &&
        !world.raycastAny(
          rows[o] + 0.003 * nx,
          rows[o + 1] + 0.003 * ny,
          rows[o + 2] + 0.003 * nz,
          sx,
          sy,
          sz,
          1000,
          MASK.SIGHT
        )
          ? cos
          : 0;
    }
  }
  self.postMessage(rows, { transfer: [rows.buffer] });
};
