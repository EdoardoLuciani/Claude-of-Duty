import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

import { init } from '@recast-navigation/core';

import { COMPONENT_BYTES, NAV_HEADER_BYTES } from '../../src/ai/nav-format.ts';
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
const packed = packNav(
  baked.meta,
  baked.nav,
  baked.components,
  baked.walkingComponents,
  baked.points
);
assert.deepEqual(
  packed,
  original,
  'checked metadata and binary sections preserve exact bake output'
);
assert.throws(
  (): unknown => validateNav(packed, { sha256: '0'.repeat(64) }),
  /manifest nav hash mismatch/
);

// Map construction collapses duplicate refs and boolean decoding discards reserved flag bits.
// Both must still be rejected by the offline validator.
const header = new DataView(original.buffer);
const firstComponent = NAV_HEADER_BYTES + header.getUint32(8, true) + header.getUint32(12, true);
const duplicate = original.slice();
duplicate.copyWithin(firstComponent + COMPONENT_BYTES, firstComponent, firstComponent + 4);
assert.throws((): unknown => validateNav(duplicate, { ladders }), /duplicate surface/);
const flags = original.slice();
new DataView(flags.buffer).setUint32(flags.length - 4, 2, true);
assert.throws((): unknown => validateNav(flags, { ladders }), /invalid cover flags/);

// Structurally valid component IDs still have to match the imported mesh.
const wrongWalking = new Map(baked.walkingComponents);
const first = wrongWalking.entries().next().value;
assert(first);
const other = [...wrongWalking.values()].find((id): boolean => id !== first[1]);
assert(other !== undefined);
wrongWalking.set(first[0], other);
assert.throws(
  (): unknown =>
    validateNav(packNav(baked.meta, baked.nav, baked.components, wrongWalking, baked.points), {
      ladders,
    }),
  /walking component mismatch/
);

function changedMetadata(
  change: (metadata: Record<string, unknown>) => void
): Uint8Array<ArrayBuffer> {
  const oldSize = new DataView(original.buffer).getUint32(8, true);
  const metadata: unknown = JSON.parse(
    new TextDecoder().decode(original.subarray(NAV_HEADER_BYTES, NAV_HEADER_BYTES + oldSize))
  );
  assert(isRecord(metadata));
  change(metadata);
  const json = new TextEncoder().encode(JSON.stringify(metadata));
  const size = (json.length + 3) & ~3;
  const output = new Uint8Array(original.length + size - oldSize);
  output.set(original.subarray(0, NAV_HEADER_BYTES));
  new DataView(output.buffer).setUint32(8, size, true);
  output.fill(32, NAV_HEADER_BYTES, NAV_HEADER_BYTES + size);
  output.set(json, NAV_HEADER_BYTES);
  output.set(original.subarray(NAV_HEADER_BYTES + oldSize), NAV_HEADER_BYTES + size);
  return output;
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
