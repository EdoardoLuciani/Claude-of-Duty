import { Rng } from '../../src/core/rng.ts';
import { PATCH, PATCHES, WORDS, type BounceCodec } from '../../src/core/sky-transfer-format.ts';
import { HOURS } from '../../src/core/sky-transfer-grid.ts';

// A byte selects one four-knot vector. The encoder is the same hard decision
// during SGD and packing; there is no separate encoder to train or repair.
function nearest(x: Float32Array, i: number, book: Float32Array, start: number): number {
  const a = x[i],
    b = x[i + 1],
    c = x[i + 2],
    d = x[i + 3];
  let best = 0,
    loss = Infinity;
  for (let z = 0; z < WORDS; z++) {
    const o = start + z * PATCH;
    const error =
      (book[o] - a) ** 2 + (book[o + 1] - b) ** 2 + (book[o + 2] - c) ** 2 + (book[o + 3] - d) ** 2;
    if (error < loss) {
      loss = error;
      best = z;
    }
  }
  return best;
}

/** Concatenate the selected embeddings w into a day, normalize its integral,
 * then scale it to the measured energy. Fit the decoded shape by SGD on one
 * squared root-irradiance loss, giving dim and bright receivers equal weight. */
export function fitTransfer(curves: Float32Array, hours: Float32Array): BounceCodec {
  const n = curves.length / HOURS,
    rng = new Rng(172),
    shape = new Float32Array(curves.length),
    peak = new Float32Array(n),
    mass = new Float64Array(n),
    active: number[] = [],
    book = new Float32Array(HOURS * WORDS),
    table = new Float16Array(book.length),
    gain = new Float16Array(n),
    codes = new Uint8Array(n * PATCHES);
  // Trapezoidal clock quadrature; mean-one weights keep the step size in knot units.
  const dt = hours.map(
    (_, h): number =>
      (hours[Math.min(HOURS - 1, h + 1)] - hours[Math.max(0, h - 1)]) *
      ((0.5 * HOURS) / (hours[HOURS - 1] - hours[0]))
  );
  for (let i = 0; i < n; i++) {
    const start = i * HOURS;
    let max = 0;
    for (let h = 0; h < HOURS; h++) max = Math.max(max, curves[start + h]);
    if (!max) continue;
    peak[i] = max;
    active.push(i);
    for (let h = 0; h < HOURS; h++) {
      const y = curves[start + h] / max;
      shape[start + h] = Math.sqrt(y);
      mass[i] += dt[h] * y;
    }
  }
  for (let i = active.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    [active[i], active[j]] = [active[j], active[i]];
  }
  for (let p = 0; p < PATCHES; p++) {
    const start = p * PATCH * WORDS;
    // Silence, and a DC word closer than silence to *any* patch containing
    // the unit peak. Thus every lit day has a nonzero normalization denominator.
    book.fill(1 / PATCH, start + PATCH, start + 2 * PATCH);
    let z = 2;
    for (const i of active) {
      const j = i * HOURS + p * PATCH;
      if (!(shape[j] || shape[j + 1] || shape[j + 2] || shape[j + 3])) continue;
      book.set(shape.subarray(j, j + PATCH), start + z * PATCH);
      if (++z === WORDS) break;
    }
  }
  const visits = new Uint32Array(PATCHES * WORDS),
    selected = new Int32Array(PATCHES);
  function encode(i: number, train: boolean): void {
    const row = i * HOURS;
    let norm = 0,
      dot = 0;
    for (let p = 0; p < PATCHES; p++) {
      const h = p * PATCH,
        start = h * WORDS,
        z = nearest(shape, row + h, book, start);
      const o = (selected[p] = start + z * PATCH);
      codes[i * PATCHES + p] = z;
      for (let k = 0; k < PATCH; k++) {
        const w = book[o + k] * dt[h + k];
        norm += w * book[o + k];
        dot += w * shape[row + h + k];
      }
    }
    const scale = Math.sqrt(mass[i] / norm);
    if (!train) {
      // Fold energy normalization into the packed multiplier. Root gain also
      // preserves much dimmer receivers than storing peak irradiance as FP16.
      gain[i] = Math.sqrt(peak[i]) * scale;
      return;
    }
    // x = sqrt(trace / peak), decoded = s*w where s=||x||/||w||.
    // Backpropagating through s projects the gradient tangent to the sphere.
    const radial = dot / norm;
    for (let p = 0; p < PATCHES; p++) {
      const o = selected[p],
        h = p * PATCH;
      if (codes[i * PATCHES + p] < 2) continue;
      const rate = scale / Math.sqrt(++visits[o / PATCH]);
      for (let k = 0; k < PATCH; k++)
        book[o + k] = Math.max(
          0,
          book[o + k] + rate * dt[h + k] * (shape[row + h + k] - radial * book[o + k])
        );
    }
  }
  for (const i of active) encode(i, true);
  // Ranking words by brightness keeps each receiver's index sequence predictable
  // for gzip; it does not affect the decoder. Make the final assignments against the FP16 table we ship.
  for (let p = 0; p < PATCHES; p++) {
    const start = p * WORDS * PATCH,
      words = Array.from({ length: WORDS }, (_, z): number => z),
      sum = (z: number): number => {
        const j = start + z * PATCH;
        return book[j] + book[j + 1] + book[j + 2] + book[j + 3];
      };
    words.sort((a, b): number => sum(a) - sum(b));
    for (const [z, src] of words.entries())
      table.set(book.subarray(start + src * PATCH, start + (src + 1) * PATCH), start + z * PATCH);
  }
  book.set(table);
  for (const i of active) encode(i, false);
  return { table, gain, codes };
}
