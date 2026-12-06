import { HOURS, LOBES } from '../lib/transfer-chart.ts';
import {
  COORDS,
  CONTEXTS,
  GRID,
  GATES,
  FEATURES,
  projectClock,
  type Network,
  type Codes,
  type SkyConfig,
} from '../lib/transfer-format.ts';
import { gram, eig, solve, dot } from './transfer-linear.ts';

const f32 = (length: number): Float32Array => new Float32Array(length),
  f64 = (length: number): Float64Array => new Float64Array(length);
const clip = (v: number): number => Math.min(127, Math.max(-127, Math.round(v)));
interface Population {
  shape: Float32Array;
  peak: Float32Array;
  gain: Float16Array;
  sky: Float32Array;
  rows: number;
}
function normalize(curves: Float32Array, cones: Uint8Array): Population {
  const rows = curves.length / HOURS,
    shape = f32(rows * HOURS),
    peak = f32(rows),
    gain = new Float16Array(rows),
    sky = f32(rows);
  if (cones.length !== rows * 6 * LOBES) throw new Error('trace dimensions disagree');
  const weights = new Float16Array(cones.buffer, cones.byteOffset, cones.byteLength / 2);
  for (let i = 0; i < rows; i++) {
    let g = 0,
      sk = 0;
    for (let j = 0; j < HOURS; j++) g = Math.max(g, curves[i * HOURS + j]);
    if (!Number.isFinite(g)) throw new Error('nonfinite traced bounce');
    for (let j = 0; j < LOBES; j++) sk += 0.1 * weights[(i * LOBES + j) * 3 + 2];
    peak[i] = g;
    gain[i] = g;
    sky[i] = sk;
    for (let j = 0; j < HOURS; j++)
      shape[i * HOURS + j] = g ? Math.sqrt(curves[i * HOURS + j] / g) : 0;
  }
  return { shape, peak, gain, sky, rows };
}
export interface FittedClock {
  network: Network;
  codes: Codes;
  encode(curves: Float32Array, sky: Uint8Array): Codes;
}
/** Train one whole-day coordinate space. Assignment and codes may use a fresh row's
 * knots, but held rows never enter the shared covariance, contexts or ridge fit. */
