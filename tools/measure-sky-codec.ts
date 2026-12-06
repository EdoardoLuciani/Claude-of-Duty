#!/usr/bin/env bun
/** Score the published solar knots, not float training predictions. Run after
 * export-world --check so the bundle and its input trace are from the same bake. */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { arrayReader } from '../src/core/packed-planes.ts';
import { PLAYABLE_MAPS } from '../src/core/playable-maps.ts';
import {
  FEATURES,
  featureRow,
  projectClock,
  readTransfer,
  type TransferField,
} from '../src/core/sky-transfer-format.ts';
import { HOURS } from '../src/core/sky-transfer-grid.ts';
import { parseWorldManifest } from './lib/model-metadata-parse.ts';

function decoder(t: TransferField): (i: number, out: Float32Array) => void {
  const table = projectClock(t),
    x = new Float32Array(FEATURES);
  return (i, out): void => {
    // The renderer uploads the lifted row as RGBA16F, not JS doubles.
    featureRow(t, i, x);
    for (let k = 0; k < FEATURES; k++) x[k] = Math.f16round(x[k]);
    const base = t.context[i] * FEATURES;
    for (let h = 0; h < HOURS; h++) {
      let s = t.mean[h];
      for (let k = 0; k < FEATURES; k++) s = Math.fround(s + x[k] * table[(base + k) * HOURS + h]);
      out[h] = t.gain[i] * Math.max(0, s) ** 2;
    }
  };
}

for (const map of PLAYABLE_MAPS) {
  const dir = join(import.meta.dirname, '../public/models/world', map.bundleDirectory);
  const meta = parseWorldManifest(await Bun.file(join(dir, 'level.json')).json());
  const packed = await Bun.file(join(dir, meta.assets.sky)).bytes(),
    raw = gunzipSync(packed);
  const t = readTransfer(raw),
    n = t.keys.length,
    decode = decoder(t);
  const cached = await Bun.file(
    join(import.meta.dirname, `../.cache/sky-transfer/${map.id}.trace`)
  ).bytes();
  const trace = gunzipSync(cached.subarray(32));
  assert.equal(trace.readUInt32LE(), n, 'trace receiver count');
  const keys = arrayReader(trace, 8 + 4 * trace.readUInt32LE(4))(Uint32Array, n);
  assert.deepEqual(keys, t.keys, 'trace receiver order');
  const curves = arrayReader(trace, trace.byteLength - n * HOURS * 4)(Float32Array, n * HOURS);
  const dt = Float64Array.from(
    t.hours,
    (_, h): number => (t.hours[Math.min(HOURS - 1, h + 1)] - t.hours[Math.max(0, h - 1)]) / 2
  );
  const out = new Float32Array(HOURS),
    relative: number[] = [];
  let sse = 0,
    energy = 0,
    absolute = 0,
    signed = 0;
  for (let i = 0; i < n; i++) {
    decode(i, out);
    let error = 0,
      peak = 0,
      difference = 0;
    for (let h = 0; h < HOURS; h++) {
      const y = curves[i * HOURS + h],
        d = out[h] - y;
      peak = Math.max(peak, y);
      error += d * d;
      energy += dt[h] * y;
      difference += dt[h] * d;
    }
    sse += error;
    signed += difference;
    absolute += Math.abs(difference);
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
      relativeRmseP95: relative[Math.floor(relative.length * 0.95)],
      energyL1: absolute / energy,
      energyBias: signed / energy,
      rawBytes: raw.length,
      gzipBytes: packed.length,
    })
  );
}
