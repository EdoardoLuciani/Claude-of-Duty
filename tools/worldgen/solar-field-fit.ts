import {
  CHANNELS,
  CONTROLS,
  CORNERS,
  AMPLITUDE,
  solarPhase,
  fieldSites,
  GRID,
  HEAD,
  HIDDEN,
  INPUT,
  LAYER,
  NETWORK,
  spatialInput,
  STATIC,
  type FieldSites,
  type SolarField,
} from '../../src/core/solar-field.ts';
import type { TraceField } from './transfer-sample.ts';

/** Input-major affine matrices with the bias row last (same order in WGSL). */
function dense(
  w: Float16Array | Float32Array,
  at: number,
  x: Float32Array,
  y: Float32Array,
  relu: boolean
): void {
  const m = y.length;
  for (let j = 0; j < m; j++) y[j] = w[at + x.length * m + j];
  for (let k = 0; k < x.length; k++) {
    const v = x[k];
    for (let j = 0; j < m; j++) y[j] += v * w[at + j];
    at += m;
  }
  if (relu) for (let j = 0; j < m; j++) y[j] = Math.max(0, y[j]);
}

/** Backpropagate through an input-major affine layer. Its incoming derivative
 * already includes the activation. Accumulate the minibatch in g. */
function backward(
  w: Float32Array,
  g: Float32Array,
  at: number,
  x: Float32Array,
  dy: Float32Array,
  dx: Float32Array,
  first = 0
): void {
  const m = dy.length;
  for (let k = 0; k < x.length; k++) {
    let d = 0;
    const v = x[k];
    if (v !== 0 || k >= first)
      for (let j = 0; j < m; j++) {
        const delta = dy[j];
        g[at + j] += v * delta;
        d += w[at + j] * delta;
      }
    dx[k] = d;
    at += m;
  }
  for (let j = 0; j < m; j++) g[at + j] += dy[j];
}
export function fitSolarField(
  t: TraceField,
  hours: Float32Array,
  {
    rows = Uint32Array.from(t.keys, (_, i): number => i),
    times = Array.from(hours, (_, j): number => j),
    steps = 40000 * Math.max(2, Math.ceil(t.keys.length / 60000)),
    learnGrid = true,
  }: { rows?: Uint32Array; times?: number[]; steps?: number; learnGrid?: boolean } = {}
): SolarField {
  const s = fieldSites(t),
    n = t.keys.length,
    h = hours.length,
    rhs = new Float32Array(n * CONTROLS),
    diag = new Float32Array(CONTROLS),
    off = diag.slice();
  // Analytic time branch: two neighbouring hat functions in solar hour. Form
  // B'B and B'y using ONLY training times/receivers. Reuse them across SGD steps.
  for (const j of times) {
    const u = solarPhase(hours[j], hours),
      a = Math.min(Math.floor(u), CONTROLS - 2),
      b = u - a,
      v = 1 - b;
    diag[a] += v * v;
    diag[a + 1] += b * b;
    off[a] += v * b;
    for (const i of rows) {
      const y = (2 * Math.sqrt(t.curves[i * h + j])) / s.features[i * STATIC + AMPLITUDE];
      rhs[i * CONTROLS + a] += v * y;
      rhs[i * CONTROLS + a + 1] += b * y;
    }
  }
  // A weak first-difference prior selects a smooth continuation when a
  // nonuniform clock leaves adjacent temporal controls underdetermined.
  const smooth = 0.002;
  for (let j = 1; j < CONTROLS; j++) {
    diag[j - 1] += smooth;
    diag[j] += smooth;
    off[j - 1] -= smooth;
  }
  const w = new Float32Array(NETWORK),
    grid = new Float32Array(GRID),
    g = w.slice(),
    m = w.slice(),
    v = w.slice(),
    gg = grid.slice(),
    gm = grid.slice(),
    gv = grid.slice(),
    x = new Float32Array(INPUT),
    a = new Float32Array(HIDDEN),
    b = a.slice(),
    y = new Float32Array(CONTROLS),
    dx = x.slice(),
    da = a.slice(),
    db = b.slice(),
    dy = y.slice();
  let seed = 0x3748ac19;
  const random = (): number => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  };
  for (const [start, ni, no] of [
    [0, INPUT, HIDDEN],
    [LAYER, HIDDEN, HIDDEN],
    [HEAD, HIDDEN, CONTROLS],
  ])
    for (let k = 0; k < ni * no; k++) w[start + k] = (2 * random() - 1) * Math.sqrt(6 / ni);
  const batch = 64,
    seen = new Uint32Array(GRID / CHANNELS),
    touched = new Uint16Array(batch * CORNERS);
  for (let step = 1; step <= steps; step++) {
    let count = 0;
    for (let e = 0; e < batch; e++) {
      const i = rows[Math.floor(random() * rows.length)];
      spatialInput(s, i, grid, x);
      // Occasionally remove all fine-cell information. Coarser context and
      // the observed chart must still explain the response in unseen cells.
      const drop = random() < 0.125;
      if (drop) x.fill(0, STATIC, STATIC + CHANNELS);
      dense(w, 0, x, a, true);
      dense(w, LAYER, a, b, true);
      dense(w, HEAD, b, y, false);
      for (let j = 0; j < CONTROLS; j++)
        dy[j] =
          (diag[j] * y[j] +
            (j ? off[j - 1] * y[j - 1] : 0) +
            (j + 1 < CONTROLS ? off[j] * y[j + 1] : 0) -
            rhs[i * CONTROLS + j]) /
          (diag[j] || 1);
      backward(w, g, HEAD, b, dy, db);
      for (let j = 0; j < HIDDEN; j++) if (b[j] === 0) db[j] = 0;
      backward(w, g, LAYER, a, db, da);
      for (let j = 0; j < HIDDEN; j++) if (a[j] === 0) da[j] = 0;
      backward(w, g, 0, x, da, dx, STATIC);
      if (learnGrid)
        for (let c = drop ? 4 : 0; c < CORNERS; c++) {
          const j = i * CORNERS + c,
            weight = s.blend[j],
            vertex = s.index[j];
          if (!weight) continue;
          if (seen[vertex] !== step) {
            seen[vertex] = step;
            touched[count++] = vertex;
          }
          for (let k = 0; k < CHANNELS; k++)
            gg[vertex * CHANNELS + k] += weight * dx[STATIC + (c >> 2) * CHANNELS + k];
        }
    }
    // Adam on the shared network; sparse local moments advance only when a
    // lattice vertex is visited. Untouched space stays at the zero prior.
    const lr = 0.002 * (0.05 + 0.95 * (0.5 + 0.5 * Math.cos((Math.PI * step) / steps))),
      rate = (lr * Math.sqrt(1 - 0.999 ** step)) / (1 - 0.9 ** step);
    for (let k = 0; k < w.length; k++) {
      const grad = g[k] / batch;
      m[k] = 0.9 * m[k] + 0.1 * grad;
      v[k] = 0.999 * v[k] + 0.001 * grad * grad;
      w[k] -= (rate * m[k]) / (Math.sqrt(v[k]) + 1e-8);
      g[k] = 0;
    }
    for (let q = 0; q < count; q++)
      for (let c = 0; c < CHANNELS; c++) {
        const k = touched[q] * CHANNELS + c,
          grad = gg[k];
        gm[k] = 0.9 * gm[k] + 0.1 * grad;
        gv[k] = 0.99 * gv[k] + 0.01 * grad * grad;
        grid[k] -= (4 * lr * gm[k]) / (Math.sqrt(gv[k]) + 1e-8);
        gg[k] = 0;
      }
  }
  return { grid: new Float16Array(grid), network: new Float16Array(w) };
}
/** Reference the packed model and the half-float boundaries between GPU passes. */
export function fieldControls(
  model: SolarField,
  sites: FieldSites
): (i: number, out: Float32Array) => void {
  const x = new Float32Array(INPUT),
    a = new Float32Array(HIDDEN),
    b = a.slice(),
    w = Float32Array.from(model.network);
  return (i, out): void => {
    spatialInput(sites, i, model.grid, x);
    for (let j = 0; j < x.length; j++) x[j] = Math.f16round(x[j]);
    dense(w, 0, x, a, true);
    for (let j = 0; j < a.length; j++) a[j] = Math.f16round(a[j]);
    dense(w, LAYER, a, b, true);
    for (let j = 0; j < b.length; j++) b[j] = Math.f16round(b[j]);
    dense(w, HEAD, b, out, false);
    for (let j = 0; j < out.length; j++) out[j] = Math.f16round(out[j] * 0.5 * x[AMPLITUDE]);
  };
}
export function fieldResponse(controls: Float32Array, phase: number): number {
  if (phase < 0 || phase > CONTROLS - 1) return 0;
  const i = Math.min(CONTROLS - 2, Math.floor(phase));
  return Math.max(0, controls[i] + (phase - i) * (controls[i + 1] - controls[i])) ** 2;
}
