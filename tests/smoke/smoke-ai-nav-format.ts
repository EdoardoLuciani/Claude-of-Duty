import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

import { init } from '@recast-navigation/core';

import { COMPONENT_BYTES, NAV_HEADER_BYTES, readNavHeader } from '../../src/ai/nav-format.ts';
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
const packed = packNav(baked.meta, baked.nav, baked.componentRecords, baked.points);
assert.deepEqual(
  packed,
  original,
  'checked metadata and binary sections preserve exact bake output'
);
assert.throws(
  (): unknown => validateNav(packed, { sha256: '0'.repeat(64) }),
  /manifest nav hash mismatch/
);

// The offline validator rejects duplicate surface records and reserved cover flag bits.
const { jsonSize, navSize } = readNavHeader(new DataView(original.buffer));
const firstComponent = NAV_HEADER_BYTES + jsonSize + navSize;
const duplicate = original.slice();
duplicate.copyWithin(firstComponent + COMPONENT_BYTES, firstComponent, firstComponent + 4);
assert.throws((): unknown => validateNav(duplicate, { ladders }), /duplicate surface/);
const flags = original.slice();
new DataView(flags.buffer).setUint32(flags.length - 4, 2, true);
assert.throws((): unknown => validateNav(flags, { ladders }), /invalid cover flags/);

// Structurally valid component IDs still have to match the imported mesh.
const wrongWalking = original.slice();
const wrongRecords = new DataView(wrongWalking.buffer, firstComponent);
const walking = wrongRecords.getUint32(4, true);
assert(walking > 0);
const other = [...baked.walkingComponents.values()].find((id): boolean => id !== walking);
assert(other !== undefined);
wrongRecords.setUint32(4, other, true);
assert.throws((): unknown => validateNav(wrongWalking, { ladders }), /walking component mismatch/);
console.log('AI nav format: byte-identical round trip, hash and mesh binding');
