import { createHash } from 'node:crypto';

import { isRecord } from '../../src/core/guards.ts';
import { SURFACE_NAMES } from '../../src/physics/surfaces.ts';
import { Celestial } from '../../src/sky/celestial.ts';
import { hashFiles, sourceClosure } from './source-hash.ts';

const VERSION = 2;
const HEADER = 20;
export const HOURS = 128;
export const LOBES = 8;
export const MAX_RANK = 32;
export const DEPTH_RANGE = 0.515;
export const TRANSFER_LIMIT = 24 * 1024 * 1024;
export const TRANSFER_GZIP_LIMIT = 8 * 1024 * 1024;
export type Region = [number, number, number, number, number, number];
export interface SkyConfig {
  bounds: Region;
  regions: Region[];
  rank: number;
}
export function skyConfigHash({ bounds, regions, rank }: SkyConfig): string {
  return createHash('sha256')
    .update(JSON.stringify([bounds, rank, regions]))
    .digest('hex');
}
export interface TransferInputs {
  collisionAsset: string;
  transform: readonly number[];
  skyConfigHash: string;
  bakeSourceHash: string;
  latitudeDeg: number;
  northAngleDeg: number;
  dayOfYear: number;
}
export function transferInputs(
  root: string,
  collisionAsset: string,
  transform: readonly number[],
  configHash: unknown
): TransferInputs {
  check(typeof configHash === 'string' && /^[a-f\d]{64}$/.test(configHash), 'skyConfigHash');
  const { latitudeDeg, northAngleDeg, dayOfYear } = new Celestial().site;
  return {
    collisionAsset,
    transform,
    skyConfigHash: configHash,
    bakeSourceHash: hashFiles(root, sourceClosure(root, ['tools/worldgen/transfer-bake.ts'])),
    latitudeDeg,
    northAngleDeg,
    dayOfYear,
  };
}
/** Sorted unsigned address: facing chart, metre depth layer, half-metre tangent grid. */
export function chartKey(face: number, layer: number, u: number, v: number): number {
  if (
    face < 0 ||
    face > 5 ||
    layer < -256 ||
    layer > 255 ||
    u < -512 ||
    u > 511 ||
    v < -512 ||
    v > 511
  )
    throw new RangeError('transfer chart coordinate outside format');
  return ((face * 512 + layer + 256) * 1024 + u + 512) * 1024 + v + 512;
}
export interface Transfer {
  inputs: TransferInputs;
  rank: number;
  hours: Float32Array;
  basis: Float16Array;
  keys: Uint32Array;
  depth: Int16Array;
  normals: Uint8Array;
  surface: Uint8Array;
  sky: Uint8Array;
  codes: Float16Array;
}
function check(ok: boolean, field: string): asserts ok {
  if (!ok) throw new Error(`invalid sky transfer ${field}`);
}
function payloadSize(n: number, r: number): number {
  return HOURS * 4 + HOURS * (r + 1) * 2 + n * (9 + 6 * LOBES + 2 * (r + 1));
}
export function writeTransfer(t: Transfer): Buffer {
  const metadata = Buffer.from(JSON.stringify(t.inputs));
  const out = Buffer.alloc(HEADER + metadata.length + payloadSize(t.keys.length, t.rank));
  out.write('SKYT', 0, 'ascii');
  out.writeUInt32LE(VERSION, 4);
  out.writeUInt32LE(t.keys.length, 8);
  out.writeUInt32LE(t.rank, 12);
  out.writeUInt32LE(metadata.length, 16);
  let at = HEADER;
  for (const v of [
    metadata,
    t.hours,
    t.basis,
    t.keys,
    t.depth,
    t.normals,
    t.surface,
    t.sky,
    t.codes,
  ]) {
    out.set(new Uint8Array(v.buffer, v.byteOffset, v.byteLength), at);
    at += v.byteLength;
  }
  return out;
}
/** Strict offline reader. File hash and gzip CRC are verified by the container reader. */
export function validateTransfer(bytes: Uint8Array, expected: TransferInputs): Transfer {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  check(
    b.length >= HEADER &&
      b.length <= TRANSFER_LIMIT &&
      b.toString('ascii', 0, 4) === 'SKYT' &&
      b.readUInt32LE(4) === VERSION,
    'header'
  );
  const n = b.readUInt32LE(8),
    r = b.readUInt32LE(12),
    metadataLength = b.readUInt32LE(16);
  let at = HEADER + metadataLength;
  check(
    n > 0 &&
      r >= 1 &&
      r <= MAX_RANK &&
      metadataLength <= 4096 &&
      b.length === at + payloadSize(n, r),
    'dimensions'
  );
  const stored: unknown = JSON.parse(b.toString('utf8', HEADER, at));
  check(isRecord(stored), 'metadata');
  for (const [field, value] of Object.entries(expected))
    check(JSON.stringify(stored[field]) === JSON.stringify(value), `${field} mismatch`);
  function take(length: number): ArrayBuffer {
    const s = Uint8Array.from(b.subarray(at, at + length));
    at += length;
    return s.buffer;
  }
  const hours = new Float32Array(take(HOURS * 4)),
    basis = new Float16Array(take(HOURS * (r + 1) * 2)),
    keys = new Uint32Array(take(n * 4)),
    depth = new Int16Array(take(n * 2)),
    normals = new Uint8Array(take(n * 2)),
    surface = new Uint8Array(take(n)),
    sky = new Uint8Array(take(n * 6 * LOBES)),
    codes = new Float16Array(take(n * (r + 1) * 2));
  check(
    hours.every((v, i): boolean => v >= 0 && v <= 24 && (i === 0 || v > hours[i - 1])),
    'clock'
  );
  check(basis.every(Number.isFinite) && codes.every(Number.isFinite), 'basis/coefficient');
  const areas = new Uint16Array(sky.buffer),
    weights = new Float16Array(sky.buffer);
  for (let i = 0; i < n; i++) {
    check(keys[i] >>> 29 < 6 && (i === 0 || keys[i] > keys[i - 1]), 'chart order');
    check(
      Math.abs(depth[i]) <= Math.round(32767 * DEPTH_RANGE) && surface[i] < SURFACE_NAMES.length,
      'surface'
    );
    check(codes[i] >= 0, 'gain');
    let solidAngle = 0,
      total = 0;
    for (let j = 0; j < LOBES; j++) {
      const o = (i * LOBES + j) * 3;
      solidAngle += areas[o + 1];
      const weight = weights[o + 2];
      check(weight >= 0 && Number.isFinite(weight), 'cone weight');
      total += weight;
    }
    check(solidAngle <= 65535 + LOBES && total <= Math.PI + 0.005, 'cone integral');
  }
  return { inputs: expected, rank: r, hours, basis, keys, depth, normals, surface, sky, codes };
}
/** Decode one unit-key daylight bounce, linearly interpolating clamped knot estimates. */
export function decodeBounce(t: Transfer, node: number, hour: number): number {
  if (hour < t.hours[0] || hour > t.hours[HOURS - 1]) return 0;
  const hi = Math.max(
      1,
      t.hours.findIndex((v): boolean => v >= hour)
    ),
    lo = hi - 1;
  const at = (h: number): number => {
    const start = h * (t.rank + 1);
    let v = t.basis[start];
    for (let k = 1; k <= t.rank; k++) v += t.basis[start + k] * t.codes[k * t.keys.length + node];
    return Math.max(0, v);
  };
  const f = (hour - t.hours[lo]) / (t.hours[hi] - t.hours[lo]);
  return t.codes[node] * (at(lo) * (1 - f) + at(hi) * f);
}
