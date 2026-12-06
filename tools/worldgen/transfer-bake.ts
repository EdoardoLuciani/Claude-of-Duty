import type { StaticWorld } from '../../src/physics/bvh.ts';
import {
  HOURS,
  LOBES,
  type SkyConfig,
  type TransferInputs,
  writeTransfer,
} from '../lib/transfer-format.ts';
import { emitterFootprints, makeAtlas, sunClock } from './transfer-atlas.ts';
import { chartNodes } from './transfer-charts.ts';
import { emitterCurves } from './transfer-curves.ts';
import { runJobs, shareGeometry } from './transfer-jobs.ts';
import { fitClock } from './transfer-pca.ts';
import { makeRayTree } from './transfer-ray-tree.ts';

export async function bakeTransfer(
  w: StaticWorld,
  config: SkyConfig,
  inputs: TransferInputs
): Promise<Buffer> {
  let started = performance.now();
  const log = (stage: string): void => {
    console.log(`[transfer] ${stage}: ${((performance.now() - started) / 1000).toFixed(2)}s`);
    started = performance.now();
  };
  const { rank, bounds, regions } = config;
  const { hours, directions } = sunClock();
  const atlas = makeAtlas(w),
    geometry = await shareGeometry(w);
  const visibility = async (): Promise<void> => {
    const samples = emitterFootprints(atlas);
    await runJobs({ kind: 'footprints', geometry, atlas, samples });
    await runJobs({ kind: 'sun', geometry, atlas, samples, directions });
  };
  const sun = visibility();
  const nodes = chartNodes(w, inputs.transform, bounds, regions),
    n = nodes.length;
  log(`${n} sided receivers, ${atlas.radiance.length / HOURS / 2} emitter footprints`);
  await sun;
  log('sun visibility raster');
  const tree = makeRayTree(w),
    palette = emitterCurves(atlas.radiance);
  log(`ray tree and ${palette.values.length / HOURS} distinct emitter curves`);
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
  await runJobs({
    kind: 'gather',
    tree,
    atlas: { layouts: atlas.layouts, address: atlas.address },
    palette,
    receivers: { frames, curves, sky },
  });
  log('first-hit gather and sky cones');
  const result = writeTransfer({
    inputs,
    keys,
    depth,
    normals,
    surface,
    sky,
    rank,
    hours,
    ...fitClock(curves, rank),
  });
  log('clock SVD and packing');
  return result;
}
