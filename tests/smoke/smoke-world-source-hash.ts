import assert from 'node:assert/strict';
import { appendFileSync, cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { transferInputs } from '../../tools/lib/transfer-format.ts';
import { worldSourceHash } from '../../tools/worldgen/source-hash.ts';
import { traceKey } from '../../tools/worldgen/transfer-cache.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const directory = mkdtempSync(join(tmpdir(), 'cod-world-source-hash-'));
try {
  for (const path of [
    'package.json',
    'src',
    'tools/worldgen',
    'tools/lib',
    'tools/export-world.ts',
  ])
    cpSync(join(root, path), join(directory, path), { recursive: true });
  const skyHash = (): string =>
    transferInputs(directory, 'collision', [], '0'.repeat(64)).bakeSourceHash;
  const trace = (): string =>
    traceKey(directory, transferInputs(directory, 'collision', [], '0'.repeat(64)), {
      bounds: [0, 0, 0, 2, 2, 2],
      regions: [],
      rate: 0,
      gzipBudgetMiB: 1,
    });
  // Direct, `#worldgen` alias, transitive and URL-loaded worker inputs.
  for (const file of [
    'src/core/config.ts',
    'tools/lib/export-glb.ts',
    'src/core/three-guards.ts',
    'src/ai/tuning.ts',
    'src/core/math.ts',
    'src/ai/attachment-worker.ts',
    'tools/worldgen/transfer-codec.ts',
    'tools/worldgen/transfer-worker.ts',
  ]) {
    const before = worldSourceHash(directory),
      sky = skyHash(),
      field = trace();
    appendFileSync(join(directory, file), '\n');
    assert.notEqual(worldSourceHash(directory), before, `${file} invalidates the world bake`);
    if (file === 'tools/lib/export-glb.ts')
      assert.equal(skyHash(), sky, 'visual exporter does not invalidate transfer');
    if (file.endsWith('transfer-codec.ts')) {
      assert.equal(trace(), field, 'codec does not invalidate traced curves');
      assert.notEqual(skyHash(), sky, 'published asset binds codec');
    }
    if (file === 'tools/worldgen/transfer-worker.ts') {
      assert.notEqual(skyHash(), sky, 'transfer worker does invalidate transfer');
      assert.notEqual(trace(), field, 'worker invalidates traced curves');
    }
  }
  const before = worldSourceHash(directory);
  appendFileSync(join(directory, 'src/main.ts'), '\n');
  assert.equal(worldSourceHash(directory), before, 'unrelated runtime code keeps the bake');
} finally {
  rmSync(directory, { recursive: true, force: true });
}
console.log('world source hash: every imported world input invalidates cached products');
