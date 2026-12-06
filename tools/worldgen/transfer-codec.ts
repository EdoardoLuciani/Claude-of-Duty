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
      day[4 * t] = Math.max(0, c - m - p) ** 2;
      day[4 * t + 1] = Math.max(0, c - m + p) ** 2;
      day[4 * t + 2] = Math.max(0, c + m - q) ** 2;
      day[4 * t + 3] = Math.max(0, c + m + q) ** 2;
    }
  };
}

export function fitTransfer(curves: Float32Array, hours: Float32Array): BounceCodec {
  const n = curves.length / HOURS,
    shape = new Float32Array(curves.length),
    active: number[] = [];
  for (let i = 0; i < n; i++) {
    const start = i * HOURS;
    let peak = 0;
    for (let j = start; j < start + HOURS; j++) peak = Math.max(peak, curves[j]);
    if (!peak) continue;
    active.push(i);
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
    for (let t = 0; t < TILES; t++) {
      const scale = predict(codec, i, t, pred, hidden),
        j = i * TILES + t;
      // Omit detail when its root error barely changes irradiance. Spend the
      // bits sooner near the bright part of this receiver's day.
      const dead = 0.012 / (0.35 + centerRoot(codes[j]));
      haar(shape, row + 4 * t, target);
      for (let k = 0; k < 3; k++) {
        const d = target[k] - pred[k],
          a = Math.abs(d);
        if (a <= dead) continue;
        const levels = k ? DETAIL : MID;
        let q = 0;
        while (q + 1 < levels.length && 2 * a > scale * (levels[q] + levels[q + 1])) q++;
        if (q) codes[j] |= ((q << 1) | Number(d < 0)) << BAND_SHIFT[k];
      }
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
