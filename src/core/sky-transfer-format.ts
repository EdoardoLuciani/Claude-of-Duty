import { arrayReader } from './packed-planes.ts';
import { HOURS, LOBES, SCATTER_BYTES } from './sky-transfer-grid.ts';
import { GRID, NETWORK, type SolarField } from './solar-field.ts';

export const VERSION = 8,
  FIELD_VERSION = 11;
export const HEADER = 20;
// One RGBA16F table texel holds a word, so a word spans four clock knots.
export const PATCH = 4,
  PATCHES = HOURS / PATCH,
  WORDS = 256;
export interface BounceCodec {
  table: Float16Array;
  gain: Float16Array;
  codes: Uint8Array;
}
interface TransferCharts {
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
export type TransferField = TransferCharts & (BounceCodec | SolarField);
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
  const version = header.getUint32(4, true);
  if (version !== VERSION && version !== FIELD_VERSION)
    throw new Error('unsupported sky transfer version: ' + version);
  const bounce =
    version === FIELD_VERSION
      ? { grid: read(Float16Array, GRID), network: read(Float16Array, NETWORK) }
      : {
          table: read(Float16Array, HOURS * WORDS),
          gain: new Float16Array(interleave(read(Uint8Array, 2 * n), 2)),
          codes: read(Uint8Array, n * PATCHES),
        };
  const keys = read(Uint32Array, n),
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
    ...bounce,
  };
}
