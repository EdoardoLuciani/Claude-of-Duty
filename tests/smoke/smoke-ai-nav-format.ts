import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

import { init } from '@recast-navigation/core';

import { isRecord } from '../../src/core/guards.ts';
import { checkedLadderDescriptors, packNav, validateNav } from '../../tools/lib/nav-format.ts';
import { parseNavigationMetadata } from '../lib/nav240-metadata.ts';

const directory = new URL('../../public/models/world/', import.meta.url);
const level: unknown = JSON.parse(readFileSync(new URL('level.json', directory), 'utf8'));
assert(isRecord(level) && isRecord(level.assets) && typeof level.assets.nav === 'string');
assert(isRecord(level.navigation) && typeof level.navigation.sha256 === 'string');
const original = new Uint8Array(gunzipSync(readFileSync(new URL(level.assets.nav, directory))));
const ladders = checkedLadderDescriptors(parseNavigationMetadata(level).volumes ?? []);
await init();
const baked = validateNav(original, { sha256: level.navigation.sha256, ladders });
const packed = packNav(baked.meta, baked.nav, baked.components, baked.points);
assert.deepEqual(
  packed,
  original,
  'checked metadata and binary sections preserve exact bake output'
);
assert.throws(
  (): unknown => validateNav(packed, { sha256: '0'.repeat(64) }),
  /manifest nav hash mismatch/
);

// Re-sign mutations so rejection tests exercise the format, not just the digest.
function resign(output: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  output.set(createHash('sha256').update(output.subarray(64)).digest(), 32);
  return output;
}

// Map construction collapses duplicate refs and boolean decoding discards reserved flag bits.
// Both must still be rejected by the offline validator.
const header = new DataView(original.buffer);
const firstComponent = 64 + header.getUint32(8, true) + header.getUint32(12, true);
const duplicate = original.slice();
duplicate.copyWithin(firstComponent + 8, firstComponent, firstComponent + 4);
assert.throws((): unknown => validateNav(resign(duplicate), { ladders }), /duplicate surface/);
const flags = original.slice();
new DataView(flags.buffer).setUint32(flags.length - 4, 2, true);
assert.throws((): unknown => validateNav(resign(flags), { ladders }), /invalid cover flags/);

function changedMetadata(
  change: (metadata: Record<string, unknown>) => void
): Uint8Array<ArrayBuffer> {
  const oldSize = new DataView(original.buffer).getUint32(8, true);
  const metadata: unknown = JSON.parse(
    new TextDecoder().decode(original.subarray(64, 64 + oldSize))
  );
  assert(isRecord(metadata));
  change(metadata);
  const json = new TextEncoder().encode(JSON.stringify(metadata));
  const size = (json.length + 3) & ~3;
  const output = new Uint8Array(original.length + size - oldSize);
  output.set(original.subarray(0, 64));
  new DataView(output.buffer).setUint32(8, size, true);
  output.fill(32, 64, 64 + size);
  output.set(json, 64);
  output.set(original.subarray(64 + oldSize), 64 + size);
  return resign(output);
}

const missingFields: [string, RegExp][] = [
  ['version', /unsupported bake version\/engine/],
  ['engine', /unsupported bake version\/engine/],
  ['profile', /incompatible infantry profile/],
  ['config', /incompatible bake configuration/],
];
for (const [key, expected] of missingFields) {
  assert.throws(
    (): unknown =>
      validateNav(
        changedMetadata((metadata): void => {
          delete metadata[key];
        })
      ),
    expected,
    `the offline validator must reject a bake without ${key}`
  );
}
const invalidBounds: [unknown, RegExp][] = [
  [null, /missing bounds/],
  [{ min: null, max: [1, 2, 3] }, /missing bounds/],
  [{ min: [0, '0', 0], max: [1, 2, 3] }, /missing bounds/],
  [{ min: [0, 0], max: [1, 2, 3] }, /missing bounds/],
  [{ min: [0, 0, 0, 0], max: [1, 2, 3] }, /missing bounds/],
  [{ min: [0, 3, 0], max: [1, 2, 3] }, /invalid bounds/],
];
for (const [value, expected] of invalidBounds) {
  assert.throws(
    (): unknown =>
      validateNav(
        changedMetadata((metadata): void => {
          metadata.bounds = value;
        })
      ),
    expected
  );
}
assert.throws(
  (): unknown => validateNav(changedMetadata((metadata): number => (metadata.sourceHash = 1))),
  /invalid sourceHash/
);
console.log('AI nav format: byte-identical round trip and metadata validation/error precedence');
