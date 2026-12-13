import { HOURS } from './sky-transfer-grid.ts';

// One upload word: a six-bit centre, then four sign/magnitude irradiance corrections.
export const FIELD_MASK = 0x3f;
export const CORRECTION_SHIFTS = [6, 12, 18, 24] as const;
export const MAGNITUDE_MAX = FIELD_MASK >> 1;
export const TILES = HOURS / 4;
export const KNOT_MAX = 255; // normalized RGBA8 day cache
export const SYNTHESIS_WEIGHTS = 20;
export const RAMP_SPAN = 16;
// Quadratic inverse compander: spend finer centre steps near peak irradiance.
export const BEND = 0.375;
export function centerRoot(code: number): number {
  const f = (code & FIELD_MASK) / FIELD_MASK;
  return f * (1 + BEND - BEND * f);
}
export interface BounceCodec {
  weights: Float16Array;
  codes: Uint32Array;
  gain: Float16Array;
}

// Two neighbouring latent differences → four ReLUs → three detail bands.
// The skip is the slope of a linear ramp; the network learns the departure from it.
export function predictBands(
  weights: Float64Array | Float16Array,
  left: number,
  right: number,
  bands: Float64Array,
  hidden: Float64Array
): void {
  const slope = (right - left) / RAMP_SPAN;
  bands[0] = 2 * slope;
  bands[1] = bands[2] = slope;
  for (let j = 0; j < 4; j++) {
    const h = (hidden[j] = Math.max(0, weights[j] * left + weights[j + 4] * right));
    for (let k = 0; k < 3; k++) bands[k] += h * weights[8 + k * 4 + j];
  }
}

// GPU output is normalized irradiance in RGBA8, not the network's root-space prediction.
function power(root: number, correction: number): number {
  const base = Math.min(KNOT_MAX, Math.round(KNOT_MAX * Math.max(0, root) ** 2));
  const m = Math.round(KNOT_MAX * ((correction >> 1) / MAGNITUDE_MAX) ** 2);
  return Math.min(KNOT_MAX, Math.max(0, base + (correction & 1 ? -m : m))) / KNOT_MAX;
}
export function shapeDecoder(codec: BounceCodec): (row: number, day: Float32Array) => void {
  const hidden = new Float64Array(4),
    bands = new Float64Array(3);
  return (row, day): void => {
    for (let t = 0; t < TILES; t++) {
      const j = row * TILES + t,
        word = codec.codes[j],
        c = centerRoot(word),
        l = centerRoot(codec.codes[t ? j - 1 : j]) - c,
        r = centerRoot(codec.codes[t + 1 < TILES ? j + 1 : j]) - c;
      predictBands(codec.weights, l, r, bands, hidden);
      const [m, p, q] = bands;
      day[4 * t] = power(c - m - p, (word >>> CORRECTION_SHIFTS[0]) & FIELD_MASK);
      day[4 * t + 1] = power(c - m + p, (word >>> CORRECTION_SHIFTS[1]) & FIELD_MASK);
      day[4 * t + 2] = power(c + m - q, (word >>> CORRECTION_SHIFTS[2]) & FIELD_MASK);
      day[4 * t + 3] = power(c + m + q, word >>> CORRECTION_SHIFTS[3]);
    }
  };
}

// Predict a centre from the previous tile and the previous receiver's tile, clamped
// between the two so a sharp edge can't amplify the delta.
export function predictCenter(words: Uint32Array, i: number): number {
  const t = i % TILES,
    left = t ? words[i - 1] & FIELD_MASK : 0,
    up = i >= TILES ? words[i - TILES] & FIELD_MASK : 0,
    corner = t && i >= TILES ? words[i - TILES - 1] & FIELD_MASK : 0;
  return Math.max(Math.min(left, up), Math.min(Math.max(left, up), left + up - corner));
}

/** Mask bits consume correction bytes in knot order. */
export function readBounceCodes(
  deltas: Uint8Array,
  masks: Uint8Array,
  detail: Uint8Array
): Uint32Array {
  const words = new Uint32Array(deltas.length);
  let used = 0;
  for (let i = 0; i < words.length; i++) {
    const z = deltas[i],
      mask = masks[i];
    let word = predictCenter(words, i) + ((z >>> 1) ^ -(z & 1));
    if (mask)
      for (let k = 0; k < 4; k++) {
        if (mask & (1 << k)) word |= detail[used++] << CORRECTION_SHIFTS[k];
      }
    words[i] = word;
  }
  return words;
}
