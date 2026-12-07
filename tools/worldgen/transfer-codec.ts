import { centerRoot, TILES, type BounceCodec } from '../../src/core/sky-transfer-bounce.ts';
import { HOURS } from '../../src/core/sky-transfer-grid.ts';
import { encodeCenter, learnTransform, predictBands } from './transfer-network.ts';

// GPU output is normalized irradiance in RGBA8, not the network's root-space prediction.
function power(root: number, correction: number): number {
  const base = Math.min(255, Math.round(255 * Math.max(0, root) ** 2));
  const m = Math.round(255 * ((correction >> 1) / 31) ** 2);
  return Math.min(255, Math.max(0, base + (correction & 1 ? -m : m))) / 255;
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
      day[4 * t] = power(c - m - p, (word >>> 6) & 63);
      day[4 * t + 1] = power(c - m + p, (word >>> 12) & 63);
      day[4 * t + 2] = power(c + m - q, (word >>> 18) & 63);
      day[4 * t + 3] = power(c + m + q, word >>> 24);
    }
  };
}

// Reserve a fixed pool of refinement bytes per sky, not per receiver. A smaller
// map can afford a finer day. The exporter separately enforces the full gzip cap.
const DETAIL_BYTES = 1.25 * 1024 * 1024;
const BINS = 4096;
const importance = (peak: number): number => (2 * BINS * Math.max(0.02, peak)) / 255;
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
  const histogram = new Uint32Array(BINS);
  for (const i of active) {
    const row = i * HOURS;
    for (let t = 0; t < TILES; t++)
      codes[i * TILES + t] = encodeCenter(shape, row + 4 * t, analysis);
    decode(i, day);
    const scale = importance(peaks[i]);
    for (let h = 0; h < HOURS; h++) {
      const delta = Math.round(255 * (curves[row + h] / peaks[i] - day[h]));
      shape[row + h] = delta; // reuse the analysis scratch for signed byte differences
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
      const d = shape[row + h];
      if (bucket(d, scale) <= bin) continue;
      const q = (Math.round(31 * Math.sqrt(Math.abs(d) / 255)) << 1) | Number(d < 0);
      codes[i * TILES + (h >> 2)] |= q << (6 * (1 + (h & 3)));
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
