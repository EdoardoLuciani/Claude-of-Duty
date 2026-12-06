import {
  BAND_SHIFT,
  centerRoot,
  DETAIL,
  MID,
  TILES,
  type BounceCodec,
} from '../../src/core/sky-transfer-bounce.ts';
import { HOURS } from '../../src/core/sky-transfer-grid.ts';
import { encodeCenter, haar, learnTransform, predictBands } from './transfer-network.ts';

function predict(
  codec: BounceCodec,
  row: number,
  tile: number,
  bands: Float64Array,
  hidden: Float64Array
): number {
  const i = row * TILES + tile,
    c = centerRoot(codec.codes[i]);
  const left = centerRoot(codec.codes[tile ? i - 1 : i]) - c,
    right = centerRoot(codec.codes[tile + 1 < TILES ? i + 1 : i]) - c;
  predictBands(codec.weights, left, right, bands, hidden);
  return 0.5 + 1.5 * Math.max(Math.abs(left), Math.abs(right));
}

/** Decode the packed shape, before the receiver's squared gain. Used both for
 * final energy calibration and to measure the emitted asset against the trace. */
export function shapeDecoder(codec: BounceCodec): (row: number, day: Float32Array) => void {
  const hidden = new Float64Array(4),
    bands = new Float64Array(3);
  return (row, day): void => {
    for (let t = 0; t < TILES; t++) {
      const scale = predict(codec, row, t, bands, hidden),
        code = codec.codes[row * TILES + t],
        c = centerRoot(code);
      for (let k = 0; k < 3; k++) {
        const q = code >> BAND_SHIFT[k],
          levels = k ? DETAIL : MID;
        bands[k] += (q & 1 ? -scale : scale) * levels[(q >> 1) & (levels.length - 1)];
      }
      const [m, p, q] = bands;
      day[4 * t] = Math.f16round(Math.max(0, c - m - p) ** 2);
      day[4 * t + 1] = Math.f16round(Math.max(0, c - m + p) ** 2);
      day[4 * t + 2] = Math.f16round(Math.max(0, c + m - q) ** 2);
      day[4 * t + 3] = Math.f16round(Math.max(0, c + m + q) ** 2);
    }
  };
}

function quantize(d: number, scale: number, levels: readonly number[], dead: number): number {
  const a = Math.abs(d);
  let q = 0;
  if (a > dead) while (q + 1 < levels.length && 2 * a > scale * (levels[q] + levels[q + 1])) q++;
  return d < 0 ? -q : q;
}
const folded = (q: number): number => (Math.abs(q) << 1) | Number(q < 0);

/** Refine the analysis filter's rounded latent locally, scoring actual irradiance,
 * not root-space distance. Then reassign innovations with both neighbours fixed. */
