#!/usr/bin/env bun
/** Score the shipped VQ or field on its own FP32 trace. --holdout refits a
 * separate field and never publishes it. --no-grid is a matched-budget ablation. */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { arrayReader } from '../src/core/packed-planes.ts';
import { PLAYABLE_MAPS } from '../src/core/playable-maps.ts';
import { PATCH, PATCHES, readTransfer, WORDS } from '../src/core/sky-transfer-format.ts';
import { HOURS } from '../src/core/sky-transfer-grid.ts';
import { CONTROLS, fieldSites, solarPhase, STATIC } from '../src/core/solar-field.ts';
import { parseWorldManifest } from './lib/model-metadata-parse.ts';
import { fieldControls, fieldResponse, fitSolarField } from './worldgen/solar-field-fit.ts';
import { fitTransfer } from './worldgen/transfer-codec.ts';

function hash(x: number): number {
  x = Math.imul(x ^ (x >>> 16), 0x21f0aaad);
  x = Math.imul(x ^ (x >>> 15), 0x735a2d97);
  return (x ^ (x >>> 15)) >>> 0;
}
const root = join(import.meta.dirname, '..'),
  split = process.argv.includes('--holdout'),
  gap = process.argv.includes('--hour-gap'),
  grid = !process.argv.includes('--no-grid'),
  native = process.argv.includes('--native');
