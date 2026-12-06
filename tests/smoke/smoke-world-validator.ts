import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import type { SpawnSyncReturns } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

import { isRecord } from '../../src/core/guards.ts';
import { parseWorldManifest } from '../../tools/lib/model-metadata-parse.ts';
import { chartKey, validateTransfer, writeTransfer } from '../../tools/lib/transfer-format.ts';
import { transferIdentity } from '../../tools/worldgen/transfer-bake.ts';

const root = resolve(import.meta.dirname, '../..');
const world = join(root, 'public/models/world');
const baseline: unknown = JSON.parse(readFileSync(join(world, 'level.json'), 'utf8'));
assert(isRecord(baseline) && isRecord(baseline.assets) && isRecord(baseline.stats));
const assets = baseline.assets;
const stats = baseline.stats;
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

  // Both faces of the Training canopy occupy *one depth layer*. The old cell-centre
  // assignment cannot produce two different depths and free half-spaces here.
  const trainingDir = join(world, 'training');
  const training: unknown = JSON.parse(readFileSync(join(trainingDir, 'level.json'), 'utf8'));
  assert(
    isRecord(training) && isRecord(training.assets) && typeof training.assets.sky === 'string'
  );
  const meta = parseWorldManifest(training);
  assert(typeof training.sourceHash === 'string');
  const identity = transferIdentity(training.sourceHash, meta.assets.collision, meta.transform);
  const bytes = gunzipSync(readFileSync(join(trainingDir, training.assets.sky)));
  const t = validateTransfer(bytes, identity);
  assert.deepEqual(writeTransfer(t), bytes, 'sided charts and clock payload round-trip');
  const duplicate = t.keys.slice();
  duplicate[1] = duplicate[0];
  assert.throws((): unknown => writeTransfer({ ...t, keys: duplicate }), /chart order/);
  const corrupt = Buffer.from(bytes);
  corrupt[corrupt.length - 1] ^= 1;
  assert.throws((): unknown => validateTransfer(corrupt, identity), /checksum/);
  assert.throws((): unknown => validateTransfer(bytes.subarray(0, -1), identity), /dimensions/);
  assert.throws((): unknown => validateTransfer(bytes, '0'.repeat(64)), /input hash/);
  const top = t.keys.indexOf(chartKey(2, 4, 2, 18));
  const bottom = t.keys.indexOf(chartKey(3, 4, 2, 18));
  assert(top >= 0 && bottom >= 0);
  assert(Math.abs((t.depth[top] - t.depth[bottom]) / 32767 - 0.11045) < 0.001);
  // Independent first-hit/BVH noon oracle at the pitched ceiling and roof above
  // (1,9), scaled by the measured photopic beam. No sky term can mask a leak.
  const hi = t.hours.findIndex((hour): boolean => hour >= 12);
  assert(hi > 0);
  const f = (12 - t.hours[hi - 1]) / (t.hours[hi] - t.hours[hi - 1]);
  const n = t.keys.length;
  function bounce(i: number): number {
    const at = (h: number): number => {
      let v = t.basis[h * (t.rank + 1)];
      for (let k = 1; k <= t.rank; k++) v += t.basis[h * (t.rank + 1) + k] * t.codes[k * n + i];
      return Math.max(0, v);
    };
    return 4.32419 * t.codes[i] * (at(hi - 1) * (1 - f) + at(hi) * f);
  }
  assert(Math.abs(bounce(bottom) - 0.381021) < 0.06, 'lit ceiling sees the training apron');
  assert(Math.abs(bounce(top) - 0.0004465) < 0.0002, 'roof cannot gather through the canopy');

  const moved = parseWorldManifest(baseline).transform.slice();
  moved[12] += 1;
  const staleBinding = run({ ...baseline, transform: moved });
  assert.equal(staleBinding.status, 1);
  assert.match(staleBinding.stderr, /sky transfer is invalid: invalid sky transfer input hash/);

  const badMinimap = run({ ...baseline, assets: { ...assets, minimap: assets.visual } });
  assert.equal(badMinimap.status, 1);
  assert.match(badMinimap.stderr, /minimap filename does not match its content hash/);
  assert.match(badMinimap.stderr, /minimap PNG is invalid/);

  // Schema errors come from the manifest parser; cross-record errors are aggregated.
  const malformed = run({ ...baseline, transform: [1, 2] });
  assert.equal(malformed.status, 1);
  assert.match(malformed.stderr, /does not match the manifest schema.*world transform matrix/);
  const spawn = { id: 'duplicate', tag: 'a', position: [0, 0, 0], forward: [0, 0, 1], yaw: 0 };
  const broken = run({
    ...baseline,
    bounds: { min: [2, 0, 0], max: [1, 1, 1] },
    spawns: [spawn, spawn],
  });
  assert.equal(broken.status, 1);
  for (const message of [
    'manifest bounds are inverted on axis 0',
    'duplicate spawn id "duplicate"',
  ])
    assert(broken.stderr.includes(message), message);

  for (const input of [null, []]) {
    const invalidRoot = run(input);
    assert.equal(invalidRoot.status, 1);
    assert.match(invalidRoot.stderr, /expected a manifest object/);
  }

  const withGlb = (
    kind: 'visual' | 'collision',
    json: unknown,
    assetStats: unknown = stats
  ): SpawnSyncReturns<string> => {
    const text = Buffer.from(JSON.stringify(json));
    const padded = Buffer.alloc(Math.ceil(text.length / 4) * 4, 0x20);
    text.copy(padded);
    const glb = Buffer.alloc(20 + padded.length);
    glb.write('glTF', 0, 'ascii');
    glb.writeUInt32LE(2, 4);
    glb.writeUInt32LE(glb.length, 8);
    glb.writeUInt32LE(padded.length, 12);
    glb.writeUInt32LE(0x4e4f534a, 16);
    padded.copy(glb, 20);
    const compressed = gzipSync(glb);
    const hash = createHash('sha256').update(compressed).digest('hex').slice(0, 12);
    const name = `invalid-${kind}.${hash}.glb.gz`;
    writeFileSync(join(directory, name), compressed);
    return run({ ...baseline, assets: { ...assets, [kind]: name }, stats: assetStats });
  };
  const invalidGlbRoot = withGlb('visual', null);
  assert.equal(invalidGlbRoot.status, 1);
  assert.match(invalidGlbRoot.stderr, /expected a glTF object/);

  const invalidGeometry = withGlb('visual', {
    nodes: [
      {
        mesh: 0,
        extras: { palette: 'missing', collision: false, owLodDist: -1 },
        extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 0, SCALE: 1 } } },
      },
    ],
    meshes: [{ primitives: [{ indices: 2 }] }],
    accessors: [{ count: 2 }, { count: 3 }, { count: 5 }],
  });
  assert.equal(invalidGeometry.status, 1);
  assert.match(invalidGeometry.stderr, /unknown or missing palette/);
  assert.match(invalidGeometry.stderr, /invalid owLodDist/);
  assert.match(invalidGeometry.stderr, /not divisible by three/);
  assert.match(invalidGeometry.stderr, /inconsistent GPU instance accessor counts/);

  const invalidRecords = withGlb('visual', {
    nodes: [null, { mesh: 0 }],
    meshes: [{ primitives: [null] }],
  });
  assert.equal(invalidRecords.status, 1);
  assert.match(invalidRecords.stderr, /invalid glTF node 0/);
  assert.match(invalidRecords.stderr, /primitive 0 is invalid/);
  assert.doesNotMatch(invalidRecords.stderr, /TypeError/);

  for (const kind of ['visual', 'collision'] as const) {
    const mesh: { primitives: unknown } = { primitives: [] };
    const fixture = {
      asset: { version: '2.0' },
      nodes: [
        {
          mesh: 0,
          extras: {
            palette: 'concrete',
            collision: false,
            surface: 'concrete',
            ballisticSurface: 'concrete',
            sheetThickness: 0,
          },
        },
      ],
      meshes: [mesh],
    };
    const assetStats =
      kind === 'visual'
        ? { ...stats, drawCalls: 1, staticTris: 0, instTris: 0, instances: 0 }
        : { ...stats, collideTris: 0 };
    if (kind === 'visual') {
      const emptyPrimitives = withGlb(kind, fixture, assetStats);
      assert.equal(emptyPrimitives.status, 0, emptyPrimitives.stdout + emptyPrimitives.stderr);
    }
    mesh.primitives = 'corrupt';
    const invalidPrimitives = withGlb(kind, fixture, assetStats);
    assert.equal(invalidPrimitives.status, 1, invalidPrimitives.stdout + invalidPrimitives.stderr);
    assert(invalidPrimitives.stderr.includes(`${kind} node 0 primitives must be an array`));
    if (kind === 'visual') assert.doesNotMatch(invalidPrimitives.stderr, /manifest stats\./);
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
console.log(
  'world validator: valid products, aggregated diagnostics and malformed JSON/GLB rejection'
);
