import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import type { SpawnSyncReturns } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

import { isRecord } from '../../src/core/guards.ts';
import { parseWorldManifest } from '../../tools/lib/model-metadata-parse.ts';

const root = resolve(import.meta.dirname, '../..');
const world = join(root, 'public/models/world');
const baseline: unknown = JSON.parse(readFileSync(join(world, 'level.json'), 'utf8'));
assert(isRecord(baseline) && isRecord(baseline.assets));
const assets = baseline.assets;
const directory = mkdtempSync(join(tmpdir(), 'cod-world-validator-'));
try {
  for (const kind of ['visual', 'collision', 'minimap', 'nav', 'sky']) {
    const name = assets[kind];
    assert(typeof name === 'string');
    symlinkSync(join(world, name), join(directory, name));
  }
  const run = (manifest: unknown): SpawnSyncReturns<string> => {
    const path = join(directory, 'level.json');
    writeFileSync(path, JSON.stringify(manifest));
    const result = spawnSync(
      process.execPath,
      [join(root, 'tools/validate-world-assets.ts'), `--manifest=${path}`],
      { cwd: root, encoding: 'utf8', timeout: 10000 }
    );
    assert.equal(result.error, undefined);
    return result;
  };
  const good = run(baseline);
  assert.equal(good.status, 0, good.stdout + good.stderr);
  assert.match(good.stdout, /\[validate-world\] ok/);

  const badTransfer = run({ ...baseline, assets: { ...assets, sky: assets.nav } });
  assert.equal(badTransfer.status, 1);
  assert.match(badTransfer.stderr, /sky transfer is invalid/);

  const malformed = run({ ...baseline, transform: [1, 2] });
  assert.equal(malformed.status, 1);
  assert.match(malformed.stderr, /does not match the manifest schema.*world transform matrix/);

  // Every error past the schema is reported in one run.
  const json = Buffer.from(
    JSON.stringify({
      nodes: [
        {
          mesh: 0,
          extras: { palette: 'missing', collision: false, owLodDist: -1 },
          extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 0, SCALE: 1 } } },
        },
      ],
      meshes: [{ primitives: [{ indices: 2 }] }],
      accessors: [{ count: 2 }, { count: 3 }, { count: 5 }],
    })
  );
  const padded = Buffer.alloc(Math.ceil(json.length / 4) * 4, 0x20);
  json.copy(padded);
  const glb = Buffer.alloc(20 + padded.length);
  glb.write('glTF', 0, 'ascii');
  glb.writeUInt32LE(2, 4);
  glb.writeUInt32LE(glb.length, 8);
  glb.writeUInt32LE(padded.length, 12);
  glb.writeUInt32LE(0x4e4f534a, 16);
  padded.copy(glb, 20);
  const visual = 'invalid-visual.glb.gz';
  writeFileSync(join(directory, visual), gzipSync(glb));
  const moved = parseWorldManifest(baseline).transform.slice();
  moved[12] += 1;
  const spawn = { id: 'duplicate', tag: 'a', position: [0, 0, 0], forward: [0, 0, 1], yaw: 0 };
  const broken = run({
    ...baseline,
    transform: moved,
    assets: { ...assets, visual, minimap: assets.visual },
    bounds: { min: [2, 0, 0], max: [1, 1, 1] },
    spawns: [spawn, spawn],
  });
  assert.equal(broken.status, 1);
  for (const message of [
    'sky transfer is invalid: invalid sky transfer transform mismatch',
    'minimap filename does not match its content hash',
    'minimap PNG is invalid',
    'manifest bounds are inverted on axis 0',
    'duplicate spawn id "duplicate"',
    'unknown or missing palette',
    'invalid owLodDist',
    'not divisible by three',
    'inconsistent GPU instance accessor counts',
  ])
    assert(broken.stderr.includes(message), message);
} finally {
  rmSync(directory, { recursive: true, force: true });
}
console.log('world validator: valid products and aggregated diagnostics');
