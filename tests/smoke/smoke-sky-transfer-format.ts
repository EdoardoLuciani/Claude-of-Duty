import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { isRecord } from '../../src/core/guards.ts';
import { parseWorldManifest } from '../../tools/lib/model-metadata-parse.ts';
import {
  chartKey,
  decodeBounce,
  MAX_RANK,
  transferInputs,
  validateTransfer,
  writeTransfer,
} from '../../tools/lib/transfer-format.ts';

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
corrupt.writeUInt16LE(0x7e00, corrupt.length - 2); // NaN in the last coefficient plane
assert.throws((): unknown => validateTransfer(corrupt, expected), /coefficient/);
corrupt.writeUInt32LE(MAX_RANK + 1, 12);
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
