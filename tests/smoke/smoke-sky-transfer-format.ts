import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { isRecord } from '../../src/core/guards.ts';
import { PATCH, WORDS, PATCHES, type BounceCodec } from '../../src/core/sky-transfer-format.ts';
import {
  SCATTER_BINS,
  SCATTER_BYTES,
  LOBES,
  decodeScatter,
  encodeOct,
  encodeScatter,
} from '../../src/core/sky-transfer-grid.ts';
import { chartKey, HOURS } from '../../src/core/sky-transfer-grid.ts';
import { CONTROLS, fieldSites, solarPhase } from '../../src/core/solar-field.ts';
import { parseWorldManifest } from '../../tools/lib/model-metadata-parse.ts';
import {
  transferInputs,
  validateTransfer,
  writeTransfer,
} from '../../tools/lib/transfer-format.ts';
import {
  fieldControls,
  fieldResponse,
  fitSolarField,
} from '../../tools/worldgen/solar-field-fit.ts';
import { fitTransfer } from '../../tools/worldgen/transfer-codec.ts';

const root = resolve(import.meta.dirname, '../..');
const directory = join(root, 'public/models/world/training');
const manifest: unknown = JSON.parse(readFileSync(join(directory, 'level.json'), 'utf8'));
assert(isRecord(manifest) && isRecord(manifest.assets) && typeof manifest.assets.sky === 'string');
const meta = parseWorldManifest(manifest);
const expected = transferInputs(
  root,
  meta.assets.collision,
  meta.transform,
  manifest.skyConfigHash
);
const bytes = gunzipSync(readFileSync(join(directory, manifest.assets.sky)));
const t = validateTransfer(bytes, expected);
assert.deepEqual(writeTransfer(t), bytes, 'sided charts and clock payload round-trip');
assert.throws((): unknown => validateTransfer(bytes.subarray(0, -1), expected), /dimensions/);

// Reference clock resolve: unit key, no sky radiance or key color.
function knot(t: BounceCodec, row: number, h: number): number {
  const tile = Math.floor(h / PATCH),
    z = t.codes[row * PATCHES + tile];
  return (t.gain[row] * t.table[(tile * WORDS + z) * PATCH + (h % PATCH)]) ** 2;
}
const controls = new Float32Array(CONTROLS),
  condition = 'network' in t && fieldControls(t, fieldSites(t));
function decodeBounce(node: number, hour: number): number {
  const { hours } = t;
  if ('network' in t) {
    assert(condition);
    condition(node, controls);
    return fieldResponse(controls, solarPhase(hour, hours));
  }
  if (hour < hours[0] || hour > hours[HOURS - 1] || !t.gain[node]) return 0;
  const j = Math.max(
      1,
      hours.findIndex((v): boolean => v >= hour)
    ),
    L = hours[j] - hours[j - 1],
    u = (hour - hours[j - 1]) / L,
    b = knot(t, node, j - 1),
    d = knot(t, node, j) - b;
  if (j === 1 || j === HOURS - 1) return b + u * d;
  const left = hours[j - 1] - hours[j - 2],
    right = hours[j + 1] - hours[j];
  function slope(x: number, y: number, a: number, b: number): number {
    if (x * y <= 0) return 0;
    const w1 = 2 * b + a,
      w2 = b + 2 * a;
    return ((w1 + w2) * x * y) / (w1 * y + w2 * x);
  }
  const m0 = slope((b - knot(t, node, j - 2)) / left, d / L, left, L),
    m1 = slope(d / L, (knot(t, node, j + 1) - (b + d)) / right, L, right);
  return Math.max(0, b + d * u * u * (3 - 2 * u) + L * u * (1 - u) * ((1 - u) * m0 - u * m1));
}

