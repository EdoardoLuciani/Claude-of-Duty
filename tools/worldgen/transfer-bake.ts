import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

import {
  FACE_BYTES,
  FACES,
  HOURS,
  REACH_BITS,
  REACH_MAX,
  type TransferField,
} from '../../src/core/sky-transfer.ts';
import type { StaticWorld } from '../../src/physics/bvh.ts';
import { type TransferInputs, writeTransfer } from '../lib/transfer-format.ts';
import { writeAtomic } from '../lib/write-atomic.ts';
import { REFLECTANCE } from './diffuse-reflectance.ts';
import { sunClock } from './transfer-clock.ts';
import { TransferPool } from './transfer-jobs.ts';
import { prepareRayTree, stitchRayTree } from './transfer-ray-tree.ts';
import {
  sharedFloat32,
  sharedFloat64,
  sharedInt32,
  sharedUint8,
  sharedUint32,
} from './transfer-shared.ts';
import {
  type Gather,
  invertAffine,
  type Lattice,
  layoutPatches,
  type Scene,
  TERMS,
} from './transfer-trace.ts';

const ROOT = join(import.meta.dirname, '../..');

function buildCellFlags(
  sx: number,
  sy: number,
  sz: number,
  index: Int32Array,
  reach: Uint32Array
): Uint8Array {
  const cellFlags = sharedUint8(sx * sy * sz);
  const wh = sx * sy;
  const edgeMask = new Int32Array(8);
  for (let k = 0; k < 8; k++) {
    const ux = k & 1;
    const uy = (k >> 1) & 1;
    const uz = k >> 2;
    edgeMask[k] =
      (REACH_MAX << (REACH_BITS * (1 - ux))) |
      (REACH_MAX << (REACH_BITS * (3 - uy))) |
      (REACH_MAX << (REACH_BITS * (5 - uz)));
  }
  for (let z = 0; z < sz - 1; z++) {
    for (let y = 0; y < sy - 1; y++) {
      const row = (z * sy + y) * sx;
      for (let x = 0; x < sx - 1; x++) {
        const b = row + x;
        let any = false;
        let allClear = true;
        for (let k = 0; k < 8; k++) {
          const pr = index[b + (k & 1) + ((k >> 1) & 1) * sx + (k >> 2) * wh];
          if (pr < 0) {
            allClear = false;
          } else {
            any = true;
            if ((reach[pr] & edgeMask[k]) !== 0) allClear = false;
          }
        }
        cellFlags[b] = allClear ? 1 : any ? 2 : 0;
      }
    }
  }
  return cellFlags;
}

/** Place a probe volume over the whole of a world, and return the long part: gathering its light.
 * The caller can then work alongside it without holding up the short stages before it. */