assert(!(split && native), 'native readback is of the published field, not the withheld fit');
assert(split || (grid && !gap), '--no-grid and --hour-gap modify the withheld fit');
for (const map of PLAYABLE_MAPS) {
  const dir = join(root, 'public/models/world', map.bundleDirectory),
    meta = parseWorldManifest(await Bun.file(join(dir, 'level.json')).json()),
    bytes = await Bun.file(join(dir, meta.assets.sky)).bytes(),
    raw = gunzipSync(bytes),
    asset = readTransfer(raw),
    cached = await Bun.file(join(root, '.cache/sky-transfer', map.id + '.trace')).bytes(),
    trace = gunzipSync(cached.subarray(32)),
    n = asset.keys.length,
    { hours } = asset;
  assert.equal(trace.readUInt32LE(), n);
  assert.deepEqual(
    arrayReader(trace, 8 + 4 * trace.readUInt32LE(4))(Uint32Array, n),
    asset.keys,
    'trace receiver order'
  );
  const curves = arrayReader(trace, trace.length - n * HOURS * 4)(Float32Array, n * HOURS),
    sites = fieldSites(asset),
    rows = Uint32Array.from(asset.keys, (_, i): number => i),
    knots = Array.from(hours, (_, j): number => j),
    subset = asset.keys.map((key, i): number => {
      if (!split) return 0;
      // Hold entire 4m cubes across faces/layers out first. On the rest,
      // receivers at the same chart address must stay on the same side.
      const x = Math.floor(sites.features[i * STATIC] * 16),
        y = Math.floor(sites.features[i * STATIC + 1] * 4),
        z = Math.floor(sites.features[i * STATIC + 2] * 16);
      return hash(Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) % 16 ===
        1
        ? 2
        : Number(hash(key) % 8 === 3);
    }),
    train = rows.filter((i): boolean => !subset[i]),
    withheld = knots.map(
      (j): boolean => split && (gap ? hours[j] >= 14.5 && hours[j] <= 16.5 : j % 8 === 3)
    ),
    times = knots.filter((j): boolean => !withheld[j]);
  let model = 'network' in asset ? { grid: asset.grid, network: asset.network } : null,
    fitSeconds: number | undefined;
  if (split || process.argv.includes('--fit')) {
    Bun.gc(true);
    const start = performance.now();
    if (split || 'network' in asset) {
      model = fitSolarField({ ...asset, curves }, hours, { rows: train, times, learnGrid: grid });
      fitSeconds = (performance.now() - start) / 1000;
      if (!split && 'network' in asset) {
        assert.deepEqual(model.network, asset.network);
        assert.deepEqual(model.grid, asset.grid);
      }
    } else {
      const fit = fitTransfer(curves, hours);
      fitSeconds = (performance.now() - start) / 1000;
      assert.deepEqual(fit.table, asset.table);
      assert.deepEqual(fit.codes, asset.codes);
      assert.deepEqual(fit.gain, asset.gain);
    }
  }
  const gpu = native
      ? new Float16Array(
          await Bun.file(join(root, '.cache/solar-field', meta.assets.sky + '.f16')).arrayBuffer()
        )
      : null,
    stride = gpu ? gpu.length / CONTROLS : 0;
  if (gpu)
    assert(model && stride >= n && stride - n < 512, 'expected padded native control texture');
  const condition = model && fieldControls(model, sites),
    controls = new Float32Array(CONTROLS),
    phases = Array.from(hours, (h): number => solarPhase(h, hours)),
    dt = hours.map(
      (_, j): number => (hours[Math.min(j + 1, HOURS - 1)] - hours[Math.max(j - 1, 0)]) / 2
    ),
    rel: number[] = [],
    sums = new Float64Array(6),
    counts = new Uint32Array(6),
    meanDay = new Float64Array(HOURS);
  if (split) {
    for (const i of train)
      for (const j of times) meanDay[j] += curves[i * HOURS + j] / train.length;
    for (const j of knots)
      if (withheld[j]) {
        const lo = times.findLast((k): boolean => k < j)!,
          hi = times.find((k): boolean => k > j)!;
        meanDay[j] =
          meanDay[lo] +
          ((meanDay[hi] - meanDay[lo]) * (hours[j] - hours[lo])) / (hours[hi] - hours[lo]);
      }
  }
  let sse = 0,
    l1 = 0,
    energy = 0,
    meanError = 0,
    maxControlError = 0;
  for (let i = 0; i < n; i++) {
    condition?.(i, controls);
    if (gpu)
      for (let c = 0; c < CONTROLS; c++) {
        const actual = gpu[4 * ((c >> 2) * stride + i) + (c & 3)];
        maxControlError = Math.max(maxControlError, Math.abs(actual - controls[c]));
        controls[c] = actual;
      }
    let delta = 0,
      peak = 0,
      err = 0;
    for (let j = 0; j < HOURS; j++) {
      const tile = Math.floor(j / PATCH),
        y = condition
          ? fieldResponse(controls, phases[j])
          : 'table' in asset
            ? (asset.gain[i] *
                asset.table[
                  (tile * WORDS + asset.codes[i * PATCHES + tile]) * PATCH + (j % PATCH)
                ]) **
              2
            : NaN,
        x = curves[i * HOURS + j],
        e = y - x,
        group = subset[i] + 3 * Number(withheld[j]);
      peak = Math.max(x, peak);
      err += e * e;
      delta += dt[j] * e;
      energy += dt[j] * x;
      sums[group] += e * e;
      counts[group]++;
      if (subset[i]) meanError += (meanDay[j] - x) ** 2;
    }
    l1 += Math.abs(delta);
    sse += err;
    if (peak) rel.push(Math.sqrt(err / HOURS) / peak);
  }
  rel.sort((a, b): number => a - b);
  console.log(
    JSON.stringify({
      map: map.id,
      model: model ? 'field' : 'vq',
      traceKey: Buffer.from(cached.subarray(0, 32)).toString('hex'),
      receivers: n,
      active: rel.length,
      rmse: Math.sqrt(sse / (n * HOURS)),
      p95: rel[Math.floor(rel.length * 0.95)],
      energyL1: l1 / energy,
      fitSeconds,
      ...(gpu ? { maxControlError } : {}),
      ...(split
        ? {
            grid,
            gap,
            train: train.length,
            times: times.length,
            meanDayOnUnseenSites: Math.sqrt(meanError / ((n - train.length) * HOURS)),
            subsets: Object.fromEntries(
              [
                'train',
                'unseenReceiver',
                'unseenBlock',
                'unseenTime',
                'unseenReceiverAndTime',
                'unseenBlockAndTime',
              ].map((name, j): [string, { samples: number; rmse: number }] => [
                name,
                { samples: counts[j], rmse: Math.sqrt(sums[j] / counts[j]) },
              ])
            ),
          }
        : { raw: raw.length, gzip: bytes.length }),
    })
  );
}
