import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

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
  // A recipe folder counts what its build imports, in any form, but not its checks.
  const folder = 'tools/blender/gun';
  write(
    `${folder}/build.py`,
    'import json, parts\nfrom kit import (\n  bake,  # atlas\n  paint as p,\n)\n'
  );
  for (const [module, input] of [
    [`${folder}/parts.py`, true],
    ['tools/blender/kit/bake.py', true],
    ['tools/blender/kit/paint.py', true],
    [`${folder}/check.py`, false],
  ] as const) {
    write(module, 'A = 1\n');
    const before = key(folder);
    write(module, 'A = 2\n');
    assert.equal(key(folder) !== before, input, `${module} rebuilds the folder: ${input}`);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log('asset cache: binary/text inputs and imported recipe modules');
