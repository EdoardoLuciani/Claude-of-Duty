import { Rng } from '../../src/core/rng.ts';
import { HOURS, LOBES, coneWeight } from '../lib/transfer-constants.ts';
import {
  COORDS,
  CONTEXTS,
  GRID,
  GATES,
  FEATURES,
  projectClock,
  liftFeatures,
  type Network,
  type Codes,
} from '../lib/transfer-format.ts';
import { gram, eig, solve, dot } from './transfer-linear.ts';

const f32 = (length: number): Float32Array => new Float32Array(length),
  f64 = (length: number): Float64Array => new Float64Array(length);
const INT8_MAX = 127,
  HEADROOM = 4,
  SEED = 172,
  CENTER_PASSES = 12,
  SUBSPACE_PASSES = 3,
  CODE_SWEEPS = 6;
const clip = (v: number): number => Math.min(INT8_MAX, Math.max(-INT8_MAX, Math.round(v)));
interface Population {
  shape: Float32Array;
  peak: Float32Array;
  sky: Float32Array;
  rows: number;
}
function normalize(curves: Float32Array, cones: Uint8Array): Population {
  const rows = curves.length / HOURS,
    shape = f32(rows * HOURS),
    peak = f32(rows),
    sky = f32(rows);
  const weights = new Float16Array(cones.buffer, cones.byteOffset, cones.byteLength / 2);
  for (let i = 0; i < rows; i++) {
    let g = 0,
      sk = 0;
    for (let j = 0; j < HOURS; j++) g = Math.max(g, curves[i * HOURS + j]);
    for (let j = 0; j < LOBES; j++) sk += 0.1 * coneWeight(weights, i * LOBES + j);
    peak[i] = g;
    sky[i] = sk;
    for (let j = 0; j < HOURS; j++)
      shape[i * HOURS + j] = g ? Math.sqrt(curves[i * HOURS + j] / g) : 0;
  }
  return { shape, peak, sky, rows };
}
/** Fit the map's whole-day clock and encode each receiver against it. */
export function fitTransfer(
  curves: Float32Array,
  cones: Uint8Array,
  hours: Float32Array
): { network: Network; codes: Codes } {
  const { shape, peak, sky, rows } = normalize(curves, cones),
    trainingRows: number[] = [];
  // Keep the qualified shared-fit population: including this cohort regressed
  // Survival's clear tail. Every active receiver still gets its own fitted code.
  for (let i = 0; i < rows; i++) if (i % 17 !== 7 && peak[i] > 1e-9) trainingRows.push(i);
  if (trainingRows.length < CONTEXTS) throw new Error('insufficient active transfer training rows');
  const rng = new Rng(SEED);
  // Shuffle the fit population deterministically before choosing initial context centers.
  for (let i = 0; i < trainingRows.length; i++) {
    const j = i + Math.floor(rng.float() * (trainingRows.length - i));
    [trainingRows[i], trainingRows[j]] = [trainingRows[j], trainingRows[i]];
  }
  const mean = f32(HOURS);
  for (let j = 0; j < HOURS; j++)
    mean[j] = Math.f16round(
      trainingRows.reduce((v, i): number => v + shape[i * HOURS + j], 0) / trainingRows.length
    );
  for (let i = 0; i < rows; i++) for (let j = 0; j < HOURS; j++) shape[i * HOURS + j] -= mean[j];
  const grid = eig(gram(shape, HOURS, trainingRows), HOURS)
      .slice(0, GRID * HOURS)
      .map(Math.f16round),
    embedded = f32(rows * GRID);
  for (let i = 0; i < rows; i++)
    if (peak[i])
      for (let k = 0; k < GRID; k++)
        embedded[i * GRID + k] = dot(shape, i * HOURS, grid, k * HOURS, HOURS);
  const center = f32(CONTEXTS * GRID),
    assignment = new Uint8Array(rows),
    directions = f32(CONTEXTS * COORDS * GRID),
    unit = f32(CONTEXTS * COORDS),
    delta = f64(GRID),
    gateScale = f32(CONTEXTS * GATES),
    bias = f32(GATES),
    projected = f64(COORDS),
    activations = f64(FEATURES);
  for (let j = 0; j < GATES; j++)
    bias[j] = Math.f16round((j % 2 ? 1 : -1) * (0.3 + 0.5 * rng.float()));
  for (let c = 0; c < CONTEXTS; c++)
    center.set(embedded.subarray(trainingRows[c] * GRID, trainingRows[c] * GRID + GRID), c * GRID);
  function chooseContext(i: number, sub: boolean): number {
    let bestError = Infinity,
      bc = 0;
    for (let c = 0; c < CONTEXTS; c++) {
      let e = 0;
      for (let j = 0; j < GRID; j++) {
        const z = (delta[j] = embedded[i * GRID + j] - center[c * GRID + j]);
        e += z * z;
      }
      // The orthonormal directions remove at most e, so sum >= 0.009 e: skip contexts that cannot win.
      if (sub && (0.009 - 1e-4) * e >= bestError) continue;
      let sum = e;
      if (sub) {
        for (let k = 0; k < COORDS; k++) {
          let p = (c * COORDS + k) * GRID,
            z = 0;
          for (let j = 0; j < GRID; j++) z += delta[j] * directions[p + j];
          sum -= z * z;
        }
        sum += 0.009 * e;
      }
      if (sum < bestError) {
        bestError = sum;
        bc = c;
      }
    }
    return bc;
  }
  function updateCenters(): void {
    const ct = new Uint32Array(CONTEXTS),
      v = f64(CONTEXTS * GRID);
    for (let i of trainingRows) {
      let c = assignment[i];
      ct[c]++;
      for (let j = 0; j < GRID; j++) v[c * GRID + j] += embedded[i * GRID + j];
    }
    for (let c = 0; c < CONTEXTS; c++)
      if (ct[c]) for (let j = 0; j < GRID; j++) center[c * GRID + j] = v[c * GRID + j] / ct[c];
  }
  // Start with nearest centers, then reassign by residual to local subspaces.
  for (let it = 0; it < CENTER_PASSES; it++) {
    for (let i of trainingRows) assignment[i] = chooseContext(i, false);
    updateCenters();
  }
  for (let it = 0; it < SUBSPACE_PASSES; it++) {
    for (let c = 0; c < CONTEXTS; c++) {
      const a = trainingRows.filter((i): boolean => assignment[i] === c);
      let design = f32(a.length * GRID);
      for (let l = 0; l < a.length; l++)
        for (let j = 0; j < GRID; j++)
          design[l * GRID + j] = embedded[a[l] * GRID + j] - center[c * GRID + j];
      let gramian = gram(design, GRID);
      for (let j = 0; j < GRID; j++) gramian[j * GRID + j] += 0.3 / (1 + j / 16);
      directions.set(eig(gramian, GRID).subarray(0, COORDS * GRID), c * COORDS * GRID);
    }
    if (it + 1 < SUBSPACE_PASSES) {
      for (const i of trainingRows) assignment[i] = chooseContext(i, true);
      updateCenters();
    }
  }
  function project(i: number, c: number, out: Float64Array): void {
    for (let k = 0; k < COORDS; k++) {
      let v = 0,
        p = (c * COORDS + k) * GRID;
      for (let j = 0; j < GRID; j++)
        v += (embedded[i * GRID + j] - center[c * GRID + j]) * directions[p + j];
      out[k] = v;
    }
  }
  // Fit all lifted features in grid space. Bias the ridge solution toward the
  // local PCA skip; refine codes against the quantized, not the float, readout.
  const projection = new Int8Array(CONTEXTS * FEATURES * GRID),
    projectionScale = f32(CONTEXTS * FEATURES);
  for (let c = 0; c < CONTEXTS; c++) {
    const a = trainingRows.filter((i): boolean => assignment[i] === c),
      samples = f32(a.length * COORDS);
    for (let l = 0; l < a.length; l++) {
      project(a[l], c, projected);
      samples.set(projected, l * COORDS);
    }
    for (let k = 0; k < COORDS; k++) {
      let ar = a
        .map((_, l): number => Math.abs(samples[l * COORDS + k]))
        .sort((x, y): number => x - y);
      let v = ar[Math.floor(ar.length * 0.99)] ?? 0.01;
      if (k > 0 && k <= GATES) {
        const deviation = Math.max(
          0.025,
          Math.sqrt(ar.reduce((s, x): number => s + x * x, 0) / Math.max(1, a.length))
        );
        gateScale[c * GATES + k - 1] = Math.f16round(1 / deviation);
      }
      unit[c * COORDS + k] = Math.f16round(Math.max(0.0004, v / Math.floor(INT8_MAX / HEADROOM)));
    }
    const design = f32(a.length * FEATURES),
      rhs = f64(FEATURES * GRID);
    for (let l = 0; l < a.length; l++) {
      for (let k = 0; k < COORDS; k++) {
        let u = unit[c * COORDS + k];
        projected[k] = u * clip(samples[l * COORDS + k] / u);
      }
      activations.set(projected, 1);
      liftFeatures(activations, c, gateScale, bias);
      design.set(activations, l * FEATURES);
      for (let k = 0; k < FEATURES; k++)
        for (let j = 0; j < GRID; j++)
          rhs[k * GRID + j] += activations[k] * embedded[a[l] * GRID + j];
    }
    const gramian = gram(design, FEATURES);
    for (let k = 0; k < FEATURES; k++) {
      let ridge = k === 0 ? 0.01 : k <= COORDS ? 0.15 : 2;
      gramian[k * FEATURES + k] += ridge;
      for (let j = 0; j < GRID; j++)
        rhs[k * GRID + j] +=
          ridge *
          (k === 0
            ? center[c * GRID + j]
            : k <= COORDS
              ? directions[(c * COORDS + k - 1) * GRID + j]
              : 0);
    }
    solve(gramian, rhs, FEATURES, GRID);
    for (let k = 0; k < FEATURES; k++) {
      const sc = (projectionScale[c * FEATURES + k] = Math.f16round(
        Math.max(0.000001, ...rhs.slice(k * GRID, (k + 1) * GRID).map(Math.abs)) / INT8_MAX
      ));
      for (let j = 0; j < GRID; j++) {
        let id = (c * FEATURES + k) * GRID + j;
        projection[id] = clip(rhs[k * GRID + j] / sc);
      }
    }
  }

  const network: Network = {
    mean: new Float16Array(mean),
    grid: new Float16Array(grid),
    projection,
    projectionScale: new Float16Array(projectionScale),
    unit: new Float16Array(unit),
    gateScale: new Float16Array(gateScale),
    gateBias: new Float16Array(bias),
  };
  const readout = projectClock(network),
    clockWeight = Float32Array.from(hours, (h): number => (Math.abs(h - 12) > 5 ? 1.25 : 1));
  const coordinates = new Int8Array(rows * COORDS),
    exponent = new Int8Array(rows),
    context = new Uint8Array(rows),
    latent = f64(COORDS),
    prediction = f64(HOURS),
    baseWeight = f64(HOURS),
    w = f64(HOURS),
    target = f64(HOURS),
    change = f64(HOURS),
    q = new Int8Array(COORDS);
  // Reweighted coordinate descent over actual quantized codes. Alternate sweep
  // direction, accepting a rounded update only if it reduces the surrogate.
  for (let i = 0; i < rows; i++) {
    if (!Math.f16round(peak[i])) continue;
    const c = (context[i] = chooseContext(i, true));
    project(i, c, projected);
    let o = i * HOURS,
      ca = c * FEATURES * HOURS,
      mx = 0;
    for (let k = 0; k < COORDS; k++)
      mx = Math.max(mx, Math.abs(projected[k] / unit[c * COORDS + k]));
    let emin = Math.max(-2, Math.ceil(Math.log2(Math.max(0.0001, mx / (INT8_MAX - HEADROOM)))));
    let low = sky[i] / Math.max(0.0000001, peak[i]),
      extra = low < 0.05 ? -1 : low > 0.8 ? 1 : 0;
    for (let j = 0; j < HOURS; j++) {
      let y0 = curves[o + j],
        s = (target[j] = shape[o + j] + mean[j]);
      let deriv = 2 * Math.max(s, 0.012);
      let a = (deriv * peak[i]) / Math.max(0.0001, y0 + sky[i]);
      baseWeight[j] = clockWeight[j] * (0.5 + Math.min(3000, a * a));
    }
    const e = (exponent[i] = Math.max(emin, extra)),
      scl = 2 ** e;
    for (let k = 0; k < COORDS; k++) {
      let u = unit[c * COORDS + k] * scl;
      latent[k] = (q[k] = clip(projected[k] / u)) * u;
    }
    activations.set(latent, 1);
    liftFeatures(activations, c, gateScale, bias);
    prediction.set(mean);
    for (let l = 0; l < FEATURES; l++)
      for (let j = 0; j < HOURS; j++) prediction[j] += activations[l] * readout[ca + l * HOURS + j];
    for (let it = 0; it < CODE_SWEEPS; it++) {
      let rms = 0;
      for (let j = 0; j < HOURS; j++) rms += (target[j] - prediction[j]) ** 2 * baseWeight[j];
      rms = 0.005 + Math.sqrt(rms / HOURS);
      for (let j = 0; j < HOURS; j++)
        w[j] =
          baseWeight[j] *
          (1 +
            0.5 *
              Math.min(6, (Math.abs(prediction[j] - target[j]) * Math.sqrt(baseWeight[j])) / rms));
      for (let kk = 0; kk < COORDS; kk++) {
        let k = it & 1 ? COORDS - 1 - kk : kk,
          u = unit[c * COORDS + k] * scl;
        let h1 = k < GATES ? k : -1,
          h2 = k > 0 && k <= GATES ? k - 1 : -1;
        let t = h1 >= 0 ? Math.tanh(gateScale[c * GATES + h1] * latent[h1 + 1] + bias[h1]) : 0,
          zz = h2 >= 0 ? Math.tanh(gateScale[c * GATES + h2] * latent[k] + bias[h2]) : 0,
          d2 = h2 >= 0 ? latent[h2] * gateScale[c * GATES + h2] * (1 - zz * zz) : 0,
          num = 0,
          den = 0.000001;
        for (let j = 0; j < HOURS; j++) {
          let v =
            readout[ca + (1 + k) * HOURS + j] +
            (h1 >= 0 ? t * readout[ca + (1 + COORDS + h1) * HOURS + j] : 0) +
            (h2 >= 0 ? d2 * readout[ca + (1 + COORDS + h2) * HOURS + j] : 0);
          num += (target[j] - prediction[j]) * w[j] * v;
          den += w[j] * v * v;
        }
        let nq = clip((latent[k] + num / den) / u);
        if (nq === q[k]) continue;
        let x = nq * u,
          delta = x - latent[k],
          dh1 = t * delta,
          dh2 =
            h2 >= 0 ? latent[h2] * (Math.tanh(gateScale[c * GATES + h2] * x + bias[h2]) - zz) : 0,
          cc = 0;
        for (let j = 0; j < HOURS; j++) {
          let v = (change[j] =
            delta * readout[ca + (1 + k) * HOURS + j] +
            (h1 >= 0 ? dh1 * readout[ca + (1 + COORDS + h1) * HOURS + j] : 0) +
            (h2 >= 0 ? dh2 * readout[ca + (1 + COORDS + h2) * HOURS + j] : 0));
          cc += v * (v + 2 * (prediction[j] - target[j])) * w[j];
        }
        if (cc < 0) {
          latent[k] = x;
          q[k] = nq;
          for (let j = 0; j < HOURS; j++) prediction[j] += change[j];
        }
      }
    }
    for (let k = 0; k < COORDS; k++) coordinates[k * rows + i] = q[k];
  }

  return {
    network,
    codes: { gain: new Float16Array(peak), context, exponent, coordinates },
  };
}
