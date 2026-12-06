import { Matrix4 } from 'three';

import { SCATTER_BYTES, SCATTER_BINS } from '../../src/core/sky-transfer-grid.ts';
import type { StaticWorld } from '../../src/physics/bvh.ts';
import { HOURS, LOBES, type Region } from '../lib/transfer-constants.ts';
import { type AtlasLayout, emitterFootprints, makeAtlas, REFLECTANCE } from './transfer-atlas.ts';
import { chartNodes, chartOrigin } from './transfer-charts.ts';
import { type EmitterCurves, emitterCurves } from './transfer-curves.ts';
import { runJobs, shareGeometry } from './transfer-jobs.ts';
import { makeRayTree } from './transfer-ray-tree.ts';
import { poolReflections } from './transfer-reconstruct.ts';
import { shared } from './transfer-shared.ts';
import { supportTracer } from './transfer-support.ts';

export interface TraceField {
  keys: Uint32Array;
  depth: Int16Array;
  normals: Uint8Array;
  surface: Uint8Array;
  support: Uint16Array;
  sky: Uint8Array;
  scatter: Uint8Array;
  curves: Float32Array;
}
export async function sampleTransfer(
  w: StaticWorld,
  transform: readonly number[],
  bounds: Region,
  regions: Region[],
  directions: Float32Array
): Promise<TraceField> {
  let started = performance.now();
  const log = (stage: string): void => {
    console.log(`[transfer] ${stage}: ${((performance.now() - started) / 1000).toFixed(2)}s`);
    started = performance.now();
  };
  let layout: AtlasLayout, palette: EmitterCurves, nodes: ReturnType<typeof chartNodes>;
  {
    const atlas = makeAtlas(w),
      samples = emitterFootprints(atlas),
      geometry = await shareGeometry(w);
    layout = { layouts: atlas.layouts, address: atlas.address };
    const prepared = runJobs({ kind: 'footprints', geometry, atlas: layout, samples });
    const o = chartOrigin(bounds),
      placement = new Matrix4()
        .fromArray(transform)
        .multiply(new Matrix4().makeTranslation(o[0], o[1], o[2]));
    const shift = (r: Region): Region => [
      r[0] - o[0],
      r[1] - o[1],
      r[2] - o[2],
      r[3] - o[0],
      r[4] - o[1],
      r[5] - o[2],
    ];
    nodes = chartNodes(w, placement.toArray(), shift(bounds), regions.map(shift));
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
    sky = shared(Uint8Array, n * LOBES * 6),
    scatter = shared(Uint8Array, n * SCATTER_BYTES);
  const hitNormals = shared(Float32Array, w.nrm.length),
    reflectance = shared(Float32Array, w.triCount);
  hitNormals.set(w.nrm);
  for (let i = 0; i < w.triCount; i++) reflectance[i] = REFLECTANCE[w.surface[i]];
  const keys = new Uint32Array(n),
    depth = new Int16Array(n),
    normals = new Uint8Array(2 * n),
    surface = new Uint8Array(n),
    support = new Uint16Array(n),
    traceSupport = supportTracer(w, transform);
  for (const [i, p] of nodes.entries()) {
    frames.set([p.x, p.y, p.z, p.nx, p.ny, p.nz], 6 * i);
    keys[i] = p.key;
    support[i] = traceSupport(p.key >>> 29, p.x, p.y, p.z, p.nx, p.ny, p.nz);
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
  nodes.length = 0;
  const origin = chartOrigin(bounds);
  const cache = {
    keys,
    radiusSq: shared(Float32Array, n),
    inverse: new Matrix4()
      .makeTranslation(-origin[0], -origin[1], -origin[2])
      .multiply(new Matrix4().fromArray(transform).invert())
      .toArray(),
    sky: shared(Float32Array, n * SCATTER_BINS),
    curves: shared(Float32Array, n * HOURS),
  };
  const job = {
    kind: 'gather' as const,
    cache,
    tree,
    atlas: layout,
    palette,
    normals: hitNormals,
    reflectance,
    receivers: { frames, curves, sky, scatter },
  };
  await runJobs({ ...job, final: false });
  log('estimate incident field');
  await runJobs({ ...job, final: true });
  log('direct sky and multiple-scattering gather');
  const field = { keys, depth, normals, surface, support, sky, curves, scatter };
  poolReflections(field, cache.radiusSq, frames);
  return field;
}
