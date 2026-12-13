import { arrayReader } from './packed-planes.ts';
import {
  SYNTHESIS_WEIGHTS,
  TILES,
  readBounceCodes,
  type BounceCodec,
} from './sky-transfer-bounce.ts';
import { HOURS, LOBES, SCATTER_BYTES } from './sky-transfer-grid.ts';

export const VERSION = 12;
export const HEADER = 20;
export interface TransferField extends BounceCodec {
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
  const weights = read(Float16Array, SYNTHESIS_WEIGHTS),
    gain = new Float16Array(interleave(read(Uint8Array, 2 * n), 2)),
    keyDeltas = read(Uint32Array, n),
    depth = new Int16Array(interleave(read(Uint8Array, 2 * n), 2)),
    normals = read(Uint8Array, 2 * n),
    surface = read(Uint8Array, n),
    support = new Uint16Array(interleave(read(Uint8Array, 2 * n), 2)),
    packed = read(Uint8Array, 6 * LOBES * n),
    sky = new Uint8Array(packed.length),
    scatter = new Uint8Array(interleave(read(Uint8Array, n * SCATTER_BYTES), SCATTER_BYTES)),
    codes = readBounceCodes(
      read(Uint8Array, n * TILES),
      read(Uint8Array, n * TILES),
      read(Uint8Array)
    );
  const count = n * LOBES,
    words = new Uint16Array(sky.buffer),
    low = packed.subarray(4 * count, 5 * count),
    high = packed.subarray(5 * count);
  // Direction and area planes store live lobes first; weights remain in receiver order.
  let live = 0;
  for (let j = 0; j < count; j++) if (low[j] | high[j]) live++;
  let used = 0,
    empty = live;
  for (let j = 0; j < count; j++) {
    const weight = low[j] | (high[j] << 8),
      slot = weight ? used++ : empty++;
    words[3 * j] = packed[slot] | (packed[count + slot] << 8);
    words[3 * j + 1] = packed[2 * count + slot] | (packed[3 * count + slot] << 8);
    words[3 * j + 2] = weight << 5;
  }
  let key = 0;
  const keys = keyDeltas.map((delta): number => (key += delta));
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
    weights,
    gain,
    codes,
  };
}
