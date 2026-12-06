import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { isRecord } from '../../src/core/guards.ts';
import { SCATTER_BINS, SCATTER_BYTES } from '../../src/core/sky-transfer-grid.ts';
import { parseWorldManifest } from '../../tools/lib/model-metadata-parse.ts';
import { chartKey, HOURS, LOBES } from '../../tools/lib/transfer-constants.ts';
import {
  CONTEXTS,
  COORDS,
  FEATURES,
  liftFeatures,
  projectClock,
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
assert.throws((): unknown => validateTransfer(bytes.subarray(0, -1), expected), /dimensions/);
const corrupt = { ...t, context: t.context.slice() };
corrupt.context[0] = CONTEXTS;
assert.throws((): unknown => validateTransfer(writeTransfer(corrupt), expected), /context index/);

// Reference clock resolve: unit key, no sky radiance or key color.
const table = projectClock(t);
function decodeBounce(node: number, hour: number): number {
  const { hours } = t;
  if (hour < hours[0] || hour > hours[HOURS - 1] || !t.gain[node]) return 0;
  const c = t.context[node],
    scale = 2 ** t.exponent[node],
    stride = t.keys.length;
  const x = new Float32Array(FEATURES);
  for (let k = 0; k < COORDS; k++)
    x[1 + k] = t.coordinates[k * stride + node] * scale * t.unit[c * COORDS + k];
  liftFeatures(x, c, t.gateScale, t.gateBias);
  const knot = (h: number): number => {
    let s = t.mean[h];
    for (let k = 0; k < FEATURES; k++) s += x[k] * table[(c * FEATURES + k) * HOURS + h];
    return t.gain[node] * Math.max(0, s) ** 2;
  };
  const j = Math.max(
      1,
      hours.findIndex((v): boolean => v >= hour)
    ),
    L = hours[j] - hours[j - 1],
    u = (hour - hours[j - 1]) / L,
    b = knot(j - 1),
    d = knot(j) - b;
  if (j === 1 || j === HOURS - 1) return b + u * d;
  const left = hours[j - 1] - hours[j - 2],
    right = hours[j + 1] - hours[j];
  function slope(x: number, y: number, a: number, b: number): number {
    if (x * y <= 0) return 0;
    const w1 = 2 * b + a,
      w2 = b + 2 * a;
    return ((w1 + w2) * x * y) / (w1 * y + w2 * x);
  }
  const m0 = slope((b - knot(j - 2)) / left, d / L, left, L),
    m1 = slope(d / L, (knot(j + 1) - (b + d)) / right, L, right);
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
const o = bottom * SCATTER_BYTES,
  scale = new DataView(t.scatter.buffer).getFloat16(o + SCATTER_BYTES - 2, true);
let reflected = 0;
for (let k = 0; k < SCATTER_BINS; k++)
  reflected += scale * (((t.scatter[o + (k >> 1)] >> ((k & 1) * 4)) & 15) / 15) ** 2;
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
const count = CONTEXTS + 2,
  curves = Float32Array.from(
    { length: count * HOURS },
    (_, i): number =>
      0.0001 + Math.abs(Math.sin((i % HOURS) * 0.03 + Math.floor(i / HOURS) * 0.2)) * 0.3
  ),
  cones = new Uint8Array(count * 6 * LOBES);
const { codes, network } = fitTransfer(curves, cones, t.hours);
const digest = createHash('sha256');
for (const plane of Object.values({ ...network, ...codes }))
  digest.update(new Uint8Array(plane.buffer, plane.byteOffset, plane.byteLength));
assert.equal(
  digest.digest('hex'),
  'cb916cfeabb691a9b65c6e9de5f36a7cd2b78b01fd1bfb2ea6682916da7165de',
  'deterministic tiny clock fit'
);
