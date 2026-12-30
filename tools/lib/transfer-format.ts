import { isRecord } from '../../src/core/guards.ts';
import {
  FACE_BYTES,
  FACES,
  fromPlanes,
  HEADER,
  HOURS,
  LEVELS,
  PEAK_OFFSET,
  PEAK_STEPS,
  readTransfer,
  SECTORS,
  SKY_AT,
  SUN_AT,
  type TransferField,
  VERSION,
} from '../../src/core/sky-transfer.ts';
import { Celestial } from '../../src/sky/celestial.ts';
import { hashFiles, sourceClosure } from './source-hash.ts';

export const TRANSFER_LIMIT = 32 * 1024 * 1024;
export const TRANSFER_GZIP_LIMIT = 8 * 1024 * 1024;
function check(ok: boolean, field: string): asserts ok {
  if (!ok) throw new Error(`invalid sky transfer ${field}`);
}
export interface TransferInputs {
  collisionAsset: string;
  transform: readonly number[];
  bakeSourceHash: string;
  latitudeDeg: number;
  northAngleDeg: number;
  dayOfYear: number;
}
export function transferInputs(
  root: string,
  collisionAsset: string,
  transform: readonly number[]
): TransferInputs {
  const { latitudeDeg, northAngleDeg, dayOfYear } = new Celestial().site;
  return {
    collisionAsset,
    transform,
    bakeSourceHash: hashFiles(root, sourceClosure(root, ['tools/worldgen/transfer-bake.ts'])),
    latitudeDeg,
    northAngleDeg,
    dayOfYear,
  };
}
/** Quantize each face's sky and solar responses against their peaks, from the tracer's
 * probe-by-probe order into the order they are stored in. */
export function encodeFaces(terms: Float32Array, access: Float32Array): Uint8Array {
  const out = new Uint8Array(access.length * FACE_BYTES),
    probes = access.length / FACES;
  for (let face = 0; face < access.length; face++) {
    const o = ((face % FACES) * probes + Math.floor(face / FACES)) * FACE_BYTES;
    for (const [part, at, from, count] of [
      [0, SKY_AT, 0, SECTORS],
      [1, SUN_AT, SECTORS, HOURS],
    ]) {
      const start = face * (SECTORS + HOURS) + from,
        row = terms.subarray(start, start + count),
        peak = Math.max(...row);
      const code = Math.ceil(PEAK_STEPS * (Math.log2(peak) + PEAK_OFFSET));
      if (code < 1) continue;
      out[o + part] = Math.min(255, code);
      for (let k = 0; k < count; k++)
        out[o + at + (k >> 1)] |=
          Math.min(LEVELS, Math.round(LEVELS * Math.sqrt(row[k] / peakValue(out[o + part])))) <<
          (4 * (k & 1));
    }
    out[o + 2] = Math.round(255 * access[face]);
  }
  return out;
}
function peakValue(code: number): number {
  return code ? 2 ** (code / PEAK_STEPS - PEAK_OFFSET) : 0;
}
/** The decoded responses of one face, as the resolve shader computes them. */
export function decodeFace(
  faces: Uint8Array,
  face: number
): { sky: number[]; sun: number[]; access: number } {
  const o = face * FACE_BYTES,
    weights = (part: number, at: number, count: number): number[] =>
      Array.from({ length: count }, (_, k): number => {
        const code = (faces[o + at + (k >> 1)] >> (4 * (k & 1))) & 15;
        return peakValue(faces[o + part]) * (code / LEVELS) ** 2;
      });
  return {
    sky: weights(0, SKY_AT, SECTORS),
    sun: weights(1, SUN_AT, HOURS),
    access: faces[o + 2] / 255,
  };
}

/** Byte planes, with each hour as its change since the last. */
function packFaces(faces: Uint8Array): Uint8Array {
  const out = faces.slice();
  for (let o = 0; o < out.length; o += FACE_BYTES)
    for (let b = SUN_AT, last = 0; b < FACE_BYTES; b++) {
      const low = faces[o + b] & 15,
        high = faces[o + b] >> 4;
      out[o + b] = ((low - last) & 15) | (((high - low) & 15) << 4);
      last = high;
    }
  return fromPlanes(out, out.length / FACE_BYTES);
}
export function writeTransfer(inputs: TransferInputs, t: TransferField): Buffer {
  const metadata = Buffer.from(JSON.stringify(inputs)),
    header = Buffer.alloc(HEADER);
  header.write('SKYT');
  header.writeUInt32LE(VERSION, 4);
  header.writeUInt32LE(t.sites.length, 8);
  header.writeUInt32LE(metadata.length, 12);
  return Buffer.concat(
    [
      header,
      metadata,
      t.origin,
      t.size,
      t.hours,
      t.sites.map((site, i): number => site - (i ? t.sites[i - 1] : 0)),
      t.reach,
      packFaces(t.faces),
    ].map((p): Buffer => Buffer.from(p.buffer, p.byteOffset, p.byteLength))
  );
}
export function validateTransfer(bytes: Uint8Array, expected: TransferInputs): TransferField {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  check(
    b.length >= HEADER && b.toString('ascii', 0, 4) === 'SKYT' && b.readUInt32LE(4) === VERSION,
    'header'
  );
  const n = b.readUInt32LE(8),
    at = HEADER + b.readUInt32LE(12);
  check(
    n > 0 &&
      b.length <= TRANSFER_LIMIT &&
      b.length === at + 24 + 4 * HOURS + n * (8 + FACES * FACE_BYTES),
    'dimensions'
  );
  const stored: unknown = JSON.parse(b.toString('utf8', HEADER, at));
  check(isRecord(stored), 'metadata');
  for (const [field, value] of Object.entries(expected))
    check(JSON.stringify(stored[field]) === JSON.stringify(value), field + ' mismatch');
  const field = readTransfer(bytes),
    { size, hours, sites, reach } = field;
  check(
    hours.every((h, i): boolean => h >= 0 && h <= 24 && (!i || h > hours[i - 1])),
    'clock'
  );
  check(
    sites.every((site, i): boolean => !i || site > sites[i - 1]) &&
      sites[n - 1] < size[0] * size[1] * size[2],
    'probe order'
  );
  check(
    reach.every((word): boolean => word < 2 ** 30),
    'probe reach'
  );
  return field;
}