export async function traceTransfer(
  w: StaticWorld,
  transformIn: readonly number[],
  playableIn: readonly number[]
): Promise<() => Promise<TransferField>> {
  let started = performance.now();
  const log = (stage: string): void => {
    console.log(`[transfer] ${stage}: ${((performance.now() - started) / 1000).toFixed(2)}s`);
    started = performance.now();
  };

  const pool = new TransferPool();
  try {
    // Start parallel kd-tree subtree builds immediately so they overlap with scene setup.
    const top = prepareRayTree(w, true);
    const subtreesPromise = pool.buildSubtrees(top.tasks, top.axes);

    const transform = sharedFloat64(16);
    for (let i = 0; i < 16; i++) transform[i] = transformIn[i];
    const playable = sharedFloat64(6);
    for (let i = 0; i < 6; i++) playable[i] = playableIn[i];

    const inv = invertAffine(transform);
    const i0 = inv[0],
      i1 = inv[1],
      i2 = inv[2];
    const i3 = inv[3],
      i4 = inv[4],
      i5 = inv[5];
    const i6 = inv[6],
      i7 = inv[7],
      i8 = inv[8];
    const i9 = inv[9],
      i10 = inv[10],
      i11 = inv[11];
    let lox = Infinity,
      loy = Infinity,
      loz = Infinity;
    let hix = -Infinity,
      hiy = -Infinity,
      hiz = -Infinity;
    const posSrc = w.pos;
    for (let i = 0; i < 9 * w.triCount; i += 3) {
      const x = posSrc[i],
        y = posSrc[i + 1],
        z = posSrc[i + 2];
      const lx = i0 * x + i3 * y + i6 * z + i9;
      const ly = i1 * x + i4 * y + i7 * z + i10;
      const lz = i2 * x + i5 * y + i8 * z + i11;
      if (lx < lox) lox = lx;
      if (lx > hix) hix = lx;
      if (ly < loy) loy = ly;
      if (ly > hiy) hiy = ly;
      if (lz < loz) loz = lz;
      if (lz > hiz) hiz = lz;
    }
    // One spare layer on each side holds the free space around the outermost surfaces.
    const ox = Math.floor(lox) - 1;
    const oy = Math.floor(loy) - 1;
    const oz = Math.floor(loz) - 1;
    const sx = Math.ceil(hix) + 1 - ox;
    const sy = Math.ceil(hiy) + 1 - oy;
    const sz = Math.ceil(hiz) + 1 - oz;
    const origin = sharedInt32(3);
    origin[0] = ox;
    origin[1] = oy;
    origin[2] = oz;
    const size = sharedInt32(3);
    size[0] = sx;
    size[1] = sy;
    size[2] = sz;

    const { hours, directions } = sunClock();
    const positions = sharedFloat32(9 * w.triCount);
    positions.set(w.pos.subarray(0, 9 * w.triCount));
    const normals = sharedFloat32(3 * w.triCount);
    normals.set(w.nrm.subarray(0, 3 * w.triCount));

    const albedo = sharedFloat32(w.triCount);
    const levelNormals = sharedFloat32(3 * w.triCount);
    const lobeMask = sharedUint8(w.triCount);
    const a0x = transform[0],
      a0y = transform[1],
      a0z = transform[2];
    const a1x = transform[4],
      a1y = transform[5],
      a1z = transform[6];
    const a2x = transform[8],
      a2y = transform[9],
      a2z = transform[10];
    const invPi = 1 / Math.PI;
    const surface = w.surface;
    for (let t = 0; t < w.triCount; t++) {
      albedo[t] = REFLECTANCE[surface[t]] * invPi;
      const n3 = 3 * t;
      const nx = normals[n3],
        ny = normals[n3 + 1],
        nz = normals[n3 + 2];
      const c0 = nx * a0x + ny * a0y + nz * a0z;
      const c1 = nx * a1x + ny * a1y + nz * a1z;
      const c2 = nx * a2x + ny * a2y + nz * a2z;
      levelNormals[n3] = c0;
      levelNormals[n3 + 1] = c1;
      levelNormals[n3 + 2] = c2;
      let m = 0;
      if (c0 * c0 > 1e-4) m |= 1;
      if (c1 * c1 > 1e-4) m |= 2;
      if (c2 * c2 > 1e-4) m |= 4;
      lobeMask[t] = m;
    }

    const sun = sharedFloat32(3 * HOURS);
    sun.set(directions);
    const sunInv = sharedFloat64(3 * HOURS);
    for (let i = 0; i < 3 * HOURS; i++) sunInv[i] = 1 / (sun[i] || 1e-30);

    const [layout, patchCount] = layoutPatches(positions, normals);
    const patches = sharedInt32(layout.length);
    patches.set(layout);

    const siteCount = sx * sy * sz;
    const wanted = sharedUint8(siteCount);
    const reach = sharedUint32(siteCount);
    const px0 = Math.max(0, Math.ceil(playable[0] - ox));
    const py0 = Math.max(0, Math.ceil(playable[1] - oy));
    const pz0 = Math.max(0, Math.ceil(playable[2] - oz));
    const px1 = Math.min(sx, Math.ceil(playable[3] - ox));
    const py1 = Math.min(sy, Math.ceil(playable[4] - oy));
    const pz1 = Math.min(sz, Math.ceil(playable[5] - oz));
    const viewCount = Math.max(0, px1 - px0) * Math.max(0, py1 - py0) * Math.max(0, pz1 - pz0);
    const viewSites = sharedInt32(viewCount);
    let vi = 0;
    for (let z = pz0; z < pz1; z++) {
      for (let y = py0; y < py1; y++) {
        const row = (z * sy + y) * sx;
        for (let x = px0; x < px1; x++) viewSites[vi++] = row + x;
      }
    }
    const classifySites = sharedInt32(siteCount);
    const lattice: Lattice = { wanted, reach, viewSites, classifySites };

    const tree = stitchRayTree(top, await subtreesPromise);
    const scene: Scene = {
      tree,
      positions,
      normals,
      albedo,
      levelNormals,
      lobeMask,
      transform,
      origin,
      size,
      playable,
      sun,
      sunInv,
      patches,
      lit: sharedUint8(patchCount * HOURS),
      litMask: sharedUint32(patchCount * 2),
      known: sharedUint8(patchCount),
    };

    await pool.runLattice(scene, lattice);

    let n = 0;
    for (let s = 0; s < siteCount; s++) if (wanted[s] !== 0) n++;
    const sites = sharedUint32(n);
    const index = sharedInt32(siteCount).fill(-1);
    const words = sharedUint32(n);
    let pi = 0;
    for (let s = 0; s < siteCount; s++) {
      if (wanted[s] !== 0) {
        sites[pi] = s;
        index[s] = pi;
        words[pi] = reach[s];
        pi++;
      }
    }
    const cellFlags = buildCellFlags(sx, sy, sz, index, words);
    log(`${n} probes of ${siteCount} sites, ${patchCount} patches`);

    return async (): Promise<TransferField> => {
      try {
        const direct = sharedFloat32(n * FACES * TERMS);
        const bounced = sharedFloat32(n * FACES * TERMS);
        const result = sharedFloat32(n * FACES * TERMS);
        const access = sharedFloat32(n * FACES);
        const lastOrder = sharedInt32(n);
        const faces = sharedUint8(n * FACES * FACE_BYTES);
        const gather: Gather = {
          sites,
          index,
          reach: words,
          cellFlags,
          direct,
          bounced,
          result,
          access,
          lastOrder,
          faces,
        };
        await pool.runGather(n, gather);
        log('gathered light');
        return {
          origin: origin.slice(),
          size: size.slice(),
          hours,
          sites: sites.slice(),
          reach: words.slice(),
          faces: faces.slice(),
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
