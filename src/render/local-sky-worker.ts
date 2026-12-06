import type { StaticWorld } from '../physics/bvh.ts';
import { REFLECTANCE } from '../physics/diffuse-reflectance.ts';
import { makeHitRecord } from '../physics/math.ts';
import { restoreSnapshot } from '../physics/query-snapshot.ts';
import { MASK } from '../physics/surfaces.ts';
import {
  COARSE_RAYS,
  RAYS,
  ROW,
  directions,
  type TraceBatch,
  type TraceMessage,
  type TraceSite,
} from './local-sky-rays.ts';

const dirs = directions(),
  hit = makeHitRecord();
const cache = new Map<number, Float32Array<ArrayBuffer>>();
let world: StaticWorld | undefined;

function trace(
  w: StaticWorld,
  { x, y, z, moved }: TraceSite,
  batch: TraceBatch,
  data: Float32Array
): void {
  const [sx, sy, sz] = batch.sun,
    end = 4 * RAYS;
  let open = 0,
    samples = moved ? COARSE_RAYS : data[end];
  for (let i = 0; i < samples; i++) {
    const o = 4 * i,
      q = o + ROW;
    if (moved) {
      if (w.raycast(x, y, z, dirs[o], dirs[o + 1], dirs[o + 2], 1000, MASK.SIGHT, hit)) {
        data[o] = hit.px;
        data[o + 1] = hit.py;
        data[o + 2] = hit.pz;
        data[o + 3] = REFLECTANCE[hit.surface];
        data[q] = hit.nx;
        data[q + 1] = hit.ny;
        data[q + 2] = hit.nz;
      } else {
        data[o + 3] = -1;
        if (dirs[o + 1] > 0) open++;
      }
      // Interleave extra directions where a few bright rays would otherwise
      // dominate a sheltered probe.
      if (i === COARSE_RAYS - 1 && open < COARSE_RAYS * 0.08) samples = RAYS;
    }
    if (data[o + 3] < 0) continue;
    const nx = data[q],
      ny = data[q + 1],
      nz = data[q + 2],
      cos = sx * nx + sy * ny + sz * nz;
    data[q + 3] =
      batch.beam &&
      cos > 0 &&
      !w.raycastAny(
        data[o] + 0.003 * nx,
        data[o + 1] + 0.003 * ny,
        data[o + 2] + 0.003 * nz,
        sx,
        sy,
        sz,
        1000,
        MASK.SIGHT
      )
        ? cos
        : 0;
  }
  data[end] = samples;
}

self.onmessage = ({ data }: MessageEvent<TraceMessage>): void => {
  if (data.type === 'world') {
    cache.clear();
    world = restoreSnapshot(data.snapshot);
    return;
  }
  if (!world || world.version !== data.version)
    throw Error('[local sky] trace without current collision');
  const rows = new Float32Array(2 * ROW * data.sites.length);
  for (const [i, request] of data.sites.entries()) {
    const sample = cache.getOrInsertComputed(
      request.site,
      (): Float32Array<ArrayBuffer> => new Float32Array(2 * ROW)
    );
    trace(world, request, data, sample);
    rows.set(sample, 2 * ROW * i);
  }
  self.postMessage(rows, { transfer: [rows.buffer] });
};
