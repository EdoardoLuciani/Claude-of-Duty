/** Symmetric covariance numerator XᵀX on the supplied training rows. */
function gram(X: Float32Array | Float64Array, d: number, ii?: readonly number[]): Float64Array {
  let a = new Float64Array(d * d);
  const count = ii?.length ?? X.length / d;
  for (let row = 0; row < count; row++) {
    const off = (ii ? ii[row] : row) * d;
    for (let k = 0; k < d; k++) {
      let v = X[off + k];
      for (let l = 0; l <= k; l++) a[k * d + l] += v * X[off + l];
    }
  }
  for (let k = 0; k < d; k++) for (let l = 0; l < k; l++) a[l * d + k] = a[k * d + l];
  return a;
}
/** Descending right singular vectors via fixed-order symmetric Jacobi sweeps. */
function eig(a: Float64Array, n: number): Float32Array {
  const V = new Float64Array(n * n);
  for (let i = 0; i < n; i++) V[i * n + i] = 1;
  for (let sweep = 0; sweep < 20; sweep++) {
    let max = 0;
    for (let p = 0; p < n; p++)
      for (let q = p + 1; q < n; q++) {
        const h = a[p * n + q];
        max = Math.max(max, Math.abs(h));
        if (Math.abs(h) < 1e-9) continue;
        let x = a[p * n + p],
          y = a[q * n + q],
          th = 0.5 * Math.atan2(2 * h, y - x),
          c = Math.cos(th),
          s = Math.sin(th);
        for (let i = 0; i < n; i++) {
          if (i !== p && i !== q) {
            let u = a[i * n + p],
              v = a[i * n + q];
            a[i * n + p] = a[p * n + i] = c * u - s * v;
            a[i * n + q] = a[q * n + i] = s * u + c * v;
          }
          let u = V[i * n + p],
            v = V[i * n + q];
          V[i * n + p] = c * u - s * v;
          V[i * n + q] = s * u + c * v;
        }
        a[p * n + p] = c * c * x + s * s * y - 2 * s * c * h;
        a[q * n + q] = s * s * x + c * c * y + 2 * s * c * h;
        a[p * n + q] = a[q * n + p] = 0;
      }
    if (max < 1e-9) break;
  }
  const ix = Array.from({ length: n }, (_, i): number => i).sort(
    (i, j): number => a[j * n + j] - a[i * n + i]
  );
  const out = new Float32Array(n * n);
  for (let k = 0; k < n; k++) for (let j = 0; j < n; j++) out[k * n + j] = V[j * n + ix[k]];
  return out;
}
/** Solve the positive-definite ridge normal equations for all output columns. */
function solve(a: Float64Array, y: Float64Array, d: number, n: number): void {
  for (let i = 0; i < d; i++) {
    const inv = 1 / a[i * d + i];
    for (let j = i + 1; j < d; j++) {
      const sc = inv * a[j * d + i];
      for (let l = i + 1; l < d; l++) a[j * d + l] -= sc * a[i * d + l];
      for (let l = 0; l < n; l++) y[j * n + l] -= sc * y[i * n + l];
    }
  }
  for (let i = d - 1; i >= 0; i--) {
    for (let j = i + 1; j < d; j++)
      for (let l = 0; l < n; l++) y[i * n + l] -= a[i * d + j] * y[j * n + l];
    for (let l = 0; l < n; l++) y[i * n + l] /= a[i * d + i];
  }
}
function dot(a: Float32Array, i: number, b: Float32Array, j: number, d: number): number {
  let v = 0;
  for (let k = 0; k < d; k++) v += a[i + k] * b[j + k];
  return v;
}
export { gram, eig, solve, dot };
