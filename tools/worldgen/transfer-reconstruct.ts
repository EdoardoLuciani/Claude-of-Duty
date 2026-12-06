import { SCATTER_BINS, SCATTER_BYTES, LOBES, HOURS } from '../../src/core/sky-transfer-grid.ts';
import type { TraceField } from './transfer-sample.ts';

/** Reduce sampling variance in the reflected terms. Use symmetric, same-sheet
 * observations only: the mean of a pair reproduces a linear gradient exactly.
 * Direct visibility is never filtered. Stop the fit at contacts, changes of
 * normal/depth, or large steps in transport, rather than blurring the chart. */
export function poolReflections(
  field: TraceField,
  radiusSq: Float32Array,
  frames: Float32Array
): void {
  const { keys, depth, support, surface, sky, scatter, curves } = field,
    n = keys.length,
    index = new Map<number, number>();
  const reflected = new Float32Array(n * SCATTER_BINS),
    flux = new Float32Array(n),
    areas = new Float32Array(n),
    half = new Float16Array(sky.buffer),
    packed = new DataView(scatter.buffer, scatter.byteOffset, scatter.byteLength);
  for (let i = 0; i < n; i++) {
    index.set(keys[i], i);
    const o = i * SCATTER_BYTES,
      peak = packed.getFloat16(o + SCATTER_BYTES - 2, true);
    for (let j = 0; j < SCATTER_BINS; j++) {
      const q = ((scatter[o + (j >> 1)] >> ((j & 1) * 4)) & 15) / 15;
      flux[i] += reflected[i * SCATTER_BINS + j] = q * q * peak;
    }
    for (let k = 0; k < LOBES; k++) areas[i] += half[(i * LOBES + k) * 3 + 2];
  }
  const original = curves.slice(),
    neighbors = new Int32Array(12),
    weights = new Float64Array(12),
    terms = new Float64Array(SCATTER_BINS);
  for (let i = 0; i < n; i++) {
    // Well-exposed sites have a well-sampled direct term. Pool the harder,
    // reflected-only estimates where sparse escapes make variance visible.
    if (areas[i] > 0.12) continue;
    const key = keys[i],
      o = i * 6;
    let count = 0;
    for (const [u, v] of offsets) {
      const d = (u << 10) + v,
        a = index.get(key - d),
        b = index.get(key + d);
      if (
        a === undefined ||
        b === undefined ||
        !compatible(i, a, -u, -v) ||
        !compatible(i, b, u, v)
      )
        continue;
      const r2 = (u * u + v * v) / 16,
        reach = Math.min(radiusSq[i], radiusSq[a], radiusSq[b]);
      const w = Math.min(1, reach / (0.36 * r2));
      if (w <= 0.04) continue;
      // Opposite observations must be on the same local tangent plane, also for
      // plaster which is deliberately not exactly axis aligned.
      let valid = true;
      for (const j of [a, b]) {
        const h = j * 6;
        if (
          Math.abs(
            (frames[h] - frames[o]) * frames[o + 3] +
              (frames[h + 1] - frames[o + 1]) * frames[o + 4] +
              (frames[h + 2] - frames[o + 2]) * frames[o + 5]
          ) > 0.025 ||
          frames[h + 3] * frames[o + 3] +
            frames[h + 4] * frames[o + 4] +
            frames[h + 5] * frames[o + 5] <
            0.995
        )
          valid = false;
      }
      if (valid) {
        neighbors[count] = a;
        neighbors[count + 1] = b;
        weights[count] = weights[count + 1] = w;
        count += 2;
      }
    }
    if (!count) continue;
    for (let k = 0; k < HOURS; k++) {
      const center = original[i * HOURS + k];
      let sum = center,
        mass = 1;
      for (let j = 0; j < count; j += 2) {
        const a = original[neighbors[j] * HOURS + k],
          b = original[neighbors[j + 1] * HOURS + k];
        const w = weights[j] * agreement(center, a, b);
        sum += (a + b) * w;
        mass += 2 * w;
      }
      curves[i * HOURS + k] = sum / mass;
    }
    let mass = 1;
    for (let k = 0; k < SCATTER_BINS; k++) terms[k] = reflected[i * SCATTER_BINS + k];
    for (let j = 0; j < count; j += 2) {
      const a = neighbors[j],
        b = neighbors[j + 1],
        w = weights[j] * agreement(flux[i], flux[a], flux[b]);
      mass += 2 * w;
      for (let k = 0; k < SCATTER_BINS; k++)
        terms[k] += w * (reflected[a * SCATTER_BINS + k] + reflected[b * SCATTER_BINS + k]);
    }
    const peak = Math.max(...terms),
      off = i * SCATTER_BYTES;
    packed.setFloat16(off + SCATTER_BYTES - 2, peak / mass, true);
    for (let k = 0; k < SCATTER_BINS; k += 2) {
      const q = (j: number): number => (peak ? Math.round(15 * Math.sqrt(terms[j] / peak)) : 0);
      scatter[off + (k >> 1)] = q(k) | (q(k + 1) << 4);
    }
  }
  function compatible(i: number, j: number, u: number, v: number): boolean {
    if (
      keys[i] >>> 20 !== keys[j] >>> 20 ||
      surface[i] !== surface[j] ||
      Math.abs(depth[i] - depth[j]) > 8192
    )
      return false;
    return reaches(support[i], u, v) && reaches(support[j], -u, -v);
  }
}
const offsets = [
  [1, 1],
  [1, -1],
  [2, 0],
  [0, 2],
  [2, 2],
  [2, -2],
];
function reaches(s: number, u: number, v: number): boolean {
  return (
    ((s >>> (u < 0 ? 0 : 4)) & 15) >= Math.abs(u) * 3.5 &&
    ((s >>> (v < 0 ? 8 : 12)) & 15) >= Math.abs(v) * 3.5
  );
}
function agreement(c: number, a: number, b: number): number {
  const diff = Math.max(Math.abs(c - a), Math.abs(c - b)),
    scale = Math.max(c, (a + b) / 2, 1e-12);
  const t = Math.min(1, diff / scale);
  return (1 - t * t) ** 4;
}
