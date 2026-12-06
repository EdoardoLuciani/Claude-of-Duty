import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { isRecord } from '../../src/core/guards.ts';
import { parseWorldManifest } from '../../tools/lib/model-metadata-parse.ts';
import { chartKey, HOURS, LOBES } from '../../tools/lib/transfer-constants.ts';
import {
  decodeBounce,
  CONTEXTS,
  nodeBytes,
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
assert.throws(
  (): unknown => validateTransfer(bytes.subarray(0, -nodeBytes), expected),
  /dimensions/
);
const corrupt = { ...t, context: t.context.slice() };
corrupt.context[0] = CONTEXTS;
assert.throws((): unknown => validateTransfer(writeTransfer(corrupt), expected), /context index/);

// Both faces of the pitched canopy at (1,9) occupy one depth layer. An unsigned
// centre sample cannot represent both the lit ceiling and the dark roof.
const top = t.keys.indexOf(chartKey(2, 4, 2, 18));
const bottom = t.keys.indexOf(chartKey(3, 4, 2, 18));
assert(top >= 0 && bottom >= 0);
assert(Math.abs((t.depth[top] - t.depth[bottom]) / 32767 - 0.11045) < 0.001);
assert(
  Math.abs(4.32419 * decodeBounce(t, bottom, 12) - 0.381021) < 0.06,
  'lit ceiling sees the training apron'
);
assert(
  Math.abs(4.32419 * decodeBounce(t, top, 12) - 0.0004465) < 0.0002,
  'roof cannot gather through the canopy'
);
for (const j of [1, 60, HOURS - 1]) {
  const a = t.hours[j - 1],
    b = t.hours[j],
    lo = decodeBounce(t, bottom, a),
    hi = decodeBounce(t, bottom, b),
    mid = decodeBounce(t, bottom, (a + b) / 2);
  assert(mid >= Math.min(lo, hi) - 1e-10 && mid <= Math.max(lo, hi) + 1e-10, 'no overshoot');
  if (j !== 60) assert(Math.abs(mid - (lo + hi) / 2) < 1e-9, 'linear end interval');
}
assert.equal(decodeBounce(t, bottom, 0), 0);
// Exercise fitting/packing without tracing or a map-scale training pass.
const count = CONTEXTS + 2, // rows 7 and 24 lie outside the shared fit
  curves = Float32Array.from(
    { length: count * HOURS },
    (_, i): number =>
      0.0001 + Math.abs(Math.sin((i % HOURS) * 0.03 + Math.floor(i / HOURS) * 0.2)) * 0.3
  ),
  cones = new Uint8Array(count * 6 * LOBES);
const { codes, network } = fitTransfer(curves, cones, t.hours, 1);
const digest = createHash('sha256');
for (const plane of Object.values({ ...network, ...codes }))
  digest.update(new Uint8Array(plane.buffer, plane.byteOffset, plane.byteLength));
assert.equal(
  digest.digest('hex'),
  '379b64c1328c623c319d30a3fc54f6fd925c3e208aa9a463d40d49ccac856cb8',
  'deterministic tiny clock fit'
);
