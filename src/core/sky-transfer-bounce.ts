import { HOURS } from './sky-transfer-grid.ts';

// Four roots per tile. A scalar analysis latent and three signed Haar innovations
// fit in one word. Only the synthesis network (five vec4s) travels with the map.
export const TILES = HOURS / 4;
// Quadratic inverse compander: spend finer centre steps near peak irradiance.
export const BEND = 0.375;
export function centerRoot(code: number): number {
  const f = (code & 63) / 63;
  return f * (1 + BEND - BEND * f);
}
// [centre:6 | half-block difference:4 | two pair differences:3 each], LSB first.
export const BAND_SHIFT = [6, 10, 13] as const;
// Shared magnitude levels from irradiance-weighted fits to the two maps' residuals.
export const MID = [0, 0.012, 0.036, 0.064, 0.1, 0.16, 0.23, 0.35] as const;
export const DETAIL = [0, 0.02, 0.062, 0.177] as const;
export const SYNTHESIS_WEIGHTS = 20;
export interface BounceCodec {
  weights: Float16Array;
  codes: Uint16Array;
  gain: Float16Array;
}

/** Two low nibbles in separate planes, one high byte. Restore absolute
 * centres from zigzagged temporal deltas before uploading the tile words. */
export function readBounceCodes(planes: Uint8Array): Uint16Array {
  const words = new Uint16Array(planes.length / 2),
    pairs = words.length / 2;
  let center = 0;
  for (let i = 0; i < words.length; i++) {
    const j = i >> 1,
      shift = 4 * (i & 1);
    const v =
      ((planes[j] >> shift) & 15) |
      (((planes[pairs + j] >> shift) & 15) << 4) |
      (planes[words.length + i] << 8);
    const d = v & 63;
    center = ((i % TILES ? center : 0) + ((d >> 1) ^ -(d & 1))) & 63;
    words[i] = (v & ~63) | center;
  }
  return words;
}
