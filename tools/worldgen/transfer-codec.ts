import {
  CORRECTION_SHIFTS,
  KNOT_MAX,
  MAGNITUDE_MAX,
  shapeDecoder,
  TILES,
  type BounceCodec,
} from '../../src/core/sky-transfer-bounce.ts';
import { HOURS } from '../../src/core/sky-transfer-grid.ts';
import { encodeCenter, learnTransform } from './transfer-network.ts';

// Reserve a fixed pool of refinement bytes per sky, not per receiver. A smaller
// map can afford a finer day. The exporter separately enforces the full gzip cap.
const DETAIL_BYTES = 1.25 * 1024 * 1024;
const BINS = 4096;
const importance = (peak: number): number => (2 * BINS * Math.max(0.02, peak)) / KNOT_MAX;
const bucket = (d: number, scale: number): number =>
  Math.min(BINS - 1, Math.ceil(scale * Math.abs(d)));
export function fitTransfer(curves: Float32Array, hours: Float32Array): BounceCodec {
  const n = curves.length / HOURS,
    shape = new Float32Array(curves.length),
    peaks = new Float32Array(n),
    active: number[] = [];
  for (let i = 0; i < n; i++) {
    const row = i * HOURS;
    let peak = 0;
    for (let h = 0; h < HOURS; h++) peak = Math.max(peak, curves[row + h]);
    if (!peak) continue;
    peaks[i] = peak;
    active.push(i);
    for (let h = 0; h < HOURS; h++) shape[row + h] = Math.sqrt(curves[row + h] / peak);
  }
  const { analysis, weights } = learnTransform(shape, active),
    codes = new Uint32Array(n * TILES),
    gain = new Float16Array(n),
    codec = { codes, weights, gain },
    decode = shapeDecoder(codec),
    day = new Float32Array(HOURS),
    dt = hours.map(
      (_, h): number => (hours[Math.min(HOURS - 1, h + 1)] - hours[Math.max(0, h - 1)]) / 2
    );
  // Rank actual irradiance errors. Floor the importance of dim days so fixing a
  // few bright receivers cannot erase their relative shape. A histogram avoids
  // sorting millions of knots; take only complete bins that fit the budget.
  const histogram = new Uint32Array(BINS),
    errors = new Int16Array(curves.length);
  for (const i of active) {
    const row = i * HOURS;
    for (let t = 0; t < TILES; t++)
      codes[i * TILES + t] = encodeCenter(shape, row + 4 * t, analysis);
    decode(i, day);
    const scale = importance(peaks[i]);
    for (let h = 0; h < HOURS; h++) {
      const delta = Math.round(KNOT_MAX * (curves[row + h] / peaks[i] - day[h]));
      errors[row + h] = delta;
      histogram[bucket(delta, scale)]++;
    }
  }
  let budget = DETAIL_BYTES,
    bin = histogram.length - 1;
  while (bin > 0 && histogram[bin] <= budget) budget -= histogram[bin--];
  for (const i of active) {
    const row = i * HOURS,
      scale = importance(peaks[i]);
    for (let h = 0; h < HOURS; h++) {
      const d = errors[row + h];
      if (bucket(d, scale) <= bin) continue;
      const q =
        (Math.round(MAGNITUDE_MAX * Math.sqrt(Math.abs(d) / KNOT_MAX)) << 1) | Number(d < 0);
      codes[i * TILES + (h >> 2)] |= q << CORRECTION_SHIFTS[h & 3];
    }
    decode(i, day);
    let target = 0,
      mass = 0;
    for (let h = 0; h < HOURS; h++) {
      target += dt[h] * curves[row + h];
      mass += dt[h] * day[h];
    }
    gain[i] = Math.sqrt(target / mass);
  }
  return codec;
}
