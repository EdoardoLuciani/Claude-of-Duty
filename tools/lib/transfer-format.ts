import { createHash } from 'node:crypto';

import { SURFACE_NAMES } from '../../src/physics/surfaces.ts';

export const TRANSFER_VERSION = 1;
const HEADER = 88;
export const TRANSFER_LIMIT = 24 * 1024 * 1024;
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
  inputHash: string;
  rank: number;
  lobes: number;
  hours: Float32Array;
  basis: Float16Array;
  keys: Uint32Array;
  depth: Int16Array;
  normals: Uint8Array;
  surface: Uint8Array;
  sky: Uint8Array;
  codes: Float16Array;
}
function check(ok: boolean, field: string): void {
  if (!ok) throw new Error(`invalid sky transfer ${field}`);
}
function size(n: number, h: number, k: number, r: number): number {
  return HEADER + h * 4 + h * (r + 1) * 2 + n * (9 + 6 * k + 2 * (r + 1));
}
export function writeTransfer(t: Transfer): Buffer {
  const n = t.keys.length,
    h = t.hours.length,
    k = t.lobes,
    r = t.rank,
    len = size(n, h, k, r);
  check(/^[a-f\d]{64}$/.test(t.inputHash) && len <= TRANSFER_LIMIT, 'identity/size');
  check(
    t.basis.length === h * (r + 1) &&
      t.depth.length === n &&
      t.normals.length === 2 * n &&
      t.surface.length === n &&
      t.sky.length === 6 * k * n &&
      t.codes.length === (r + 1) * n,
    'section lengths'
  );
  const out = Buffer.alloc(len);
  out.write('SKYT', 0, 'ascii');
  out.writeUInt32LE(TRANSFER_VERSION, 4);
  out.writeUInt32LE(n, 8);
  out.writeUInt32LE(h, 12);
  out.writeUInt32LE(k, 16);
  out.writeUInt32LE(r, 20);
  Buffer.from(t.inputHash, 'hex').copy(out, 24);
  let at = HEADER;
  for (const v of [t.hours, t.basis, t.keys, t.depth, t.normals, t.surface, t.sky, t.codes]) {
    out.set(new Uint8Array(v.buffer, v.byteOffset, v.byteLength), at);
    at += v.byteLength;
  }
  createHash('sha256')
    .update(out.subarray(0, 56))
    .update(out.subarray(HEADER))
    .digest()
    .copy(out, 56);
  validateTransfer(out, t.inputHash);
  return out;
}
/** Strict offline reader. No runtime loader: all variable lengths are checked before allocating. */
export function validateTransfer(bytes: Uint8Array, inputHash: string): Transfer {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  check(
    b.length >= HEADER &&
      b.length <= TRANSFER_LIMIT &&
      b.toString('ascii', 0, 4) === 'SKYT' &&
      b.readUInt32LE(4) === TRANSFER_VERSION,
    'header'
  );
  const n = b.readUInt32LE(8),
    h = b.readUInt32LE(12),
    k = b.readUInt32LE(16),
    r = b.readUInt32LE(20);
  check(
    n > 0 &&
      h >= 2 &&
      h <= 256 &&
      k === 8 &&
      r >= 1 &&
      r <= Math.min(32, h) &&
      b.length === size(n, h, k, r),
    'dimensions'
  );
  check(b.toString('hex', 24, 56) === inputHash, 'input hash');
  check(
    createHash('sha256')
      .update(b.subarray(0, 56))
      .update(b.subarray(HEADER))
      .digest()
      .equals(b.subarray(56, HEADER)),
    'checksum'
  );
  let at = HEADER;
  function take(length: number): ArrayBuffer {
    const s = Uint8Array.from(b.subarray(at, at + length));
    at += length;
    return s.buffer;
  }
  const hours = new Float32Array(take(h * 4)),
    basis = new Float16Array(take(h * (r + 1) * 2)),
    keys = new Uint32Array(take(n * 4)),
    depth = new Int16Array(take(n * 2)),
    normals = new Uint8Array(take(n * 2)),
    surface = new Uint8Array(take(n)),
    sky = new Uint8Array(take(n * 6 * k)),
    codes = new Float16Array(take(n * (r + 1) * 2));
  check(
    hours.every((v, i): boolean => v >= 0 && v <= 24 && (i === 0 || v > hours[i - 1])),
    'clock'
  );
  check(basis.every(Number.isFinite) && codes.every(Number.isFinite), 'basis/coefficient');
  const half = new DataView(new ArrayBuffer(2));
  for (let i = 0; i < n; i++) {
    check(keys[i] >>> 29 < 6 && (i === 0 || keys[i] > keys[i - 1]), 'chart order');
    check(Math.abs(depth[i]) <= 16876 && surface[i] < SURFACE_NAMES.length, 'surface');
    check(codes[i] >= 0, 'gain');
    let solidAngle = 0,
      total = 0;
    for (let j = 0; j < k; j++) {
      const o = 6 * j * n + i;
      solidAngle += sky[o + 2 * n] + 256 * sky[o + 3 * n];
      half.setUint16(0, sky[o + 4 * n] + 256 * sky[o + 5 * n], true);
      const weight = half.getFloat16(0, true);
      check(weight >= 0 && Number.isFinite(weight), 'cone weight');
      total += weight;
    }
    check(solidAngle <= 65535 + k && total <= Math.PI + 0.005, 'cone integral');
  }
  return { inputHash, rank: r, lobes: k, hours, basis, keys, depth, normals, surface, sky, codes };
}
