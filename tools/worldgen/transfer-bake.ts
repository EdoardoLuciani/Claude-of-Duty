import { createHash } from 'node:crypto';

import type { StaticWorld } from '../../src/physics/bvh.ts';
import { Celestial } from '../../src/sky/celestial.ts';
import { TRANSFER_VERSION, writeTransfer } from '../lib/transfer-format.ts';
import { makeAtlas, HOURS, sunClock } from './transfer-atlas.ts';
import { chartNodes, type Region } from './transfer-charts.ts';
import { runJobs, shareGeometry } from './transfer-jobs.ts';
import { fitClock } from './transfer-pca.ts';
import { LOBES } from './transfer-trace.ts';

export function transferIdentity(
  sourceHash: string,
  collision: string,
  transform: readonly number[]
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([TRANSFER_VERSION, sourceHash, collision, transform, new Celestial().site])
    )
    .digest('hex');
}
export async function bakeTransfer(
  w: StaticWorld,
  transform: readonly number[],
  bounds: Region,
  regions: Region[],
  rank: number,
  inputHash: string
): Promise<Buffer> {
  let started = performance.now();
  const log = (stage: string): void => {
    console.log(`[transfer] ${stage}: ${((performance.now() - started) / 1000).toFixed(2)}s`);
    started = performance.now();
  };
  const nodes = chartNodes(w, transform, bounds, regions),
    n = nodes.length,
    atlas = makeAtlas(w),
    geometry = shareGeometry(w);
  log(`${n} sided receivers, ${atlas.radiance.length / HOURS / 2} emitter footprints`);
  await runJobs({ geometry, atlas });
  log('sun visibility');
  const frames = new Float32Array(new SharedArrayBuffer(n * 24)),
    curves = new Float32Array(new SharedArrayBuffer(n * HOURS * 4)),
    sky = new Uint8Array(new SharedArrayBuffer(n * LOBES * 6));
  const keys = new Uint32Array(n),
    depth = new Int16Array(n),
    normals = new Uint8Array(2 * n),
    surface = new Uint8Array(n);
  for (const [i, p] of nodes.entries()) {
    frames.set([p.x, p.y, p.z, p.nx, p.ny, p.nz], 6 * i);
    keys[i] = p.key;
    depth[i] = Math.round(32767 * p.depth);
    surface[i] = p.surface;
    const l1 = Math.abs(p.nx) + Math.abs(p.ny) + Math.abs(p.nz),
      x = p.nx / l1,
      z = p.nz / l1;
    normals[i] = Math.round(127.5 * (1 + (p.ny < 0 ? (1 - Math.abs(z)) * (x < 0 ? -1 : 1) : x)));
    normals[n + i] = Math.round(
      127.5 * (1 + (p.ny < 0 ? (1 - Math.abs(x)) * (z < 0 ? -1 : 1) : z))
    );
  }
  await runJobs({ geometry, atlas, receivers: { frames, curves, sky } });
  log('first-hit gather and sky cones');
  const packed = new Uint8Array(sky.length);
  for (let j = 0; j < 6 * LOBES; j++)
    for (let i = 0; i < n; i++) packed[j * n + i] = sky[i * 6 * LOBES + j];
  const result = writeTransfer({
    inputHash,
    keys,
    depth,
    normals,
    surface,
    sky: packed,
    rank,
    lobes: LOBES,
    hours: sunClock().hours,
    ...fitClock(curves, rank),
  });
  log('clock SVD and packing');
  return result;
}