// Both faces of the pitched canopy at (1,9) occupy one depth layer. An unsigned
// centre sample cannot represent both the lit ceiling and the dark roof.
const top = t.keys.indexOf(
  chartKey(2, 4 - t.origin[1], 4 * (1 - t.origin[0]), 4 * (9 - t.origin[2]))
);
const bottom = t.keys.indexOf(
  chartKey(3, 4 - t.origin[1], 4 * (1 - t.origin[0]), 4 * (9 - t.origin[2]))
);
assert(top >= 0 && bottom >= 0);
// A uniform unit sky still illuminates the underside through the apron, even
// with the solar beam extinguished. Integrate the actual packed coefficients.
const view = new DataView(t.scatter.buffer);
let reflected = 0;
for (let k = 0; k < SCATTER_BINS; k++) reflected += decodeScatter(view, bottom, k);
assert(
  reflected > 0.1 && reflected < Math.PI,
  'down-facing receiver has reflected sky, not a constant floor'
);
assert(Math.abs((t.depth[top] - t.depth[bottom]) / 32767 - 0.11045) < 0.001);
assert(
  Math.abs(4.32419 * decodeBounce(bottom, 12) - 0.381021) < 0.06,
  'lit ceiling sees the training apron'
);
assert(
  Math.abs(4.32419 * decodeBounce(top, 12) - 0.0004465) < 0.0002,
  'roof cannot gather through the canopy'
);
for (const j of [1, 60, HOURS - 1]) {
  const a = t.hours[j - 1],
    b = t.hours[j],
    lo = decodeBounce(bottom, a),
    hi = decodeBounce(bottom, b),
    mid = decodeBounce(bottom, (a + b) / 2);
  assert(mid >= Math.min(lo, hi) - 1e-10 && mid <= Math.max(lo, hi) + 1e-10, 'no overshoot');
  if (j !== 60 && !condition) assert(Math.abs(mid - (lo + hi) / 2) < 1e-9, 'linear end interval');
}
assert.equal(decodeBounce(bottom, 0), 0);
// Exercise fitting/packing without tracing or a map-scale training pass.
const count = 2 * WORDS,
  curves = Float32Array.from({ length: count * HOURS }, (_, i): number => {
    const row = Math.floor(i / HOURS),
      h = i % HOURS;
    if (!row) return 0;
    if (row === 1) return h === 37 ? 1e-9 : 0;
    return (row % 2 ? 1e-8 : 0.3) * (0.5 + 0.5 * Math.sin(h * 0.03 + row * 0.2)) ** 2;
  });
const fit = fitTransfer(curves, t.hours);
let error = 0,
  signal = 0;
for (let row = 0; row < count; row++) {
  let target = 0,
    decoded = 0;
  for (let h = 0; h < HOURS; h++) {
    const dt = (t.hours[Math.min(HOURS - 1, h + 1)] - t.hours[Math.max(0, h - 1)]) / 2,
      x = curves[row * HOURS + h],
      y = knot(fit, row, h);
    target += dt * x;
    decoded += dt * y;
    error += (x - y) ** 2;
    signal += x * x;
  }
  assert(
    Math.abs(decoded - target) <= 0.002 * target,
    'packed clock preserves daily energy, including darkness'
  );
}
assert(Math.sqrt(error / signal) < 0.01, 'reconstruct the shape, not just its integral');

// Learn a small sided field. Omit entire positions AND hours. Neither the
// preprocessing nor sparse grid updates may consume those solar targets.
const n = 64,
  chart = {
    keys: new Uint32Array(n),
    clips: new Uint32Array(),
    depth: new Int16Array(n),
    normals: new Uint8Array(2 * n),
    surface: new Uint8Array(n),
    support: new Uint16Array(n).fill(65535),
    sky: new Uint8Array(n * 6 * LOBES),
    scatter: new Uint8Array(n * SCATTER_BYTES),
    curves: new Float32Array(n * HOURS),
  };
const trainRows = Uint32Array.from(chart.keys, (_, i): number => i).filter(
    (i): boolean => (i >> 1) % 4 !== 1
  ),
  trainTimes = Array.from(t.hours, (_, j): number => j).filter((j): boolean => j % 4 !== 2),
  scatter = new DataView(chart.scatter.buffer);
for (let i = 0; i < n; i++) {
  const x = i >> 1,
    up = i % 2 === 0,
    oct = encodeOct(0, up ? 1 : -1, 0);
  chart.keys[i] = chartKey(up ? 2 : 3, 0, 4 * x, 0);
  chart.normals[i] = oct & 255;
  chart.normals[n + i] = oct >> 8;
  encodeScatter(scatter, i, new Float64Array(SCATTER_BINS).fill(up ? 0.001 : 0.02));
  for (let j = 0; j < HOURS; j++) {
    const phase = solarPhase(t.hours[j], t.hours) / (CONTROLS - 1);
    chart.curves[i * HOURS + j] =
      ((up ? 0.035 : 0.22) + 0.002 * x) ** 2 * (0.1 + Math.sin(Math.PI * phase)) ** 2;
  }
}
const options = { rows: trainRows, times: trainTimes, steps: 1200 };
const model = fitSolarField(chart, t.hours, options),
  predict = fieldControls(model, fieldSites(chart));
let heldSSE = 0,
  heldPower = 0;
for (let i = 0; i < n; i++) {
  predict(i, controls);
  for (let j = 0; j < HOURS; j++) {
    const q = i * HOURS + j;
    if (!trainRows.includes(i) && !trainTimes.includes(j)) {
      heldSSE += (fieldResponse(controls, solarPhase(t.hours[j], t.hours)) - chart.curves[q]) ** 2;
      heldPower += chart.curves[q] ** 2;
    }
    if (!trainRows.includes(i) || !trainTimes.includes(j)) chart.curves[q] += 0.1;
  }
}
assert(
  Math.sqrt(heldSSE / heldPower) < 0.12,
  'infer transport on both sides at unseen positions and times'
);
assert.deepEqual(
  fitSolarField(chart, t.hours, options),
  model,
  'withheld labels cannot affect parameters'
);
