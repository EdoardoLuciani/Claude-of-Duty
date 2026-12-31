import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { blenderInputFiles, hashAssetInputs } from '../../tools/lib/asset-inputs.ts';

test('the asset cache tracks text, binary and imported recipe inputs', (): void => {
  const root = mkdtempSync(join(tmpdir(), 'cod-asset-output-cache-'));
  const write = (file: string, data: Buffer | string): void => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), data);
  };
  const key = (input: string, ...scripts: string[]): string =>
    hashAssetInputs(root, ['fixture'], blenderInputFiles(root, [input], scripts));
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

    // A recipe folder counts what its scripts import, in any form, but not its checks.
    const folder = 'tools/blender/gun';
    const scripts = [`${folder}/build.py`, `${folder}/second.py`];
    write(
      scripts[0],
      'import json; import parts\nfrom .helper import A\nfrom kit import (\n  bake,  # atlas (main)\n  paint as p,\n)\nfrom kit import wear, \\\n  trim\n'
    );
    write(scripts[1], 'from shared import B\n');
    for (const [module, input] of [
      [`${folder}/parts.py`, true],
      [`${folder}/helper.py`, true],
      [`${folder}/check.py`, false],
      ['tools/blender/kit/bake.py', true],
      ['tools/blender/kit/paint.py', true],
      ['tools/blender/kit/trim.py', true],
      ['tools/blender/shared.py', true],
    ] as const) {
      write(module, 'A = 1\n');
      const before = key(folder, ...scripts);
      write(module, 'A = 2\n');
      assert.equal(key(folder, ...scripts) !== before, input, `${module} rebuilds: ${input}`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
