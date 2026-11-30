import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { VARIANTS } from '../../src/ai/soldier.ts';
import { ASSET_ROOT, soldierProductPaths } from '../../tools/blender/soldiers/export.ts';
import { blenderInputFiles, hashAssetInputs } from '../../tools/lib/asset-inputs.ts';

const root = mkdtempSync(join(tmpdir(), 'cod-asset-output-cache-'));
const write = (file: string, data: Buffer | string): void => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), data);
};
const key = (input: string): string =>
  hashAssetInputs(root, ['fixture'], blenderInputFiles(root, [input]));
try {
  // Both bytes decode to U+FFFD as UTF-8, but a font edit must invalidate the cook.
  write('fonts/label.ttf', Buffer.from([0xff]));
  const font = key('fonts/label.ttf');
  write('fonts/label.ttf', Buffer.from([0xfe]));
  assert.notEqual(key('fonts/label.ttf'), font);
  write('fit.json', '{}\r\n');
  const crlf = key('fit.json');
  write('fit.json', '{}\n');
  assert.equal(key('fit.json'), crlf, 'checkout line endings do not rebuild text inputs');

  // Recipes import package siblings and shared tools/blender modules; editing either rebuilds.
  const recipe = 'tools/blender/fixture/recipe.py';
  write(recipe, 'from .helper import A\nfrom shared import B\n');
  for (const module of ['tools/blender/fixture/helper.py', 'tools/blender/shared.py']) {
    write(module, 'A = 1\n');
    const before = key(recipe);
    write(module, 'A = 2\n');
    assert.notEqual(key(recipe), before, `${module} reaches the importing step`);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}

// The soldier step's cache reuse requires every product the runtime stages.
const expected = [
  'manifest.json',
  ...Object.keys(VARIANTS).flatMap((name): string[] => [`${name}.glb`, `${name}.json`]),
].map((file): string => join(ASSET_ROOT, file));
assert.deepEqual(soldierProductPaths().sort(), expected.sort());
console.log('asset cache: binary/text inputs, imported recipe modules and soldier products');
