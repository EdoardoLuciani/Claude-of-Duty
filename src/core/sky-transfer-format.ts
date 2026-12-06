import { arrayReader } from './packed-planes.ts';
import { HOURS, LOBES, SCATTER_BYTES } from './sky-transfer-grid.ts';

export const VERSION = 6;
export const HEADER = 20;
export const COORDS = 32,
  CONTEXTS = 24,
  GRID = 96,
  GATES = 6,
  FEATURES = 1 + COORDS + GATES;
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
  clips: Uint32Array;
  depth: Int16Array;
  normals: Uint8Array;
  surface: Uint8Array;
  support: Uint16Array;
  sky: Uint8Array;
  scatter: Uint8Array;
}
function interleave(data: Uint8Array, stride: number): ArrayBuffer {
  const out = new Uint8Array(data.length),
    n = data.length / stride;
  for (let c = 0; c < stride; c++)
    for (let i = 0; i < n; i++) out[i * stride + c] = data[c * n + i];
  return out.buffer;
}
export function readTransfer(bytes: Uint8Array): TransferField {
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = header.getUint32(8, true),
    at = HEADER + header.getUint32(12, true);
  const read = arrayReader(bytes, at),
    clips = new Uint32Array(interleave(read(Uint8Array, header.getUint32(16, true) * 12), 12)),
    origin = read(Int32Array, 3),
    hours = read(Float32Array, HOURS);
  const mean = read(Float16Array, HOURS),
    grid = read(Float16Array, GRID * HOURS),
    projection = read(Int8Array, CONTEXTS * FEATURES * GRID),
    projectionScale = read(Float16Array, CONTEXTS * FEATURES),
    unit = read(Float16Array, CONTEXTS * COORDS),
    gateScale = read(Float16Array, CONTEXTS * GATES),
    gateBias = read(Float16Array, GATES),
    gain = new Float16Array(interleave(read(Uint8Array, 2 * n), 2)),
    context = read(Uint8Array, n),
    exponent = read(Int8Array, n),
    coordinates = read(Int8Array, n * COORDS),
    keys = read(Uint32Array, n),
    depth = new Int16Array(interleave(read(Uint8Array, 2 * n), 2)),
    normals = read(Uint8Array, 2 * n),
    surface = read(Uint8Array, n),
    support = new Uint16Array(interleave(read(Uint8Array, 2 * n), 2)),
    packed = read(Uint8Array, 6 * LOBES * n),
    sky = new Uint8Array(packed.length),
    scatter = new Uint8Array(interleave(read(Uint8Array, n * SCATTER_BYTES), SCATTER_BYTES));
  const count = n * LOBES;
  let live = 0;
  for (let j = 0; j < count; j++) if (packed[4 * count + j] | packed[5 * count + j]) live++;
  for (let c = 0; c < 6; c++) {
    let used = 0,
      empty = live;
    for (let j = 0; j < count; j++) {
      const slot = c >= 4 ? j : packed[4 * count + j] | packed[5 * count + j] ? used++ : empty++;
      sky[6 * j + c] = packed[c * count + slot];
    }
  }
  const words = new Uint16Array(sky.buffer);
  for (let j = 2; j < words.length; j += 3) words[j] <<= 5;
  for (let i = 1; i < n; i++) keys[i] += keys[i - 1];
  return {
    hours,
    clips,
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
export function featureRow(t: TransferField, i: number, x: Float32Array): void {
  const c = t.context[i],
    scale = 2 ** t.exponent[i];
  for (let k = 0; k < COORDS; k++)
    x[k + 1] = t.coordinates[k * t.keys.length + i] * scale * t.unit[c * COORDS + k];
  liftFeatures(x, c, t.gateScale, t.gateBias);
}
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
