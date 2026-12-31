import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

import { Matrix4, Vector3 } from 'three';

import { FACE_BYTES, FACES, HOURS, type TransferField } from '../../src/core/sky-transfer.ts';
import { makeRayTree, type RayTree } from '../../src/physics/ray-tree.ts';
import type { StaticWorld } from '../../src/physics/static-world.ts';
import { MASK } from '../../src/physics/surfaces.ts';
import { type TransferInputs, writeTransfer } from '../lib/transfer-format.ts';
import { writeAtomic } from '../lib/write-atomic.ts';
import { REFLECTANCE } from './diffuse-reflectance.ts';
import { sunClock } from './transfer-clock.ts';
import { TransferPool } from './transfer-jobs.ts';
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
/** Favours ray speed over the build: a bake casts billions of rays. */
const TRAVERSAL_COST = 2;

function shareTree({ nodesI32, refs, origTri, planes }: RayTree): RayTree {
  const nodes = share(sharedInt32, nodesI32);
  return {
    nodesI32: nodes,
    nodesF32: new Float32Array(nodes.buffer),
    refs: share(sharedInt32, refs),
    origTri: share(sharedInt32, origTri),
    planes: share(sharedFloat64, planes),
  };
}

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

  const pool = new TransferPool(); // Its workers start up while this thread builds the tree.
  const [patches, patchCount] = layoutPatches(w.triBounds, normals);
  const scene: Scene = {
    tree: shareTree(makeRayTree(w, MASK.SIGHT, TRAVERSAL_COST)),
    positions,
    normals,
    albedo,
    levelNormals,
    transform,
    origin,
    size,
    sun: directions,
    patches,
    lit: sharedUint8(patchCount * HOURS),
    known: sharedUint8(patchCount),
  };

  const siteCount = sx * sy * sz;
  const px0 = Math.max(0, Math.ceil(playable[0] - ox)),
    py0 = Math.max(0, Math.ceil(playable[1] - oy)),
    pz0 = Math.max(0, Math.ceil(playable[2] - oz));
  const px1 = Math.min(sx, Math.ceil(playable[3] - ox)),
    py1 = Math.min(sy, Math.ceil(playable[4] - oy)),
    pz1 = Math.min(sz, Math.ceil(playable[5] - oz));
  const viewSites: number[] = [];
  for (let z = pz0; z < pz1; z++)
    for (let y = py0; y < py1; y++)
      for (let x = px0; x < px1; x++) viewSites.push((z * sy + y) * sx + x);
  const lattice: Lattice = {
    wanted: sharedUint8(siteCount),
    reach: sharedUint32(siteCount),
    viewSites: share(sharedInt32, viewSites),
  };
  await pool.runLattice(scene, lattice);

  const kept: number[] = [],
    index = sharedInt32(siteCount).fill(-1);
  for (let site = 0; site < siteCount; site++)
    if (lattice.wanted[site] !== 0) index[site] = kept.push(site) - 1;
  const n = kept.length,
    sites = share(sharedUint32, kept),
    reach = share(
      sharedUint32,
      kept.map((site): number => lattice.reach[site])
    );
  log(`${n} probes of ${siteCount} sites, ${patchCount} patches`);

  return async (): Promise<TransferField> => {
    const gather: Gather = {
      sites,
      index,
      reach,
      direct: sharedFloat32(n * FACES * TERMS),
      bounced: sharedFloat32(n * FACES * TERMS),
      result: sharedFloat32(n * FACES * TERMS),
      access: sharedFloat32(n * FACES),
      lastOrder: sharedInt32(n),
      faces: sharedUint8(n * FACES * FACE_BYTES),
    };
    await pool.runGather(gather);
    await pool.terminate();
    log('gathered light');
    return { origin, size, hours, sites, reach, faces: gather.faces };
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
