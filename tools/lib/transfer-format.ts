import { createHash } from 'node:crypto';

import { isRecord } from '../../src/core/guards.ts';
import { SURFACE_NAMES } from '../../src/physics/surfaces.ts';
import { Celestial } from '../../src/sky/celestial.ts';
import { hashFiles, sourceClosure } from './source-hash.ts';
import { packArrays, arrayReader } from './transfer-arrays.ts';
import { HOURS, LOBES, DEPTH_RANGE, coneWeight, type Region } from './transfer-constants.ts';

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
  rate: 0 | 1;
}
export function skyConfigHash({ bounds, regions, rate }: SkyConfig): string {
  return createHash('sha256')
    .update(JSON.stringify([bounds, regions, rate]))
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
export const nodeBytes = 4 + 2 + 2 + 1 + 6 * LOBES + 2 + 1 + 1 + COORDS;
const sharedBytes =
  4 * HOURS +
  2 * (HOURS + GRID * HOURS + CONTEXTS * (FEATURES + COORDS + GATES) + GATES) +
  CONTEXTS * FEATURES * GRID;
export function writeTransfer(t: Transfer): Buffer {
  const metadata = Buffer.from(JSON.stringify(t.inputs)),
    n = t.keys.length;
  const header = Buffer.alloc(HEADER);
  header.write('SKYT');
  header.writeUInt32LE(VERSION, 4);
  header.writeUInt32LE(n, 8);
  header.writeUInt32LE(metadata.length, 12);
  return packArrays(
    [
      header,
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
    ],
    HEADER + metadata.length + sharedBytes + n * nodeBytes
  );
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
  const at = HEADER + meta;
  check(n > 0 && meta <= 4096 && at + sharedBytes + n * nodeBytes === b.length, 'dimensions');
  const stored: unknown = JSON.parse(b.toString('utf8', HEADER, at));
  check(isRecord(stored), 'metadata');
  for (const [field, value] of Object.entries(expected))
    check(JSON.stringify(stored[field]) === JSON.stringify(value), field + ' mismatch');
  const read = arrayReader(b, at),
    hours = read(Float32Array, HOURS);
  check(
    hours.every((h, i): boolean => h >= 0 && h <= 24 && (!i || h > hours[i - 1])),
    'clock'
  );
  const mean = read(Float16Array, HOURS),
    grid = read(Float16Array, GRID * HOURS),
    projection = read(Int8Array, CONTEXTS * FEATURES * GRID),
    projectionScale = read(Float16Array, CONTEXTS * FEATURES),
    unit = read(Float16Array, CONTEXTS * COORDS),
    gateScale = read(Float16Array, CONTEXTS * GATES),
    gateBias = read(Float16Array, GATES),
    gain = read(Float16Array, n),
    context = read(Uint8Array, n),
    exponent = read(Int8Array, n),
    coordinates = read(Int8Array, n * COORDS),
    keys = read(Uint32Array, n),
    depth = read(Int16Array, n),
    normals = read(Uint8Array, 2 * n),
    surface = read(Uint8Array, n),
    sky = read(Uint8Array, 6 * LOBES * n);
  const areas = new Uint16Array(sky.buffer),
    weights = new Float16Array(sky.buffer);
  for (let i = 0; i < n; i++) {
    check(keys[i] >>> 29 < 6 && (i === 0 || keys[i] > keys[i - 1]), 'chart order');
    check(
      Math.abs(depth[i]) <= Math.round(32767 * DEPTH_RANGE) && surface[i] < SURFACE_NAMES.length,
      'surface'
    );
    check(context[i] < CONTEXTS, 'context index');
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
/** Complete the lifted row in-place; the caller supplies coordinates in x[1..COORDS]. */
export function liftFeatures(
  x: Float32Array | Float64Array,
  c: number,
  scale: ArrayLike<number>,
  bias: ArrayLike<number>
): void {
  x[0] = 1;
  for (let k = 0; k < GATES; k++)
    x[1 + COORDS + k] = x[k + 1] * Math.tanh(scale[c * GATES + k] * x[k + 2] + bias[k]);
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
  for (let k = 0; k < COORDS; k++)
    x[1 + k] = t.coordinates[k * stride + node] * scale * t.unit[c * COORDS + k];
  liftFeatures(x, c, t.gateScale, t.gateBias);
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
