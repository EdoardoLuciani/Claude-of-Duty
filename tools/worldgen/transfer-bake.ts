import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

import { Matrix4, Vector3 } from 'three';

import { FACES, type TransferField } from '../../src/core/sky-transfer.ts';
import type { StaticWorld } from '../../src/physics/bvh.ts';
import { REFLECTANCE } from '../../src/physics/diffuse-reflectance.ts';
import { encodeFaces, type TransferInputs, writeTransfer } from '../lib/transfer-format.ts';
import { writeAtomic } from '../lib/write-atomic.ts';
import { sunClock } from './transfer-clock.ts';
import { runJobs } from './transfer-jobs.ts';
import { makeRayTree } from './transfer-ray-tree.ts';
import { sharedFloat32, sharedInt32, sharedUint8, sharedUint32 } from './transfer-shared.ts';
import { layoutPatches, type Scene, TERMS } from './transfer-trace.ts';

const ROOT = join(import.meta.dirname, '../..');
const BOUNCES = 3;

/** Trace a probe volume over the whole of a world. */
export async function traceTransfer(
  w: StaticWorld,
  transform: readonly number[],
  playable: readonly number[]
): Promise<TransferField> {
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
    share = <T extends Float32Array | Int32Array>(to: T, from: ArrayLike<number>): T => {
      to.set(from);
      return to;
    },
    positions = share(sharedFloat32(9 * w.triCount), w.pos.subarray(0, 9 * w.triCount)),
    normals = share(sharedFloat32(3 * w.triCount), w.nrm.subarray(0, 3 * w.triCount)),
    [layout, patchCount] = layoutPatches(positions, normals),
    scene: Scene = {
      tree: makeRayTree(w),
      positions,
      normals,
      reflectance: sharedFloat32(w.triCount).map((_, i): number => REFLECTANCE[w.surface[i]]),
      transform,
      origin: Int32Array.from(lo.toArray()),
      size: Int32Array.from(hi.sub(lo).toArray()),
      playable,
      sun: directions,
      patches: share(sharedInt32(layout.length), layout),
      lit: sharedUint8(patchCount * hours.length),
      known: sharedUint8(patchCount),
    };
  const siteCount = scene.size[0] * scene.size[1] * scene.size[2],
    lattice = { wanted: sharedUint8(siteCount), reach: sharedUint32(siteCount) },
    { reach } = lattice;
  for (const kind of ['view', 'classify'] as const)
    await runJobs({ kind, scene, count: siteCount, work: lattice });
  const sites = Uint32Array.from(
      reach.entries().flatMap(([site, word]): number[] => (word ? [site] : []))
    ),
    n = sites.length,
    index = sharedInt32(siteCount).fill(-1);
  for (const [i, site] of sites.entries()) index[site] = i;
  const words = sharedUint32(n);
  words.set(sites.map((site): number => reach[site] - 1));
  log(`${n} probes of ${siteCount} sites, ${patchCount} patches`);
  const access = sharedFloat32(n * FACES);
  let previous = sharedFloat32(n * FACES * TERMS),
    next = sharedFloat32(previous.length);
  for (let bounce = 0; bounce <= BOUNCES; bounce++) {
    await runJobs({
      kind: 'gather',
      scene,
      count: n,
      work: {
        sites,
        index,
        reach: words,
        previous,
        next,
        access,
        bounce,
        last: bounce === BOUNCES,
      },
    });
    [previous, next] = [next, previous];
    log(`bounce ${bounce}`);
  }
  return {
    origin: scene.origin,
    size: scene.size,
    hours,
    sites,
    reach: words.slice(),
    faces: encodeFaces(previous, access),
  };
}

/** The published sky product, reused while its bound inputs are unchanged. */
export async function bakeTransfer(
  map: string,
  w: StaticWorld,
  inputs: TransferInputs,
  playable: readonly number[],
  reuse: boolean
): Promise<Buffer> {
  const key = createHash('sha256')
      .update(JSON.stringify({ ...inputs, playable }))
      .digest(),
    path = join(ROOT, '.cache/sky-transfer', map + '.sky');
  if (reuse && existsSync(path)) {
    const stored = readFileSync(path);
    if (stored.subarray(0, key.length).equals(key)) {
      console.log(`[transfer] reused cached ${map} sky`);
      return stored.subarray(key.length);
    }
  }
  const field = await traceTransfer(w, inputs.transform, playable),
    payload = gzipSync(writeTransfer(inputs, field), { level: 9 });
  writeAtomic(path, Buffer.concat([key, payload]));
  return payload;
}
