import assert from 'node:assert/strict';
import { appendFileSync, cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { transferInputs } from '../../tools/lib/transfer-format.ts';
import { worldSourceHash } from '../../tools/worldgen/source-hash.ts';
import { traceKey } from '../../tools/worldgen/transfer-cache.ts';
import { sunClock } from '../../tools/worldgen/transfer-clock.ts';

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
  const inputs = (): ReturnType<typeof transferInputs> =>
    transferInputs(directory, 'collision', [], '0'.repeat(64));
  const skyHash = (): string => inputs().bakeSourceHash;
  const trace = (clock = sunClock()): string =>
    traceKey(
      directory,
      inputs(),
      {
        bounds: [0, 0, 0, 2, 2, 2],
        regions: [],
      },
      clock
    );
  for (const plane of ['hours', 'directions'] as const) {
    const clock = sunClock(),
      before = trace(clock);
    clock[plane][0] += 0.01;
    assert.notEqual(trace(clock), before, `changed clock ${plane} invalidate the trace`);
  }
  // Direct, `#worldgen` alias, transitive, URL-loaded worker and Blender recipe inputs.
  for (const file of [
    'src/core/config.ts',
    'tools/lib/export-glb.ts',
    'src/core/three-guards.ts',
    'src/ai/tuning.ts',
    'src/core/math.ts',
    'src/ai/attachment-worker.ts',
    'src/sky/celestial.ts',
    'tools/worldgen/transfer-cache.ts',
    'tools/worldgen/transfer-codec.ts',
    'tools/worldgen/transfer-worker.ts',
    'tools/blender/world_props/kit.py',
    'tools/blender/world_architecture/facade.py',
  ]) {
    const before = worldSourceHash(directory),
      sky = skyHash(),
      field = trace();
    appendFileSync(join(directory, file), '\n');
    assert.notEqual(worldSourceHash(directory), before, `${file} invalidates the world bake`);
    if (file === 'tools/lib/export-glb.ts')
      assert.equal(skyHash(), sky, 'visual exporter does not invalidate transfer');
    if (file === 'tools/worldgen/transfer-codec.ts') {
      assert.equal(trace(), field, 'codec does not invalidate traced curves');
      assert.notEqual(skyHash(), sky, 'published asset binds codec');
    }
    if (file === 'src/sky/celestial.ts')
      assert.equal(trace(), field, 'identical clock samples reuse the trace');
    if (
      file === 'tools/worldgen/transfer-worker.ts' ||
      file === 'tools/worldgen/transfer-cache.ts'
    ) {
      assert.notEqual(skyHash(), sky, `${file} invalidates transfer`);
      assert.notEqual(trace(), field, `${file} invalidates traced curves`);
    }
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
console.log('world source hash: every imported world input invalidates cached products');
