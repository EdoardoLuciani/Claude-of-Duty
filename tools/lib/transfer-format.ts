import { createHash } from 'node:crypto';

import { isRecord } from '../../src/core/guards.ts';
import { SURFACE_NAMES } from '../../src/physics/surfaces.ts';
import { Celestial } from '../../src/sky/celestial.ts';
import { hashFiles, sourceClosure } from './source-hash.ts';
import { HOURS, LOBES, DEPTH_RANGE, type Region } from './transfer-chart.ts';

const VERSION = 3;
const HEADER = 16;
export const COORDS = 32,
  CONTEXTS = 24,
  GRID = 96,
  GATES = 6,
  FEATURES = 1 + COORDS + GATES;
export const TRANSFER_LIMIT = 24 * 1024 * 1024;
export const TRANSFER_GZIP_LIMIT = 8 * 1024 * 1024;
export interface SkyConfig {
  bounds: Region;
  regions: Region[];
  /** Base power-of-two coordinate exponent; darker rows receive a finer step. */
  rate: 0 | 1 | 2;
  gzipBudgetMiB: number;
}
export function skyConfigHash({ bounds, regions, rate, gzipBudgetMiB }: SkyConfig): string {
  return createHash('sha256')
    .update(JSON.stringify([bounds, regions, rate, gzipBudgetMiB]))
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
export interface Network {
  mean: Float16Array;
  grid: Float16Array;
  projection: Int8Array;
  projectionScale: Float16Array;
  unit: Float16Array;
  gateScale: Float16Array;
  gateBias: Float16Array;
}
export interface Codes {
  gain: Float16Array;
  context: Uint8Array;
  exponent: Int8Array;
  coordinates: Int8Array;
}
export interface Transfer extends Network, Codes {
  inputs: TransferInputs;
  hours: Float32Array;
  keys: Uint32Array;
  depth: Int16Array;
  normals: Uint8Array;
  surface: Uint8Array;
  sky: Uint8Array;
}
function check(ok: boolean, field: string): asserts ok {
  if (!ok) throw new Error(`invalid sky transfer ${field}`);
}
const sharedBytes =
  4 * HOURS +
  2 * (HOURS + GRID * HOURS + CONTEXTS * (FEATURES + COORDS + GATES) + GATES) +
  CONTEXTS * FEATURES * GRID;
export function writeTransfer(t: Transfer): Buffer {
  // JSON trailing whitespace aligns the clock and all FP16 network planes for upload.
  const json = Buffer.from(JSON.stringify(t.inputs));
  const metadata = Buffer.alloc((json.length + 3) & ~3, 0x20);
  metadata.set(json);
  const n = t.keys.length;
  const out = Buffer.alloc(HEADER + metadata.length + sharedBytes + n * (9 + 6 * LOBES + 36));
  out.write('SKYT');
  out.writeUInt32LE(VERSION, 4);
  out.writeUInt32LE(n, 8);
  out.writeUInt32LE(metadata.length, 12);
  let at = HEADER;
  for (const a of [
    metadata,
    t.hours,
    t.mean,
    t.grid,
    t.projection,
    t.projectionScale,
    t.unit,
    t.gateScale,
    t.gateBias,
    t.gain,
    t.context,
    t.exponent,
    t.coordinates,
    t.keys,
    t.depth,
    t.normals,
    t.surface,
    t.sky,
  ]) {
    out.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), at);
    at += a.byteLength;
  }
  check(at === out.length, 'dimensions');
  return out;
}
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
    meta = b.readUInt32LE(12);
  let at = HEADER + meta;
  check(
    n > 0 &&
      meta <= 4096 &&
      meta % 4 === 0 &&
      at + sharedBytes + n * (9 + LOBES * 6 + 36) === b.length,
    'dimensions'
  );
  const stored: unknown = JSON.parse(b.toString('utf8', HEADER, at));
  check(isRecord(stored), 'metadata');
  for (const [field, value] of Object.entries(expected))
    check(JSON.stringify(stored[field]) === JSON.stringify(value), field + ' mismatch');
  function take(len: number): ArrayBuffer {
    const s = Uint8Array.from(b.subarray(at, at + len));
    at += len;
    return s.buffer;
  }
  function half(count: number): Float16Array {
    const a = new Float16Array(take(2 * count));
    check(a.every(Number.isFinite), 'nonfinite network');
    return a;
  }
  const hours = new Float32Array(take(4 * HOURS));
  check(
    hours.every((h, i): boolean => h >= 0 && h <= 24 && (!i || h > hours[i - 1])),
    'clock'
  );
  const mean = half(HOURS),
    grid = half(GRID * HOURS),
    projection = new Int8Array(take(CONTEXTS * FEATURES * GRID)),
    projectionScale = half(CONTEXTS * FEATURES),
    unit = half(CONTEXTS * COORDS),
    gateScale = half(CONTEXTS * GATES),
    gateBias = half(GATES),
    gain = half(n),
    context = new Uint8Array(take(n)),
    exponent = new Int8Array(take(n)),
    coordinates = new Int8Array(take(n * COORDS)),
    keys = new Uint32Array(take(4 * n)),
    depth = new Int16Array(take(2 * n)),
    normals = new Uint8Array(take(2 * n)),
    surface = new Uint8Array(take(n)),
    sky = new Uint8Array(take(6 * LOBES * n));
  check(
    unit.every((u): boolean => u > 0) && projectionScale.every((u): boolean => u >= 0),
    'quantization scale'
  );
  const areas = new Uint16Array(sky.buffer),
    weights = new Float16Array(sky.buffer);
  for (let i = 0; i < n; i++) {
    check(keys[i] >>> 29 < 6 && (i === 0 || keys[i] > keys[i - 1]), 'chart order');
    check(
      Math.abs(depth[i]) <= Math.round(32767 * DEPTH_RANGE) && surface[i] < SURFACE_NAMES.length,
      'surface'
    );
    check(
      gain[i] >= 0 && context[i] < CONTEXTS && exponent[i] >= -2 && exponent[i] <= 32,
      'node code'
    );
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
  return {
    inputs: expected,
    hours,
    keys,
    depth,
    normals,
    surface,
    sky,
    mean,
    grid,
    projection,
    projectionScale,
    unit,
    gateScale,
    gateBias,
    gain,
    context,
    exponent,
    coordinates,
  };
}
/** Fold the shared clock grid, once per immutable network rather than per receiver. */
export function projectClock(net: Network): Float32Array {
  const table = new Float32Array(CONTEXTS * FEATURES * HOURS);
  for (let row = 0; row < CONTEXTS * FEATURES; row++)
    for (let d = 0; d < GRID; d++) {
      const w = net.projection[row * GRID + d] * net.projectionScale[row];
      for (let h = 0; h < HOURS; h++) table[row * HOURS + h] += w * net.grid[d * HOURS + h];
    }
  return table;
}
const folded = new WeakMap<Transfer, Float32Array>();
/** Reference #1034 clock resolve: unit key, no sky radiance or key color. */
export function decodeBounce(t: Transfer, node: number, hour: number): number {
  const { hours } = t;
  if (hour < hours[0] || hour > hours[HOURS - 1] || !t.gain[node]) return 0;
  let table = folded.get(t);
  if (!table) {
    table = projectClock(t);
    folded.set(t, table);
  }
  const c = t.context[node],
    scale = 2 ** t.exponent[node],
    stride = t.keys.length;
  const x = new Float32Array(FEATURES);
  x[0] = 1;
  for (let k = 0; k < COORDS; k++)
    x[1 + k] = t.coordinates[k * stride + node] * scale * t.unit[c * COORDS + k];
  for (let k = 0; k < GATES; k++)
    x[1 + COORDS + k] = x[1 + k] * Math.tanh(t.gateScale[c * GATES + k] * x[k + 2] + t.gateBias[k]);
  const knot = (h: number): number => {
    let s = t.mean[h];
    for (let k = 0; k < FEATURES; k++) s += x[k] * table[(c * FEATURES + k) * HOURS + h];
    return t.gain[node] * Math.max(0, s) ** 2;
  };
  const j = Math.max(
      1,
      hours.findIndex((v): boolean => v >= hour)
    ),
    L = hours[j] - hours[j - 1],
    u = (hour - hours[j - 1]) / L,
    b = knot(j - 1),
    d = knot(j) - b;
  if (j === 1 || j === HOURS - 1) return b + u * d;
  const left = hours[j - 1] - hours[j - 2],
    right = hours[j + 1] - hours[j];
  function slope(x: number, y: number, a: number, b: number): number {
    if (x * y <= 0) return 0;
    const w1 = 2 * b + a,
      w2 = b + 2 * a;
    return ((w1 + w2) * x * y) / (w1 * y + w2 * x);
  }
  const m0 = slope((b - knot(j - 2)) / left, d / L, left, L),
    m1 = slope(d / L, (knot(j + 1) - (b + d)) / right, L, right);
  return Math.max(0, b + d * u * u * (3 - 2 * u) + L * u * (1 - u) * ((1 - u) * m0 - u * m1));
}
