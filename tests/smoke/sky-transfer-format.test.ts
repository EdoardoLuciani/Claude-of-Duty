import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { FACE_BYTES, FACES, HOURS, SECTORS } from '../../src/core/sky-transfer.ts';
import { readWorldManifest } from '../../tools/lib/model-metadata-parse.ts';
import {
  decodeFace,
  encodeProbe,
  transferInputs,
  validateTransfer,
  writeTransfer,
} from '../../tools/lib/transfer-format.ts';

test('the sky transfer format round-trips', (): void => {
  const root = resolve(import.meta.dirname, '../..');
  const directory = join(root, 'public/models/world/training');
  const meta = readWorldManifest(join(directory, 'level.json'));
  const expected = transferInputs(root, meta.assets.collision, meta.transform);
  const bytes = gunzipSync(readFileSync(join(directory, meta.assets.sky)));
  const field = validateTransfer(bytes, expected);
  assert.deepEqual(writeTransfer(expected, field), bytes, 'probes, clock and faces round-trip');
  const padded = Buffer.alloc(bytes.length + 1);
  padded.set(bytes, 1);
  assert.deepEqual(validateTransfer(padded.subarray(1), expected), field, 'an offset byte view');
  assert.deepEqual(padded.subarray(1), bytes, 'reading deltas must not mutate the packed sky');
  assert.throws(
    (): unknown => validateTransfer(Buffer.concat([bytes, Buffer.alloc(1)]), expected),
    /dimensions/
  );
  assert.throws((): unknown => validateTransfer(bytes.subarray(0, -1), expected), /dimensions/);
  assert.throws(
    (): unknown => validateTransfer(bytes, { ...expected, collisionAsset: '' }),
    /collisionAsset mismatch/
  );

  // Two probes of bright, dim and dark faces: each keeps its place and its energy.
  const terms = SECTORS + HOURS,
    responses = Float32Array.from({ length: 2 * FACES * terms }, (_, i): number => {
      const face = Math.floor(i / terms);
      return face === 3 ? 0 : 2 ** -face * (0.5 + 0.5 * Math.sin(i * 0.7)) ** 2;
    }),
    access = Float32Array.from({ length: 2 * FACES }, (_, face): number => face / (2 * FACES)),
    packed = new Uint8Array(2 * FACES * FACE_BYTES);
  for (const probe of [0, 1]) encodeProbe(responses, access, packed, probe);
  for (let probe = 0; probe < 2; probe++)
    for (let face = 0; face < FACES; face++) {
      const source = probe * FACES + face,
        want = responses.subarray(source * terms, (source + 1) * terms),
        got = decodeFace(packed, face * 2 + probe),
        peak = Math.max(...want);
      for (const [k, value] of [...got.sky, ...got.sun].entries())
        assert(Math.abs(value - want[k]) <= 0.08 * peak, `face ${source} term ${k}`);
      assert(Math.abs(got.access - access[source]) < 0.003);
    }
});
