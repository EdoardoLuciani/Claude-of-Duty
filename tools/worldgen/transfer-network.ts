import { Rng } from '../../src/core/rng.ts';
import { BEND, centerRoot, SYNTHESIS_WEIGHTS, TILES } from '../../src/core/sky-transfer-bounce.ts';
import { HOURS } from '../../src/core/sky-transfer-grid.ts';

type Weights = Float64Array | Float16Array;

function mean4(x: Float32Array, i: number): number {
  return (x[i] + x[i + 1] + x[i + 2] + x[i + 3]) * 0.25;
}

// Bias-free analysis filter: learn separate positive and negative half-wave taps
// around the block mean. A flat signal gets no learned offset to its quantized centre.
export function encodeCenter(x: Float32Array, i: number, w: Float64Array): number {
  const m = mean4(x, i);
  let z = m;
  for (let k = 0; k < 4; k++) {
    const d = x[i + k] - m;
    z += w[d < 0 ? k + 4 : k] * d;
  }
  // Invert centerRoot with the rationalized quadratic root (stable near zero).
  z = Math.min(1, z);
  return Math.round((126 * z) / (1 + BEND + Math.sqrt((1 + BEND) ** 2 - 4 * BEND * z)));
}

// Two neighbouring latent differences → four ReLUs → three detail bands.
// The skip is the slope of a linear ramp; the network learns the departure from it.
export function predictBands(
  weights: Weights,
  left: number,
  right: number,
  bands: Float64Array,
  hidden: Float64Array
): void {
  const slope = (right - left) / 16;
  bands[0] = 2 * slope;
  bands[1] = bands[2] = slope;
  for (let j = 0; j < 4; j++) {
    const h = (hidden[j] = Math.max(0, weights[j] * left + weights[j + 4] * right));
    for (let k = 0; k < 3; k++) bands[k] += h * weights[8 + k * 4 + j];
  }
}

export function haar(x: Float32Array, i: number, out: Float64Array): void {
  const a = x[i],
    b = x[i + 1],
    c = x[i + 2],
    d = x[i + 3];
  out[0] = (c + d - a - b) * 0.25;
  out[1] = (b - a) * 0.5;
  out[2] = (d - c) * 0.5;
}

/** Jointly fit the analysis taps and nonlinear synthesis on the actual rounded
 * bottleneck (straight-through gradient). In Haar coordinates the squared root
 * reconstruction loss has diagonal weights 1, 1, 1/2, 1/2. The sparse detail
 * enhancement is assigned after training, against the shipped half weights. */
export function learnTransform(
  x: Float32Array,
  active: number[]
): { analysis: Float64Array; weights: Float16Array } {
  const rng = new Rng(414),
    params = new Float64Array(SYNTHESIS_WEIGHTS + 8),
    synthesis = params.subarray(0, SYNTHESIS_WEIGHTS),
    analysis = params.subarray(SYNTHESIS_WEIGHTS),
    grad = new Float64Array(params.length),
    m1 = grad.slice(),
    m2 = grad.slice(),
    hidden = new Float64Array(4),
    pred = new Float64Array(3),
    target = pred.slice(),
    dz = pred.slice(),
    z = pred.slice(),
    offsets = new Int32Array(3);
  for (let j = 0; j < synthesis.length; j++) synthesis[j] = rng.signed() * (j < 8 ? 0.5 : 0.1);
  const batch = 128,
    steps = Math.min(2048, Math.ceil((active.length * TILES) / batch));
  for (let t = 1; t <= steps; t++) {
    grad.fill(0);
    for (let sample = 0; sample < batch; sample++) {
      const row = active[rng.int(0, active.length - 1)] * HOURS,
        tile = rng.int(0, TILES - 1);
      for (let k = 0; k < 3; k++) {
        const i = (offsets[k] = row + 4 * Math.max(0, Math.min(TILES - 1, tile + k - 1)));
        z[k] = centerRoot(encodeCenter(x, i, analysis));
      }
      const left = z[0] - z[1],
        right = z[2] - z[1],
        i = offsets[1];
      predictBands(synthesis, left, right, pred, hidden);
      haar(x, i, target);
      for (let k = 0; k < 3; k++) pred[k] = (pred[k] - target[k]) * (k ? 0.5 : 1);
      const ds = (2 * pred[0] + pred[1] + pred[2]) / 16;
      let dl = -ds,
        dr = ds;
      for (let j = 0; j < 4; j++) {
        if (!hidden[j]) continue;
        let dh = 0;
        for (let k = 0; k < 3; k++) {
          const o = 8 + k * 4 + j;
          grad[o] += pred[k] * hidden[j];
          dh += pred[k] * synthesis[o];
        }
        grad[j] += dh * left;
        grad[j + 4] += dh * right;
        dl += dh * synthesis[j];
        dr += dh * synthesis[j + 4];
      }
      dz[0] = dl;
      dz[2] = dr;
      dz[1] = z[1] - mean4(x, i) - dl - dr;
      for (let k = 0; k < 3; k++) {
        const o = offsets[k],
          mean = mean4(x, o);
        for (let j = 0; j < 4; j++) {
          const d = x[o + j] - mean;
          grad[SYNTHESIS_WEIGHTS + (d < 0 ? 4 : 0) + j] += dz[k] * d;
        }
      }
    }
    const lr = (0.003 * (1 - (0.9 * t) / steps) * Math.sqrt(1 - 0.999 ** t)) / (1 - 0.9 ** t);
    for (let j = 0; j < params.length; j++) {
      const g = grad[j] / batch;
      m1[j] = 0.9 * m1[j] + 0.1 * g;
      m2[j] = 0.999 * m2[j] + 0.001 * g * g;
      params[j] -= (lr * m1[j]) / (Math.sqrt(m2[j]) + 1e-8);
      // Sum of absolute deviations <= 6*mean. Keep z positive on a lit tile.
      if (j >= SYNTHESIS_WEIGHTS) params[j] = Math.max(-0.125, Math.min(0.125, params[j]));
    }
  }
  return { analysis, weights: new Float16Array(synthesis) };
}
