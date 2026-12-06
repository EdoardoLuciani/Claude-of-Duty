#!/usr/bin/env bun
/** After export-world: score emitted bounce knots against their cached input, not
 * float training predictions. --fit also times a fresh fit without trace I/O. */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { arrayReader } from '../src/core/packed-planes.ts';
import { PLAYABLE_MAPS } from '../src/core/playable-maps.ts';
import { readTransfer } from '../src/core/sky-transfer-format.ts';
import { HOURS } from '../src/core/sky-transfer-grid.ts';
import { parseWorldManifest } from './lib/model-metadata-parse.ts';
import { fitTransfer, shapeDecoder } from './worldgen/transfer-codec.ts';

const root = join(import.meta.dirname, '..');
for (const map of PLAYABLE_MAPS) {
  const dir = join(root, 'public/models/world', map.bundleDirectory),
    meta = parseWorldManifest(await Bun.file(join(dir, 'level.json')).json()),
    bytes = await Bun.file(join(dir, meta.assets.sky)).bytes(),
    raw = gunzipSync(bytes),
    field = readTransfer(raw),
    n = field.keys.length,
    cached = await Bun.file(join(root, `.cache/sky-transfer/${map.id}.trace`)).bytes(),
    trace = gunzipSync(cached.subarray(32));
  assert.equal(trace.readUInt32LE(), n, 'trace receiver count');
  assert.deepEqual(
    arrayReader(trace, 8 + 4 * trace.readUInt32LE(4))(Uint32Array, n),
    field.keys,
    'trace receiver order'
  );
  const curves = arrayReader(trace, trace.length - n * HOURS * 4)(Float32Array, n * HOURS);
  let fitSeconds: number | undefined;
  if (process.argv.includes('--fit')) {
    Bun.gc(true);
    const start = performance.now();
    const fit = fitTransfer(curves, field.hours);
    fitSeconds = (performance.now() - start) / 1000;
    assert.deepEqual(fit.codes, field.codes, 'timed fit must be the published model');
    assert.deepEqual(fit.gain, field.gain);
    assert.deepEqual(fit.weights, field.weights);
  }
  const decode = shapeDecoder(field),
    day = new Float32Array(HOURS),
    relative: number[] = [],
    dt = field.hours.map(
      (_, h): number =>
        (field.hours[Math.min(HOURS - 1, h + 1)] - field.hours[Math.max(0, h - 1)]) / 2
    );
  let sse = 0,
    energy = 0,
    l1 = 0;
  for (let i = 0; i < n; i++) {
    decode(i, day);
    let error = 0,
      peak = 0,
      delta = 0;
    const scale = field.gain[i] ** 2;
    for (let h = 0; h < HOURS; h++) {
      const x = curves[i * HOURS + h],
        e = scale * day[h] - x;
      peak = Math.max(peak, x);
      error += e * e;
      energy += dt[h] * x;
      delta += dt[h] * e;
    }
    sse += error;
    l1 += Math.abs(delta);
    if (peak) relative.push(Math.sqrt(error / HOURS) / peak);
  }
  relative.sort((a, b): number => a - b);
  console.log(
    JSON.stringify({
      map: map.id,
      traceKey: Buffer.from(cached.subarray(0, 32)).toString('hex'),
      receivers: n,
      active: relative.length,
      rmse: Math.sqrt(sse / (n * HOURS)),
      relativeP95: relative[Math.floor(0.95 * relative.length)],
      energyL1: l1 / energy,
      rawBytes: raw.length,
      gzipBytes: bytes.length,
      fitSeconds,
    })
  );
}
