import { gzipSync } from 'node:zlib';

import type { StaticWorld } from '../../src/physics/bvh.ts';
import {
  HOURS,
  LOBES,
  type SkyConfig,
  type TransferInputs,
  writeTransfer,
} from '../lib/transfer-format.ts';
import { type AtlasLayout, emitterFootprints, makeAtlas, sunClock } from './transfer-atlas.ts';
import { chartNodes } from './transfer-charts.ts';
import { type EmitterCurves, emitterCurves } from './transfer-curves.ts';
import { runJobs, shareGeometry } from './transfer-jobs.ts';
import { fitClock } from './transfer-pca.ts';
import { makeRayTree } from './transfer-ray-tree.ts';
import { shared } from './transfer-shared.ts';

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
  let layout: AtlasLayout, palette: EmitterCurves, nodes: ReturnType<typeof chartNodes>;
  {
    const atlas = makeAtlas(w),
      samples = emitterFootprints(atlas),
      geometry = await shareGeometry(w);
    layout = { layouts: atlas.layouts, address: atlas.address };
    const prepared = runJobs({ kind: 'footprints', geometry, atlas: layout, samples });
    nodes = chartNodes(w, inputs.transform, bounds, regions);
    log(`${nodes.length} sided receivers, ${samples.counts.length} emitter footprints`);
    await prepared;
    await runJobs({ kind: 'sun', geometry, atlas, samples, directions });
    log('sun visibility raster');
    palette = emitterCurves(atlas.radiance);
  }
  // The dense emitter clocks and quadrature points are no longer live. Reclaim
  // their shared backing stores before constructing the receiver acceleration tree.
  Bun.gc(true);
  const tree = makeRayTree(w),
    n = nodes.length;
  log(`ray tree and ${palette.values.length / HOURS} distinct emitter curves`);
  const frames = shared(Float32Array, n * 6),
    curves = shared(Float32Array, n * HOURS),
    sky = shared(Uint8Array, n * LOBES * 6);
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
    atlas: layout,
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
  const gzip = gzipSync(result, { level: 9 });
  log('clock SVD, packing and gzip');
  return gzip;
}
