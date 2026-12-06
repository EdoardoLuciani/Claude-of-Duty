import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { isRecord } from '../../src/core/guards.ts';
import { parseWorldManifest } from '../../tools/lib/model-metadata-parse.ts';
import { chartKey, HOURS, LOBES } from '../../tools/lib/transfer-chart.ts';
import {
  decodeBounce,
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
const corrupt = Buffer.from(bytes);
const n = t.keys.length,
  contextOffset = bytes.length - (34 + 57) * n;
corrupt[contextOffset] = 255;
assert.throws((): unknown => validateTransfer(corrupt, expected), /node code/);
corrupt[contextOffset] = bytes[contextOffset];
corrupt.writeUInt16LE(0x7e00, contextOffset - 2);
assert.throws((): unknown => validateTransfer(corrupt, expected), /nonfinite/);
corrupt.writeUInt32LE(0xffffffff, 12);
assert.throws((): unknown => validateTransfer(corrupt, expected), /dimensions/);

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
const count = 64,
  curves = Float32Array.from(
    { length: count * HOURS },
    (_, i): number =>
      0.0001 + Math.abs(Math.sin((i % HOURS) * 0.03 + Math.floor(i / HOURS) * 0.2)) * 0.3
  ),
  cones = new Uint8Array(count * 6 * LOBES);
const fit = (): Buffer => {
  const { network, codes } = fitTransfer(curves, cones, t.hours, 1);
  return writeTransfer({
    ...t,
    keys: t.keys.slice(0, count),
    depth: t.depth.slice(0, count),
    normals: t.normals.slice(0, 2 * count),
    surface: t.surface.slice(0, count),
    sky: cones,
    ...network,
    ...codes,
  });
};
assert.deepEqual(fit(), fit(), 'deterministic shared fit and quantized node codes');
