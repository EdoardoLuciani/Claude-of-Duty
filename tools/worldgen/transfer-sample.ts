import { Matrix4 } from 'three';

import { encodeOct, SCATTER_BYTES, SCATTER_BINS } from '../../src/core/sky-transfer-grid.ts';
import { HOURS, LOBES } from '../../src/core/sky-transfer-grid.ts';
import type { StaticWorld } from '../../src/physics/bvh.ts';
import { REFLECTANCE } from '../../src/physics/diffuse-reflectance.ts';
import { type AtlasLayout, emitterFootprints, makeAtlas } from './transfer-atlas.ts';
import { type Region } from './transfer-charts.ts';
import { chartNodes, chartOrigin } from './transfer-charts.ts';
import { type EmitterCurves, emitterCurves } from './transfer-curves.ts';
import { runJobs, shareGeometry } from './transfer-jobs.ts';
import { makeRayTree, type RayTree } from './transfer-ray-tree.ts';
import { poolReflections } from './transfer-reconstruct.ts';
import { sharedFloat32, sharedUint8 } from './transfer-shared.ts';
import { supportTracer } from './transfer-support.ts';

export interface TraceField {
  keys: Uint32Array;
  clips: Uint32Array;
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
  const o = chartOrigin(bounds),
    placement = new Matrix4()
      .fromArray(transform)
      .multiply(new Matrix4().makeTranslation(o[0], o[1], o[2]));
  let tree: RayTree,
    layout: AtlasLayout,
    palette: EmitterCurves,
    nodes: ReturnType<typeof chartNodes>;
  {
    const atlas = makeAtlas(w),
      samples = emitterFootprints(atlas),
      geometry = await shareGeometry(w);
    layout = { layouts: atlas.layouts, address: atlas.address };
    const prepared = runJobs({ kind: 'footprints', geometry, atlas: layout, samples });
    tree = makeRayTree(w);
    const shift = (r: Region): Region => [
      r[0] - o[0],
      r[1] - o[1],
      r[2] - o[2],
      r[3] - o[0],
      r[4] - o[1],
      r[5] - o[2],
    ];
    nodes = chartNodes(w, placement.toArray(), shift(bounds), regions.map(shift), tree);
    log(`${nodes.length} sided receivers, ${samples.counts.length} emitter footprints`);
    await prepared;
    await runJobs({ kind: 'sun', geometry, atlas, samples, directions });
    log('sun visibility raster');
    palette = emitterCurves(atlas.radiance);
  }
  // The dense emitter clocks and quadrature points are no longer live. Reclaim
  // their shared backing stores before tracing receivers (the compact ray tree
  // stays live across chartNodes and supportTracer to avoid rebuilding/BVH cost).
  Bun.gc(true);
  const clipped = nodes.filter((q): boolean => !!q.source);
  nodes = nodes.filter((q): boolean => !q.source);
  const n = nodes.length;
  log(`${palette.values.length / HOURS} distinct emitter curves`);
  const frames = sharedFloat32(n * 6),
    curves = sharedFloat32(n * HOURS),
    sky = sharedUint8(n * LOBES * 6),
    scatter = sharedUint8(n * SCATTER_BYTES);
  const hitNormals = sharedFloat32(w.nrm.length),
    reflectance = sharedFloat32(w.triCount);
  hitNormals.set(w.nrm);
  for (let i = 0; i < w.triCount; i++) reflectance[i] = REFLECTANCE[w.surface[i]];
  const keys = new Uint32Array(n),
    depth = new Int16Array(n),
    normals = new Uint8Array(2 * n),
    surface = new Uint8Array(n),
    support = new Uint16Array(n),
    traceSupport = supportTracer(w, transform, tree);
  for (const [i, p] of nodes.entries()) {
    frames.set([p.x, p.y, p.z, p.nx, p.ny, p.nz], 6 * i);
    keys[i] = p.key;

    depth[i] = Math.round(32767 * p.depth);
    surface[i] = p.surface;
    const oct = encodeOct(p.nx, p.ny, p.nz);
    normals[i] = oct & 255;
    normals[n + i] = oct >> 8;
  }

  const cache = {
    keys,
    radiusSq: sharedFloat32(n),
    inverse: placement.invert().toArray(),
    pilot: sharedUint8(n),
    sky: sharedFloat32(n * SCATTER_BINS),
    curves: sharedFloat32(n * HOURS),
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
  const first = runJobs({ ...job, final: false });
  for (const [i, p] of nodes.entries())
    support[i] = p.support ?? traceSupport(p.key >>> 29, p.x, p.y, p.z, p.nx, p.ny, p.nz);
  const indices = new Map(nodes.map((q, i): [typeof q, number] => [q, i]));
  const clips = new Uint32Array(3 * clipped.length);
  for (const [i, p] of clipped.entries()) {
    const id = indices.get(p.source!)!;
    clips.set(
      [
        p.key,
        id,
        (Math.round(32767 * p.depth) & 65535) |
          ((p.support ?? traceSupport(p.key >>> 29, p.x, p.y, p.z, p.nx, p.ny, p.nz)) << 16),
      ],
      3 * i
    );
  }
  console.log('[transfer] clipped chart bindings', clipped.length, 'transport sites', n);
  indices.clear();
  clipped.length = 0;
  nodes.length = 0;
  await first;
  log('estimate incident field');
  await runJobs({ ...job, final: true });
  log('direct sky and multiple-scattering gather');
  const field = { keys, clips, depth, normals, surface, support, sky, curves, scatter };

  poolReflections(field, cache.radiusSq, frames);
  return field;
}
