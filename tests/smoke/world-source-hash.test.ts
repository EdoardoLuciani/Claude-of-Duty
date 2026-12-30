import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { appendFileSync, cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { transferInputs } from '../../tools/lib/transfer-format.ts';
import { worldSourceHash } from '../../tools/worldgen/source-hash.ts';

test('every imported world input invalidates the cache', (): void => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const directory = mkdtempSync(join(tmpdir(), 'cod-world-source-hash-'));
  try {
    for (const path of [
      'package.json',
      'src',
      'tools/worldgen',
      'tools/blender/world_props',
      'tools/blender/world_architecture',
      'tools/lib',
      'tools/export-world.ts',
    ])
      cpSync(join(root, path), join(directory, path), { recursive: true });
    const skyHash = (): string => transferInputs(directory, 'collision', []).bakeSourceHash;
    // Direct, `#worldgen` alias, transitive, URL-loaded worker and Blender recipe inputs.
    for (const file of [
      'src/core/config.ts',
      'tools/lib/export-glb.ts',
      'src/core/three-guards.ts',
      'src/ai/tuning.ts',
      'src/core/math.ts',
      'src/ai/attachment-worker.ts',
      'src/sky/celestial.ts',
      'tools/lib/transfer-format.ts',
      'tools/worldgen/transfer-worker.ts',
      'tools/blender/world_props/kit.py',
      'tools/blender/world_architecture/facade.py',
    ]) {
      const before = worldSourceHash(directory),
        sky = skyHash();
      appendFileSync(join(directory, file), '\n');
      assert.notEqual(worldSourceHash(directory), before, `${file} invalidates the world bake`);
      if (file === 'tools/lib/export-glb.ts')
        assert.equal(skyHash(), sky, 'visual exporter does not invalidate transfer');
      if (
        file === 'src/sky/celestial.ts' ||
        file === 'tools/lib/transfer-format.ts' ||
        file === 'tools/worldgen/transfer-worker.ts'
      )
        assert.notEqual(skyHash(), sky, `${file} invalidates transfer`);
    }
    const before = worldSourceHash(directory);
    for (const file of [
      'src/main.ts',
      'src/weapons/authored/m4a1-block-ii/manifest.json',
      'tools/blender/world_props/mats.py',
    ]) {
      appendFileSync(join(directory, file), '\n');
      assert.equal(worldSourceHash(directory), before, `${file} keeps the bake`);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
