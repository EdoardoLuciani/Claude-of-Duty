import { setDefaultTimeout, test } from 'bun:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PLAYABLE_MAPS, SESSION_MODE_POLICY } from '../../src/core/playable-maps.ts';
import { readWorldManifest } from '../../tools/lib/model-metadata-parse.ts';
import { worldSourceHash } from '../../tools/worldgen/source-hash.ts';

// With an empty .cache/blender, the first test to need a mesh bakes it in Blender.
setDefaultTimeout(30_000);

test('every playable bundle is validated and reused', (): void => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const directory = join(root, 'public/models/world');
  // The exporter below would rebuild a stale world in place, under the tests reading it.
  const sourceHash = worldSourceHash(root);
  for (const { bundleDirectory } of PLAYABLE_MAPS)
    assert.equal(
      readWorldManifest(join(directory, bundleDirectory, 'level.json')).sourceHash,
      sourceHash,
      'the world is out of date; run bun tools/export-world.ts'
    );
  const files = PLAYABLE_MAPS.flatMap(({ bundleDirectory, mode }): string[] => {
    const bundle = join(directory, bundleDirectory);
    const names = readdirSync(bundle).filter(
      (name): boolean =>
        name === 'level.json' || /^level-(visual|collision|nav|minimap|sky)\./.test(name)
    );
    assert.equal(
      names.length,
      SESSION_MODE_POLICY[mode].survivalSystems ? 6 : 5,
      `${bundle} has a complete generated bundle`
    );
    return names.map((name): string => join(bundle, name));
  });
  const mtimes = files.map((name): number => statSync(name).mtimeMs);
  const output = execFileSync(process.execPath, ['tools/export-world.ts', `--out=${directory}`], {
    cwd: root,
    encoding: 'utf8',
    timeout: 20000,
  });
  for (const { label } of PLAYABLE_MAPS) assert(output.includes(`[world] up to date: ${label}`));
  assert.equal(Array.from(output.matchAll(/\[validate-world\] ok/g)).length, PLAYABLE_MAPS.length);
  assert.deepEqual(
    files.map((name): number => statSync(name).mtimeMs),
    mtimes,
    'unchanged world inputs reuse the existing files without rewriting them'
  );
});
