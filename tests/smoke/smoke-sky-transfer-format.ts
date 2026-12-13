import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { isRecord } from '../../src/core/guards.ts';
import { shapeDecoder, type BounceCodec } from '../../src/core/sky-transfer-bounce.ts';
import { SCATTER_BINS, decodeScatter } from '../../src/core/sky-transfer-grid.ts';
import { chartKey, HOURS } from '../../src/core/sky-transfer-grid.ts';
import { parseWorldManifest } from '../../tools/lib/model-metadata-parse.ts';
import {
  transferInputs,
  validateTransfer,
  writeTransfer,
} from '../../tools/lib/transfer-format.ts';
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
const padded = Buffer.alloc(bytes.length + 1);
padded.set(bytes, 1);
assert.deepEqual(
  validateTransfer(padded.subarray(1), expected),
  t,
  'planes in an offset byte view'
);
assert.deepEqual(padded.subarray(1), bytes, 'reading deltas must not mutate the packed sky');
assert.throws(
  (): unknown => validateTransfer(Buffer.concat([bytes, Buffer.alloc(1)]), expected),
  /dimensions/
);
assert.throws((): unknown => validateTransfer(bytes.subarray(0, -1), expected), /dimensions/);

// Reference clock resolve: unit key, no sky radiance or key color.
function emittedDay(codec: BounceCodec): (row: number) => Float32Array {
  const decode = shapeDecoder(codec),
    day = new Float32Array(HOURS);
  return (row): Float32Array => {
    decode(row, day);
    const scale = codec.gain[row] ** 2;
    for (let h = 0; h < HOURS; h++) day[h] *= scale;
    return day;
  };
}
const clockDay = emittedDay(t);
function decodeBounce(node: number, hour: number): number {
  const { hours } = t;
  if (hour < hours[0] || hour > hours[HOURS - 1] || !t.gain[node]) return 0;
  const j = Math.max(
      1,
      hours.findIndex((v): boolean => v >= hour)
    ),
    L = hours[j] - hours[j - 1],
    u = (hour - hours[j - 1]) / L,
    day = clockDay(node),
    b = day[j - 1],
    d = day[j] - b;
  if (j === 1 || j === HOURS - 1) return b + u * d;
  const left = hours[j - 1] - hours[j - 2],
    right = hours[j + 1] - hours[j];
  function slope(x: number, y: number, a: number, b: number): number {
    if (x * y <= 0) return 0;
    const w1 = 2 * b + a,
      w2 = b + 2 * a;
    return ((w1 + w2) * x * y) / (w1 * y + w2 * x);
  }
  const m0 = slope((b - day[j - 2]) / left, d / L, left, L),
    m1 = slope(d / L, (day[j + 1] - (b + d)) / right, L, right);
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
  if (j !== 60) assert(Math.abs(mid - (lo + hi) / 2) < 1e-9, 'linear end interval');
}
assert.equal(decodeBounce(bottom, 0), 0);
// Exercise fitting/packing without tracing or a map-scale training pass.
const count = 512,
  curves = Float32Array.from({ length: count * HOURS }, (_, i): number => {
    const row = Math.floor(i / HOURS),
      h = i % HOURS;
    if (!row) return 0;
    if (row === 1) return h === 37 ? 1e-9 : 0;
    return (row % 2 ? 1e-8 : 0.3) * (0.5 + 0.5 * Math.sin(h * 0.03 + row * 0.2)) ** 2;
  });
const fitDay = emittedDay(fitTransfer(curves, t.hours));
let error = 0,
  signal = 0;
for (let row = 0; row < count; row++) {
  const day = fitDay(row);
  let target = 0,
    decoded = 0;
  for (let h = 0; h < HOURS; h++) {
    const dt = (t.hours[Math.min(HOURS - 1, h + 1)] - t.hours[Math.max(0, h - 1)]) / 2,
      x = curves[row * HOURS + h],
      y = day[h];
    if (row === 1 && (h < 32 || h >= 44))
      assert.equal(y, 0, 'an isolated solar pulse cannot light distant clock tiles');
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