function encodeTile(
  codec: BounceCodec,
  row: number,
  tile: number,
  shape: Float32Array,
  bands: Float64Array,
  pred: Float64Array,
  hidden: Float64Array,
  lambda: number,
  radius: number
): number {
  const at = row * HOURS + 4 * tile,
    j = row * TILES + tile,
    base = codec.codes[j] & 63;
  const a = shape[at],
    b = shape[at + 1],
    c = shape[at + 2],
    d = shape[at + 3],
    aa = a * a,
    bb = b * b,
    cc = c * c,
    dd = d * d;
  haar(shape, at, bands);
  // A squared root is more sensitive to error at the brighter end of a pair.
  // Compensate for its quantized mean in proportion to those squared sensitivities.
  const tiltL = (bb - aa) / (aa + bb + 1e-12),
    tiltR = (dd - cc) / (cc + dd + 1e-12),
    left = centerRoot(codec.codes[tile ? j - 1 : j]),
    right = centerRoot(codec.codes[tile + 1 < TILES ? j + 1 : j]);
  let best = base,
    loss = Infinity;
  for (let n = 0; n <= 2 * radius; n++) {
    const nc = base + (n % 2 ? 1 : -1) * Math.ceil(n / 2);
    if (nc < 0 || nc > 63) continue;
    const center = centerRoot(nc),
      l = tile ? left - center : 0,
      r = tile + 1 < TILES ? right - center : 0,
      scale = 0.5 + 1.5 * Math.max(Math.abs(l), Math.abs(r)),
      dead = lambda / (0.35 + center);
    predictBands(codec.weights, l, r, pred, hidden);
    const mid = quantize(bands[0] - pred[0], scale, MID, dead);
    for (let k = Math.max(1 - MID.length, mid - 2); k <= Math.min(MID.length - 1, mid + 2); k++) {
      const m = pred[0] + Math.sign(k) * scale * MID[Math.abs(k)],
        lo = center - m,
        hi = center + m;
      const p = quantize(bands[1] - pred[1] + tiltL * ((a + b) * 0.5 - lo), scale, DETAIL, dead);
      const q = quantize(bands[2] - pred[2] + tiltR * ((c + d) * 0.5 - hi), scale, DETAIL, dead);
      const u = pred[1] + Math.sign(p) * scale * DETAIL[Math.abs(p)],
        v = pred[2] + Math.sign(q) * scale * DETAIL[Math.abs(q)];
      const error =
        (Math.max(0, lo - u) ** 2 - aa) ** 2 +
        (Math.max(0, lo + u) ** 2 - bb) ** 2 +
        (Math.max(0, hi - v) ** 2 - cc) ** 2 +
        (Math.max(0, hi + v) ** 2 - dd) ** 2 +
        (k === mid ? 0 : lambda ** 2);
      if (error < loss) {
        loss = error;
        best =
          nc |
          (folded(k) << BAND_SHIFT[0]) |
          (folded(p) << BAND_SHIFT[1]) |
          (folded(q) << BAND_SHIFT[2]);
      }
    }
    if (n === 0 && loss < 0.35 * lambda ** 2) break;
  }
  return best;
}

export function fitTransfer(curves: Float32Array, hours: Float32Array): BounceCodec {
  const n = curves.length / HOURS,
    shape = new Float32Array(curves.length),
    peaks = new Float32Array(n),
    active: number[] = [];
  for (let i = 0; i < n; i++) {
    const start = i * HOURS;
    let peak = 0;
    for (let j = start; j < start + HOURS; j++) peak = Math.max(peak, curves[j]);
    if (!peak) continue;
    active.push(i);
    peaks[i] = peak;
    for (let j = start; j < start + HOURS; j++) shape[j] = Math.sqrt(curves[j] / peak);
  }
  const { analysis, weights } = learnTransform(shape, active),
    codes = new Uint16Array(n * TILES),
    gain = new Float16Array(n),
    codec = { weights, codes, gain },
    decode = shapeDecoder(codec),
    day = new Float32Array(HOURS),
    dt = hours.map(
      (_, h): number => (hours[Math.min(HOURS - 1, h + 1)] - hours[Math.max(0, h - 1)]) / 2
    ),
    hidden = new Float64Array(4),
    pred = new Float64Array(3),
    target = new Float64Array(3);
  for (const i of active) {
    const row = i * HOURS;
    for (let t = 0; t < TILES; t++)
      codes[i * TILES + t] = encodeCenter(shape, row + 4 * t, analysis);
    // Spend the limited innovation budget earlier on bright days, without
    // abandoning the relative shape of dim receivers.
    const lambda = 0.012 / Math.min(2, Math.max(0.65, (peaks[i] / 0.035) ** 0.6));
    for (const radius of [4, 0]) {
      for (let t = 0; t < TILES; t++)
        codes[i * TILES + t] = encodeTile(codec, i, t, shape, target, pred, hidden, lambda, radius);
    }
    decode(i, day);
    let targetEnergy = 0,
      mass = 0;
    for (let h = 0; h < HOURS; h++) {
      targetEnergy += dt[h] * curves[row + h];
      mass += dt[h] * day[h];
    }
    gain[i] = Math.sqrt(targetEnergy / mass);
  }
  return codec;
}
