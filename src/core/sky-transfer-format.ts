import { arrayReader } from './packed-planes.ts';
import { HOURS, LOBES, SCATTER_BYTES } from './sky-transfer-grid.ts';

export const VERSION = 4;
export const HEADER = 16;
export const COORDS = 32,
  CONTEXTS = 24,
  GRID = 96,
  GATES = 6,
  FEATURES = 1 + COORDS + GATES;
export const TRANSFER_LIMIT = 24 * 1024 * 1024;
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
export interface TransferField extends Network, Codes {
  origin: Int32Array;
  hours: Float32Array;
  keys: Uint32Array;
  depth: Int16Array;
  normals: Uint8Array;
  surface: Uint8Array;
  support: Uint16Array;
  sky: Uint8Array;
  scatter: Uint8Array;
}
const nodeBytes = 4 + 2 + 2 + 1 + 2 + 6 * LOBES + SCATTER_BYTES + 2 + 1 + 1 + COORDS;
const sharedBytes =
  12 +
  4 * HOURS +
  2 * (HOURS + GRID * HOURS + CONTEXTS * (FEATURES + COORDS + GATES) + GATES) +
  CONTEXTS * FEATURES * GRID;
export function readTransfer(bytes: Uint8Array): TransferField {
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    bytes.length < HEADER ||
    header.getUint32(0) !== 0x534b5954 ||
    header.getUint32(4, true) !== VERSION
  )
    throw new Error('invalid sky transfer header');
  const n = header.getUint32(8, true),
    meta = header.getUint32(12, true),
    at = HEADER + meta;
  if (
    !n ||
    meta > 4096 ||
    bytes.length > TRANSFER_LIMIT ||
    at + sharedBytes + n * nodeBytes !== bytes.length
  )
    throw new Error('invalid sky transfer dimensions');
  const read = arrayReader(bytes, at),
    origin = read(Int32Array, 3),
    hours = read(Float32Array, HOURS);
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
    support = read(Uint16Array, n),
    packed = read(Uint8Array, 6 * LOBES * n),
    sky = new Uint8Array(packed.length),
    scatter = read(Uint8Array, n * SCATTER_BYTES);
  for (let c = 0; c < 6; c++)
    for (let j = 0; j < n * LOBES; j++) sky[6 * j + c] = packed[c * n * LOBES + j];
  const words = new Uint16Array(sky.buffer);
  for (let j = 2; j < words.length; j += 3) words[j] <<= 5;
  for (let i = 1; i < n; i++) keys[i] += keys[i - 1];
  return {
    hours,
    origin,
    keys,
    depth,
    normals,
    surface,
    support,
    sky,
    scatter,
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
