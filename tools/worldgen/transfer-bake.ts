import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

import { Matrix4, Vector3 } from 'three';

import { FACE_BYTES, FACES, HOURS, type TransferField } from '../../src/core/sky-transfer.ts';
import type { StaticWorld } from '../../src/physics/bvh.ts';
import { type TransferInputs, writeTransfer } from '../lib/transfer-format.ts';
import { writeAtomic } from '../lib/write-atomic.ts';
import { REFLECTANCE } from './diffuse-reflectance.ts';
import { sunClock } from './transfer-clock.ts';
import { TransferPool } from './transfer-jobs.ts';
import { makeRayTree } from './transfer-ray-tree.ts';
import {
  share,
  sharedFloat32,
  sharedFloat64,
  sharedInt32,
  sharedUint8,
  sharedUint32,
} from './transfer-shared.ts';
import { type Gather, type Lattice, layoutPatches, type Scene, TERMS } from './transfer-trace.ts';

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
  const origin = Int32Array.from(lo.toArray());
  const size = Int32Array.from(hi.sub(lo).toArray());
  const [ox, oy, oz] = origin;
  const [sx, sy, sz] = size;

  const { hours, directions } = sunClock();
  const positions = share(sharedFloat32, w.pos.subarray(0, 9 * w.triCount));
  const normals = share(sharedFloat32, w.nrm.subarray(0, 3 * w.triCount));
  const albedo = sharedFloat32(w.triCount);
  const levelNormals = sharedFloat32(3 * w.triCount);
  const invPi = 1 / Math.PI;
  for (let t = 0; t < w.triCount; t++) {
    albedo[t] = REFLECTANCE[w.surface[t]] * invPi;
    const n3 = 3 * t;
    const nx = normals[n3],
      ny = normals[n3 + 1],
      nz = normals[n3 + 2];
    levelNormals[n3] = nx * transform[0] + ny * transform[1] + nz * transform[2];
    levelNormals[n3 + 1] = nx * transform[4] + ny * transform[5] + nz * transform[6];
    levelNormals[n3 + 2] = nx * transform[8] + ny * transform[9] + nz * transform[10];
  }
  const sunInv = sharedFloat64(3 * HOURS);
  for (let i = 0; i < 3 * HOURS; i++) sunInv[i] = 1 / (directions[i] || 1e-30);

  const pool = new TransferPool();
  try {
    const [layout, patchCount] = layoutPatches(positions, normals);
    const scene: Scene = {
      tree: makeRayTree(w),
      positions,
      normals,
      albedo,
      levelNormals,
      transform,
      origin,
      size,
      sun: directions,
      sunInv,
      patches: share(sharedInt32, layout),
      lit: sharedUint8(patchCount * HOURS),
      litMask: sharedUint32(patchCount * 2),
      known: sharedUint8(patchCount),
    };

    const siteCount = sx * sy * sz;
    const wanted = sharedUint8(siteCount);
    const reach = sharedUint32(siteCount);
    const px0 = Math.max(0, Math.ceil(playable[0] - ox)),
      py0 = Math.max(0, Math.ceil(playable[1] - oy)),
      pz0 = Math.max(0, Math.ceil(playable[2] - oz));
    const px1 = Math.min(sx, Math.ceil(playable[3] - ox)),
      py1 = Math.min(sy, Math.ceil(playable[4] - oy)),
      pz1 = Math.min(sz, Math.ceil(playable[5] - oz));
    const viewSites = sharedInt32(
      Math.max(0, px1 - px0) * Math.max(0, py1 - py0) * Math.max(0, pz1 - pz0)
    );
    let vi = 0;
    for (let z = pz0; z < pz1; z++)
      for (let y = py0; y < py1; y++)
        for (let x = px0; x < px1; x++) viewSites[vi++] = (z * sy + y) * sx + x;
    const lattice: Lattice = { wanted, reach, viewSites, classifySites: sharedInt32(siteCount) };

    await pool.runLattice(scene, lattice);
    let n = 0;
    for (let s = 0; s < siteCount; s++) if (wanted[s] !== 0) n++;
    const sites = sharedUint32(n);
    const index = sharedInt32(siteCount).fill(-1);
    const words = sharedUint32(n);
    for (let s = 0, pi = 0; s < siteCount; s++) {
      if (wanted[s] === 0) continue;
      sites[pi] = s;
      index[s] = pi;
      words[pi++] = reach[s];
    }
    log(`${n} probes of ${siteCount} sites, ${patchCount} patches`);

    return async (): Promise<TransferField> => {
      try {
        const gather: Gather = {
          sites,
          index,
          reach: words,
          direct: sharedFloat32(n * FACES * TERMS),
          bounced: sharedFloat32(n * FACES * TERMS),
          result: sharedFloat32(n * FACES * TERMS),
          access: sharedFloat32(n * FACES),
          lastOrder: sharedInt32(n),
          faces: sharedUint8(n * FACES * FACE_BYTES),
        };
        await pool.runGather(n, gather);
        log('gathered light');
        return {
          origin,
          size,
          hours,
          sites: sites.slice(),
          reach: words.slice(),
          faces: gather.faces.slice(),
        };
      } finally {
        await pool.terminate();
      }
    };
  } catch (err) {
    await pool.terminate();
    throw err;
  }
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
