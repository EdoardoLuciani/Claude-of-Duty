import type { StaticWorld } from '../physics/bvh.ts';
import { REFLECTANCE } from '../physics/diffuse-reflectance.ts';
import { makeHitRecord } from '../physics/math.ts';
import { restoreSnapshot } from '../physics/query-snapshot.ts';
import { MASK } from '../physics/surfaces.ts';
import { RAYS, ROW, directions, type TraceMessage } from './local-sky-rays.ts';

const dirs = directions(),
  hit = makeHitRecord();
let world: StaticWorld | undefined;

self.onmessage = ({ data }: MessageEvent<TraceMessage>): void => {
  if (!('sites' in data)) {
    world = restoreSnapshot(data);
    return;
  }
  if (!world) throw Error('[local sky] trace before collision snapshot');
  const [sx, sy, sz] = data.sun,
    rows = new Float32Array(2 * ROW * data.sites.length);
  for (const [k, { x, y, z }] of data.sites.entries()) {
    const base = 2 * ROW * k;
    for (let i = 0; i < RAYS; i++) {
      const d = 4 * i,
        o = base + d,
        q = o + ROW;
      if (!world.raycast(x, y, z, dirs[d], dirs[d + 1], dirs[d + 2], 1000, MASK.SIGHT, hit)) {
        rows[o + 3] = -1;
        continue;
      }
      rows[o] = hit.px;
      rows[o + 1] = hit.py;
      rows[o + 2] = hit.pz;
      rows[o + 3] = REFLECTANCE[hit.surface];
      const { nx, ny, nz } = hit,
        cos = sx * nx + sy * ny + sz * nz;
      rows[q] = nx;
      rows[q + 1] = ny;
      rows[q + 2] = nz;
      if (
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
      )
        rows[q + 3] = cos;
    }
  }
  self.postMessage(rows, { transfer: [rows.buffer] });
};
