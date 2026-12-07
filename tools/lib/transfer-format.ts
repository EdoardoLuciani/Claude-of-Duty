import { createHash } from 'node:crypto';

import { isRecord } from '../../src/core/guards.ts';
import {
  CORRECTION_SHIFTS,
  FIELD_MASK,
  SYNTHESIS_WEIGHTS,
  TILES,
} from '../../src/core/sky-transfer-bounce.ts';
import {
  readTransfer,
  HEADER,
  VERSION,
  type TransferField,
} from '../../src/core/sky-transfer-format.ts';
import {
  CLIPPED,
  LOBES,
  coneWeight,
  HOURS,
  SCATTER_BYTES,
} from '../../src/core/sky-transfer-grid.ts';
import { SURFACE_NAMES } from '../../src/physics/surfaces.ts';
import { Celestial } from '../../src/sky/celestial.ts';
import { DEPTH_RANGE, type Region } from '../worldgen/transfer-charts.ts';
import { hashFiles, sourceClosure } from './source-hash.ts';
import { packArrays } from './transfer-arrays.ts';
export const TRANSFER_LIMIT = 24 * 1024 * 1024;
export const TRANSFER_GZIP_LIMIT = 8 * 1024 * 1024;
export interface SkyConfig {
  bounds: Region;
  regions: Region[];
}
export function skyConfigHash({ bounds, regions }: SkyConfig): string {
  return createHash('sha256')
    .update(JSON.stringify([bounds, regions]))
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
export interface Transfer extends TransferField {
  inputs: TransferInputs;
}
function check(ok: boolean, field: string): asserts ok {
  if (!ok) throw new Error(`invalid sky transfer ${field}`);
}
// Group equal-significance bytes from successive receivers for gzip.
function columns(
  data: Uint32Array | Uint8Array | Float16Array | Int16Array | Uint16Array,
  stride: number
): Uint8Array {
  const raw = new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    out = new Uint8Array(raw.length),
    n = raw.length / stride;
  for (let c = 0; c < stride; c++) for (let i = 0; i < n; i++) out[c * n + i] = raw[i * stride + c];
  return out;
}
// One byte per centre delta, one byte per mask, then only the marked corrections.
function packBounce(codes: Uint32Array): [Uint8Array, Uint8Array, Uint8Array] {
  const deltas = new Uint8Array(codes.length),
    masks = new Uint8Array(codes.length),
    detail: number[] = [];
  for (let row = 0; row < codes.length; row += TILES) {
    let left = 0;
    for (let i = row; i < row + TILES; i++) {
      const word = codes[i],
        center = word & FIELD_MASK,
        d = center - left;
      deltas[i] = (d << 1) ^ (d >> 31);
      left = center;
      for (let k = 0; k < 4; k++) {
        const q = (word >>> CORRECTION_SHIFTS[k]) & FIELD_MASK;
        if (q) {
          masks[i] |= 1 << k;
          detail.push(q);
        }
      }
    }
  }
  return [deltas, masks, Uint8Array.from(detail)];
}
export function writeTransfer(t: Transfer): Buffer {
  const metadata = Buffer.from(JSON.stringify(t.inputs)),
    n = t.keys.length;
  const header = Buffer.alloc(HEADER);
  header.write('SKYT');
  header.writeUInt32LE(VERSION, 4);
  header.writeUInt32LE(n, 8);
  header.writeUInt32LE(t.clips.length / 3, 16);
  header.writeUInt32LE(metadata.length, 12);
  // Store cone byte channels together for gzip. Five mantissa bits suffice for
  // the positive cosine mass (<1.6% rounding). Relative precision also keeps
  // narrow aperture solid angles for footprint selection without spending
  // sixteen significant bits on large, well-resolved cones.
  const raw = t.sky.slice(),
    words = new Uint16Array(raw.buffer),
    packed = new Uint8Array(raw.length);
  const masses = new Float16Array(raw.buffer);
  for (let i = 0; i < n; i++) {
    let total = 0,
      largest = 3 * LOBES * i + 2;
    for (let k = 0; k < LOBES; k++) {
      const j = 3 * (i * LOBES + k) + 2;
      const area = words[j - 1],
        step = 2 ** Math.max(0, 26 - Math.clz32(area));
      words[j - 1] = Math.min(65535, Math.floor(area / step) * step);
      words[j] = (words[j] + 16) & ~31;
      total += masses[j];
      if (words[j] > words[largest]) largest = j;
    }
    // Independent rounding of a fully open receiver can exceed the cosine
    // hemisphere integral. Spend the last quantization step downwards.
    while (total > Math.PI + 0.005) {
      const old = masses[largest];
      words[largest] -= 32;
      total -= old - masses[largest];
    }
  }
  for (let j = 2; j < words.length; j += 3) words[j] >>= 5;
  // Keep inactive cone directions together instead of repeating the same
  // occupancy runs in each gzip byte plane. The mass already encodes the mask.
  const count = n * LOBES;
  let live = 0;
  for (let j = 0; j < count; j++) if (words[3 * j + 2]) live++;
  for (let c = 0; c < 6; c++) {
    let used = 0,
      empty = live;
    for (let j = 0; j < count; j++) {
      const slot = c >= 4 ? j : words[3 * j + 2] ? used++ : empty++;
      packed[c * count + slot] = raw[6 * j + c];
    }
  }
  return packArrays([
    header,
    metadata,
    columns(t.clips, 12),
    t.origin,
    t.hours,
    t.weights,
    columns(t.gain, 2),
    t.keys.map((key, i): number => key - (i ? t.keys[i - 1] : 0)),
    columns(t.depth, 2),
    t.normals,
    t.surface,
    columns(t.support, 2),
    packed,
    columns(t.scatter, t.scatter.length / n),
    ...packBounce(t.codes),
  ]);
}
export function validateTransfer(bytes: Uint8Array, expected: TransferInputs): Transfer {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const nodeBytes = 4 + 2 + 2 + 1 + 2 + 6 * LOBES + SCATTER_BYTES + 2 + 2 * TILES;
  const sharedBytes = 12 + 4 * HOURS + 2 * SYNTHESIS_WEIGHTS;
  check(
    bytes.length >= HEADER && b.toString('ascii', 0, 4) === 'SKYT' && b.readUInt32LE(4) === VERSION,
    'header'
  );
  const count = b.readUInt32LE(8),
    meta = b.readUInt32LE(12),
    fixed = HEADER + meta + sharedBytes + count * nodeBytes + 12 * b.readUInt32LE(16);
  check(
    count > 0 && meta <= 4096 && bytes.length <= TRANSFER_LIMIT && fixed <= bytes.length,
    'dimensions'
  );
  const masks = b.subarray(fixed - count * TILES, fixed);
  let size = fixed;
  for (const mask of masks) {
    check(mask < 16, 'correction mask');
    for (let bits = mask; bits; bits &= bits - 1) size++;
  }
  check(size === bytes.length, 'dimensions');
  const field = readTransfer(bytes),
    { keys, hours, depth, surface, gain, sky } = field,
    n = keys.length,
    at = HEADER + b.readUInt32LE(12);
  for (let i = 0; i < field.clips.length; i += 3)
    check(field.clips[i] >>> 29 < 6 && field.clips[i + 1] < n, 'clipped receiver');
  const stored: unknown = JSON.parse(b.toString('utf8', HEADER, at));
  check(isRecord(stored), 'metadata');
  for (const [field, value] of Object.entries(expected))
    check(JSON.stringify(stored[field]) === JSON.stringify(value), field + ' mismatch');
  check(
    hours.every((h, i): boolean => h >= 0 && h <= 24 && (!i || h > hours[i - 1])),
    'clock'
  );
  check(field.weights.every(Number.isFinite), 'bounce decoder weights');
  const areas = new Uint16Array(sky.buffer),
    weights = new Float16Array(sky.buffer);
  for (let i = 0; i < n; i++) {
    check(keys[i] >>> 29 < 6 && (i === 0 || keys[i] >= keys[i - 1]), 'chart order');
    check(
      Math.abs(depth[i]) <= Math.round(32767 * DEPTH_RANGE) &&
        (surface[i] & ~CLIPPED) < SURFACE_NAMES.length,
      'surface'
    );
    check(gain[i] >= 0 && Number.isFinite(gain[i]), 'bounce gain');
    let solidAngle = 0,
      total = 0;
    for (let j = 0; j < LOBES; j++) {
      const o = (i * LOBES + j) * 3;
      solidAngle += areas[o + 1];
      const weight = coneWeight(weights, i * LOBES + j);
      check(weight >= 0 && Number.isFinite(weight), 'cone weight');
      total += weight;
    }
    check(solidAngle <= 65535 + LOBES && total <= Math.PI + 0.005, 'cone integral');
  }
  return { inputs: expected, ...field };
}