export function fitTransfer(
  curves: Float32Array,
  cones: Uint8Array,
  hours: Float32Array,
  rate: SkyConfig['rate']
): FittedClock {
  const population = normalize(curves, cones),
    { shape, peak, rows } = population,
    fit: number[] = [];
  for (let i = 0; i < rows; i++) if (i % 17 !== 7 && peak[i] > 1e-9) fit.push(i);
  if (fit.length < CONTEXTS) throw new Error('insufficient active transfer training rows');
  let seed = 172;
  function rand(): number {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  }
  // Fit the shared square-root clock grid from a fixed-order shuffled sample.
  for (let i = 0; i < fit.length; i++) {
    let j = i + Math.floor(rand() * (fit.length - i));
    [fit[i], fit[j]] = [fit[j], fit[i]];
  }
  const trainingRows = fit.slice(0, Math.min(24000, fit.length)),
    mean = f32(HOURS);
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
    for (let k = 0; k < GRID; k++)
      embedded[i * GRID + k] = dot(shape, i * HOURS, grid, k * HOURS, HOURS);
  const center = f32(CONTEXTS * GRID),
    assignment = new Uint8Array(rows),
    directions = f32(CONTEXTS * COORDS * GRID),
    unit = f32(CONTEXTS * COORDS),
    deviation = f32(CONTEXTS * COORDS),
    gateScale = f32(CONTEXTS * GATES),
    bias = f32(GATES),
    projected = f64(COORDS),
    activations = f64(FEATURES);
  for (let j = 0; j < GATES; j++) bias[j] = Math.f16round((j % 2 ? 1 : -1) * (0.3 + 0.5 * rand()));
  for (let c = 0; c < CONTEXTS; c++)
    center.set(embedded.subarray(trainingRows[c] * GRID, trainingRows[c] * GRID + GRID), c * GRID);
  function chooseContext(features: Float32Array, i: number, sub: boolean): number {
    let bestError = Infinity,
      bc = 0;
    for (let c = 0; c < CONTEXTS; c++) {
      let e = 0;
      for (let j = 0; j < GRID; j++) {
        let z = features[i * GRID + j] - center[c * GRID + j];
        e += z * z;
      }
      let sum = e;
      if (sub) {
        for (let k = 0; k < COORDS; k++) {
          let p = (c * COORDS + k) * GRID,
            z = 0;
          for (let j = 0; j < GRID; j++)
            z += (features[i * GRID + j] - center[c * GRID + j]) * directions[p + j];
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
  for (let it = 0; it < 12; it++) {
    for (let i of trainingRows) assignment[i] = chooseContext(embedded, i, false);
    updateCenters();
  }
  for (let it = 0; it < 3; it++) {
    updateCenters();
    for (let c = 0; c < CONTEXTS; c++) {
      const a = trainingRows.filter((i): boolean => assignment[i] === c);
      let design = f32(a.length * GRID);
      for (let l = 0; l < a.length; l++)
        for (let j = 0; j < GRID; j++)
          design[l * GRID + j] = embedded[a[l] * GRID + j] - center[c * GRID + j];
      let gramian = gram(
        design,
        GRID,
        a.map((_, l): number => l)
      );
      for (let j = 0; j < GRID; j++) gramian[j * GRID + j] += 0.3 / (1 + j / 16);
      directions.set(eig(gramian, GRID).subarray(0, COORDS * GRID), c * COORDS * GRID);
    }
    if (it < 2) for (let i of trainingRows) assignment[i] = chooseContext(embedded, i, true);
  }
  function project(features: Float32Array, i: number, c: number, out: Float64Array): void {
    for (let k = 0; k < COORDS; k++) {
      let v = 0,
        p = (c * COORDS + k) * GRID;
      for (let j = 0; j < GRID; j++)
        v += (features[i * GRID + j] - center[c * GRID + j]) * directions[p + j];
      out[k] = v;
    }
  }
  function lift(c: number, z: Float64Array, x: Float64Array): void {
    x[0] = 1;
    for (let k = 0; k < COORDS; k++) x[1 + k] = z[k];
    for (let k = 0; k < GATES; k++)
      x[1 + COORDS + k] =
        z[k % COORDS] * Math.tanh(gateScale[c * GATES + k] * z[(k + 1) % COORDS] + bias[k]);
  }
  // Fit all lifted features in grid space. Bias the ridge solution toward the
  // local PCA skip; refine codes against the quantized, not the float, readout.
  const projection = new Int8Array(CONTEXTS * FEATURES * GRID),
    projectionScale = f32(CONTEXTS * FEATURES);
  for (let c = 0; c < CONTEXTS; c++) {
    const a = trainingRows.filter((i): boolean => assignment[i] === c),
      samples = f32(a.length * COORDS);
    for (let l = 0; l < a.length; l++) {
      project(embedded, a[l], c, projected);
      samples.set(projected, l * COORDS);
    }
    for (let k = 0; k < COORDS; k++) {
      let ar = a
        .map((_, l): number => Math.abs(samples[l * COORDS + k]))
        .sort((x, y): number => x - y);
      let v = ar[Math.floor(ar.length * 0.99)] ?? 0.01;
      deviation[c * COORDS + k] = Math.max(
        0.025,
        Math.sqrt(ar.reduce((s, x): number => s + x * x, 0) / Math.max(1, a.length))
      );
      unit[c * COORDS + k] = Math.f16round(Math.max(0.0004, v / 31));
    }
    for (let k = 0; k < GATES; k++)
      gateScale[c * GATES + k] = Math.f16round(1 / deviation[c * COORDS + ((k + 1) % COORDS)]);
    const design = f32(a.length * FEATURES),
      rhs = f64(FEATURES * GRID);
    for (let l = 0; l < a.length; l++) {
      for (let k = 0; k < COORDS; k++) {
        let u = unit[c * COORDS + k];
        projected[k] = u * clip(samples[l * COORDS + k] / u);
      }
      lift(c, projected, activations);
      design.set(activations, l * FEATURES);
      for (let k = 0; k < FEATURES; k++)
        for (let j = 0; j < GRID; j++)
          rhs[k * GRID + j] += activations[k] * embedded[a[l] * GRID + j];
    }
    const gramian = gram(
      design,
      FEATURES,
      a.map((_, l): number => l)
    );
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
        Math.max(0.000001, ...rhs.slice(k * GRID, (k + 1) * GRID).map(Math.abs)) / 127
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
  function encodePopulation(
    curves: Float32Array,
    { shape, peak, rows, sky, gain }: Population,
    embedded: Float32Array
  ): Codes {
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
    function encodeRow(i: number): void {
      if (!gain[i]) return;
      const c = (context[i] = chooseContext(embedded, i, true));
      project(embedded, i, c, projected);
      let o = i * HOURS,
        ca = c * FEATURES * HOURS,
        mx = 0;
      for (let k = 0; k < COORDS; k++)
        mx = Math.max(mx, Math.abs(projected[k] / unit[c * COORDS + k]));
      let emin = Math.max(-2, Math.ceil(Math.log2(Math.max(0.0001, mx / 123))));
      let low = sky[i] / Math.max(0.0000001, peak[i]),
        extra = low < 0.05 ? -1 : low > 0.8 ? 1 : 0;
      for (let j = 0; j < HOURS; j++) {
        let y0 = curves[o + j],
          s = (target[j] = shape[o + j] + mean[j]);
        let deriv = 2 * Math.max(s, 0.012);
        let a = (deriv * peak[i]) / Math.max(0.0001, y0 + sky[i]);
        baseWeight[j] = clockWeight[j] * (0.5 + Math.min(3000, a * a));
      }
      const e = (exponent[i] = Math.max(emin, rate + extra)),
        scl = 2 ** e;
      for (let k = 0; k < COORDS; k++) {
        let u = unit[c * COORDS + k] * scl;
        latent[k] = (q[k] = clip(projected[k] / u)) * u;
      }
      lift(c, latent, activations);
      prediction.set(mean);
      for (let l = 0; l < FEATURES; l++)
        for (let j = 0; j < HOURS; j++)
          prediction[j] += activations[l] * readout[ca + l * HOURS + j];
      for (let it = 0; it < 6; it++) {
        let rms = 0;
        for (let j = 0; j < HOURS; j++) rms += (target[j] - prediction[j]) ** 2 * baseWeight[j];
        rms = 0.005 + Math.sqrt(rms / HOURS);
        for (let j = 0; j < HOURS; j++)
          w[j] =
            baseWeight[j] *
            (1 +
              0.5 *
                Math.min(
                  6,
                  (Math.abs(prediction[j] - target[j]) * Math.sqrt(baseWeight[j])) / rms
                ));
        for (let kk = 0; kk < COORDS; kk++) {
          let k = it & 1 ? COORDS - 1 - kk : kk,
            u = unit[c * COORDS + k] * scl;
          let h1 = k < GATES ? k : -1,
            h2 = (k - 1 + COORDS) % COORDS;
          h2 = h2 < GATES ? h2 : -1;
          let t =
              h1 >= 0
                ? Math.tanh(gateScale[c * GATES + h1] * latent[(h1 + 1) % COORDS] + bias[h1])
                : 0,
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

    for (let i = 0; i < rows; i++) encodeRow(i);
    return { gain, context, exponent, coordinates };
  }
  return {
    network,
    codes: encodePopulation(curves, population, embedded),
    encode(fresh, cones): Codes {
      const p = normalize(fresh, cones),
        x = f32(p.rows * GRID);
      for (let i = 0; i < p.rows; i++) {
        for (let j = 0; j < HOURS; j++) p.shape[i * HOURS + j] -= mean[j];
        for (let k = 0; k < GRID; k++)
          x[i * GRID + k] = dot(p.shape, i * HOURS, grid, k * HOURS, HOURS);
      }
      return encodePopulation(fresh, p, x);
    },
  };
}
