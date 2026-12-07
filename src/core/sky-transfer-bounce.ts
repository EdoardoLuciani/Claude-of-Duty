import { HOURS } from './sky-transfer-grid.ts';

// Four roots per tile. The upload word holds a 6-bit centre and four signed
// 6-bit irradiance corrections. Only nonzero corrections travel with the map.
export const TILES = HOURS / 4;
// Quadratic inverse compander: spend finer centre steps near peak irradiance.
export const BEND = 0.375;
export function centerRoot(code: number): number {
  const f = (code & 63) / 63;
  return f * (1 + BEND - BEND * f);
}
export const SYNTHESIS_WEIGHTS = 20;
export interface BounceCodec {
  weights: Float16Array;
  codes: Uint32Array;
  gain: Float16Array;
}

// Predict a centre from the previous tile and receiver. Clamp the planar
// prediction between its two neighbours so a sharp edge can't amplify the delta.
export function predictCenter(words: Uint32Array, i: number): number {
  const left = i % TILES ? words[i - 1] & 63 : 0,
    up = i >= TILES ? words[i - TILES] & 63 : 0,
    corner = i % TILES && i >= TILES ? words[i - TILES - 1] & 63 : 0;
  return Math.max(Math.min(left, up), Math.min(Math.max(left, up), left + up - corner));
}

/** Invert the centre predictor and scatter the variable-length correction stream
 * into fixed-width words. Neither operation is needed after the map is loaded. */
export function readBounceCodes(
  low: Uint8Array,
  flags: Uint8Array,
  detail: Uint8Array
): Uint32Array {
  const words = new Uint32Array(flags.length);
  let used = 0;
  for (let i = 0; i < words.length; i++) {
    const tag = flags[i],
      z = ((low[i >> 1] >> (4 * (i & 1))) & 15) | ((tag & 3) << 4);
    let word = (predictCenter(words, i) + ((z >> 1) ^ -(z & 1))) & 63;
    for (let k = 0; k < 4; k++) {
      if (tag & (4 << k)) word |= detail[used++] << (6 * (1 + k));
    }
    words[i] = word;
  }
  if (used !== detail.length) throw new Error('invalid sky transfer correction count');
  return words;
}
