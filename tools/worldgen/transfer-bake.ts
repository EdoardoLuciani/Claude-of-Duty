import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

import { Matrix4, Vector3 } from 'three';

import { FACES, type TransferField } from '../../src/core/sky-transfer.ts';
import type { StaticWorld } from '../../src/physics/bvh.ts';
import { encodeFaces, type TransferInputs, writeTransfer } from '../lib/transfer-format.ts';
import { writeAtomic } from '../lib/write-atomic.ts';
import { REFLECTANCE } from './diffuse-reflectance.ts';
import { sunClock } from './transfer-clock.ts';
import { runJobs } from './transfer-jobs.ts';
import { makeRayTree } from './transfer-ray-tree.ts';
import { share, sharedFloat32, sharedInt32, sharedUint8, sharedUint32 } from './transfer-shared.ts';
import { layoutPatches, type Scene, TERMS } from './transfer-trace.ts';

const ROOT = join(import.meta.dirname, '../..');

/** Place a probe volume over the whole of a world, and return the long part: gathering its light.
 * The caller can then work alongside it without holding up the short stages before it. */
export async function traceTransfer(
  w: StaticWorld,
  transform: readonly number[],
  playable: readonly number[]
): Promise<() => Promise<TransferField>> {
  let started = performance.now();
  const log = (stage: string): void => {
    console.log(`[transfer] ${stage}: ${((performance.now() - started) / 1000).toFixed(2)}s`);
    started = performance.now();
  };
  const inverse = new Matrix4().fromArray(transform).invert(),
    lo = new Vector3(Infinity, Infinity, Infinity),
    hi = lo.clone().negate(),
    v = new Vector3();
  for (let i = 0; i < 9 * w.triCount; i += 3) {
    v.fromArray(w.pos, i).applyMatrix4(inverse);
    lo.min(v);
    hi.max(v);
  }
  // One spare layer on each side holds the free space around the outermost surfaces.
  lo.floor().subScalar(1);
  hi.ceil().addScalar(1);
  const { hours, directions } = sunClock(),
    positions = share(sharedFloat32, w.pos.subarray(0, 9 * w.triCount)),
    normals = share(sharedFloat32, w.nrm.subarray(0, 3 * w.triCount)),
    [layout, patchCount] = layoutPatches(positions, normals),
    scene: Scene = {
      tree: makeRayTree(w),
      positions,
      normals,
      reflectance: share(
        sharedFloat32,
        Array.from(w.surface.subarray(0, w.triCount), (surface): number => REFLECTANCE[surface])
      ),
      transform,
      origin: Int32Array.from(lo.toArray()),
      size: Int32Array.from(hi.sub(lo).toArray()),
      playable,
      sun: directions,
      patches: share(sharedInt32, layout),
      lit: sharedUint8(patchCount * hours.length),
      known: sharedUint8(patchCount),
    };
  const siteCount = scene.size[0] * scene.size[1] * scene.size[2],
    lattice = { wanted: sharedUint8(siteCount), reach: sharedUint32(siteCount) },
    { wanted, reach } = lattice;
  for (const kind of ['view', 'classify'] as const)
    await runJobs({ kind, scene, count: siteCount, work: lattice });
  const sites = Uint32Array.from(
      wanted.entries().flatMap(([site, kept]): number[] => (kept ? [site] : []))
    ),
    n = sites.length,
    index = sharedInt32(siteCount).fill(-1);
  for (const [i, site] of sites.entries()) index[site] = i;
  const words = share(
    sharedUint32,
    sites.map((site): number => reach[site])
  );
  log(`${n} probes of ${siteCount} sites, ${patchCount} patches`);
  return async (): Promise<TransferField> => {
    const [direct, bounced, result] = [0, 1, 2].map((): Float32Array =>
        sharedFloat32(n * FACES * TERMS)
      ),
      access = sharedFloat32(n * FACES);
    await runJobs({
      kind: 'gather',
      scene,
      count: n,
      work: { sites, index, reach: words, direct, bounced, result, access },
    });
    log('gathered light');
    return {
      origin: scene.origin,
      size: scene.size,
      hours,
      sites,
      reach: words.slice(),
      faces: encodeFaces(result, access),
    };
  };
}

/** Prepare the published sky product, and return its long part. It is reused while its bound inputs
 * are unchanged. */
export async function bakeTransfer(
  map: string,
  w: StaticWorld,
  inputs: TransferInputs,
  playable: readonly number[],
  reuse: boolean
): Promise<() => Promise<Buffer>> {
  const key = createHash('sha256')
      .update(JSON.stringify({ ...inputs, playable }))
      .digest(),
    path = join(ROOT, '.cache/sky-transfer', map + '.sky');
  if (reuse && existsSync(path)) {
    const stored = readFileSync(path);
    if (stored.subarray(0, key.length).equals(key)) {
      console.log(`[transfer] reused cached ${map} sky`);
      return async (): Promise<Buffer> => stored.subarray(key.length);
    }
  }
  const gather = await traceTransfer(w, inputs.transform, playable);
  return async (): Promise<Buffer> => {
    const payload = gzipSync(writeTransfer(inputs, await gather()), { level: 9 });
    writeAtomic(path, Buffer.concat([key, payload]));
    return payload;
  };
}
