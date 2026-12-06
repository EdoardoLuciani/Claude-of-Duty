import { HOURS } from '../lib/transfer-format.ts';

/** Right singular vectors of the centered curve matrix: cyclic symmetric Jacobi on XᵀX. */
function dominantVectors(gram: Float64Array, rank: number): Float64Array {
  const h = HOURS,
    v = new Float64Array(h * h);
  for (let i = 0; i < h; i++) v[i * h + i] = 1;
  for (let pass = 0; pass < 80; pass++) {
    let largest = 0;
    for (let p = 0; p < h; p++)
      for (let q = p + 1; q < h; q++) {
        const pq = gram[p * h + q];
        largest = Math.max(largest, Math.abs(pq));
        if (Math.abs(pq) < 1e-13) continue;
        const tau = (gram[q * h + q] - gram[p * h + p]) / (2 * pq),
          t = (tau < 0 ? -1 : 1) / (Math.abs(tau) + Math.hypot(1, tau)),
          c = 1 / Math.hypot(1, t),
          s = t * c;
        gram[p * h + p] -= t * pq;
        gram[q * h + q] += t * pq;
        gram[p * h + q] = gram[q * h + p] = 0;
        for (let j = 0; j < h; j++) {
          if (j !== p && j !== q) {
            const a = gram[p * h + j],
              b = gram[q * h + j];
            gram[p * h + j] = gram[j * h + p] = c * a - s * b;
            gram[q * h + j] = gram[j * h + q] = s * a + c * b;
          }
          const a = v[j * h + p],
            b = v[j * h + q];
          v[j * h + p] = c * a - s * b;
          v[j * h + q] = s * a + c * b;
        }
      }
    if (largest < 1e-12) break;
    if (pass === 79) throw new Error('sun clock SVD did not converge');
  }
  const order = Array.from({ length: h }, (_, j): number => j).sort(
    (a, b): number => gram[b * h + b] - gram[a * h + a]
  );
  const pc = new Float64Array(rank * h);
  for (let k = 0; k < rank; k++) for (let j = 0; j < h; j++) pc[k * h + j] = v[j * h + order[k]];
  return pc;
}
export function fitClock(
  curves: Float32Array,
  rank: number
): { codes: Float16Array; basis: Float16Array } {
  const h = HOURS,
    n = curves.length / h,
    mean = new Float64Array(h),
    gram = new Float64Array(h * h),
    gain = new Float32Array(n);
  let count = 0;
  for (let i = 0; i < n; i++) {
    const p = i * h;
    let max = 0;
    for (let j = 0; j < h; j++) max = Math.max(max, curves[p + j]);
    if (!Number.isFinite(max)) throw new Error(`nonfinite bounce at receiver ${i}`);
    gain[i] = max;
    if (max <= 1e-9) continue;
    count++;
    for (let j = 0; j < h; j++) mean[j] += curves[p + j] / max;
  }
  for (let j = 0; j < h; j++) mean[j] /= Math.max(1, count);
  const centered = new Float64Array(h);
  function center(i: number): void {
    const scale = gain[i] ? 1 / gain[i] : 0;
    for (let j = 0; j < h; j++) centered[j] = curves[i * h + j] * scale - mean[j];
  }
  for (let i = 0; i < n; i++) {
    if (gain[i] <= 1e-9) continue;
    center(i);
    for (let j = 0; j < h; j++) {
      const v = centered[j];
      for (let k = 0; k <= j; k++) gram[j * h + k] += v * centered[k];
    }
  }
  for (let j = 0; j < h; j++)
    for (let k = 0; k <= j; k++) gram[k * h + j] = gram[j * h + k] /= Math.max(1, count);
  const pc = dominantVectors(gram, rank),
    basis = new Float16Array(h * (rank + 1)),
    codes = new Float16Array(n * (rank + 1));
  for (let j = 0; j < h; j++) {
    basis[j * (rank + 1)] = mean[j];
    for (let k = 0; k < rank; k++) basis[j * (rank + 1) + 1 + k] = pc[k * h + j];
  }
  codes.set(gain);
  for (let i = 0; i < n; i++) {
    center(i);
    for (let k = 0; k < rank; k++) {
      let dot = 0;
      for (let j = 0; j < h; j++) dot += pc[k * h + j] * centered[j];
      codes[(k + 1) * n + i] = dot;
    }
  }
  return { codes, basis };
}
