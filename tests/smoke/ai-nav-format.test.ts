import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

import { exportNavMesh, init } from '@recast-navigation/core';
import { generateTiledNavMesh } from '@recast-navigation/generators';

import { buildTiledNavMesh } from '#worldgen/nav-tiles';

import { NAV_HEADER_BYTES, readNavHeader } from '../../src/ai/nav-format.ts';
import { readWorldManifest } from '../../tools/lib/model-metadata-parse.ts';
import {
  checkedLadderDescriptors,
  NAV_CONFIG,
  packNav,
  validateNav,
} from '../../tools/lib/nav-format.ts';
import { synthetic } from '../lib/nav240/fixtures.ts';

test('nav data round-trips byte for byte and is bound to its mesh', async (): Promise<void> => {
  const directory = new URL('../../public/models/world/', import.meta.url);
  const level = readWorldManifest(new URL('level.json', directory));
  assert(level.assets.nav && level.navigation);
  const original = new Uint8Array(gunzipSync(readFileSync(new URL(level.assets.nav, directory))));
  const ladders = checkedLadderDescriptors(level.volumes ?? []);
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

  const { jsonSize, navSize } = readNavHeader(new DataView(original.buffer));
  const firstComponent = NAV_HEADER_BYTES + jsonSize + navSize;

  // Structurally valid component IDs still have to match the imported mesh.
  const wrongWalking = original.slice();
  const wrongRecords = new DataView(wrongWalking.buffer, firstComponent);
  const walking = wrongRecords.getUint32(4, true);
  assert(walking > 0);
  const other = [...baked.walkingComponents.values()].find((id): boolean => id !== walking);
  assert(other !== undefined);
  wrongRecords.setUint32(4, other, true);
  assert.throws(
    (): unknown => validateNav(wrongWalking, { ladders }),
    /walking component mismatch/
  );

  // Tiles built by workers must match Recast's serial generator, whatever order they finish in.
  const { physics } = synthetic();
  const corners = physics.staticWorld.pos.subarray(0, physics.triangleCount * 9);
  const serial = generateTiledNavMesh(
    corners,
    Array.from({ length: corners.length / 3 }, (_, i): number => i),
    NAV_CONFIG
  );
  assert(serial.success);
  const parallel = await buildTiledNavMesh(corners, []);
  assert(parallel.getMaxTiles() > 1, 'the fixture spans several tiles');
  assert.deepEqual(exportNavMesh(parallel), exportNavMesh(serial.navMesh));
});
