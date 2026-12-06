import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';

import type { StaticWorld } from '../../src/physics/bvh.ts';
import { hashFiles, sourceClosure } from '../lib/source-hash.ts';
import { packArrays, arrayReader } from '../lib/transfer-arrays.ts';
import { HOURS, LOBES } from '../lib/transfer-constants.ts';
import type { TransferInputs, SkyConfig } from '../lib/transfer-format.ts';
import { writeAtomic } from '../lib/write-atomic.ts';
import type { sunClock } from './transfer-clock.ts';
import { sampleTransfer, type TraceField } from './transfer-sample.ts';

const ROOT = join(import.meta.dirname, '../..');
type Charts = Pick<SkyConfig, 'bounds' | 'regions'>;
type Clock = ReturnType<typeof sunClock>;
export function traceKey(
  root: string,
  { bakeSourceHash: _codec, skyConfigHash: _config, ...geometry }: TransferInputs,
  { bounds, regions }: Charts,
  { hours, directions }: Clock
): string {
  const sources = hashFiles(root, sourceClosure(root, ['tools/worldgen/transfer-cache.ts']));
  return createHash('sha256')
    .update(JSON.stringify([sources, geometry, bounds, regions]))
    .update(hours)
    .update(directions)
    .digest('hex');
}
function unpack(raw: Buffer): TraceField {
  const n = raw.readUInt32LE(),
    read = arrayReader(raw, 4);
  return {
    keys: read(Uint32Array, n),
    depth: read(Int16Array, n),
    normals: read(Uint8Array, 2 * n),
    surface: read(Uint8Array, n),
    sky: read(Uint8Array, n * 6 * LOBES),
    curves: read(Float32Array, n * HOURS),
  };
}
export async function tracedField(
  map: string,
  w: StaticWorld,
  config: Charts,
  inputs: TransferInputs,
  clock: Clock
): Promise<TraceField & { hours: Float32Array }> {
  const key = Buffer.from(traceKey(ROOT, inputs, config, clock), 'hex');
  // One atomic slot per map: replacing a stale key also drops its field.
  const file = join(ROOT, '.cache/sky-transfer', map + '.trace');
  if (existsSync(file)) {
    const stored = readFileSync(file);
    if (stored.subarray(0, key.length).equals(key)) {
      console.log(`[transfer] trace cache hit ${map}`);
      return { ...unpack(gunzipSync(stored.subarray(key.length))), hours: clock.hours };
    }
  }
  const field = await sampleTransfer(
    w,
    inputs.transform,
    config.bounds,
    config.regions,
    clock.directions
  );
  const header = Buffer.alloc(4);
  header.writeUInt32LE(field.keys.length);
  const body = packArrays([
    header,
    field.keys,
    field.depth,
    field.normals,
    field.surface,
    field.sky,
    field.curves,
  ]);
  writeAtomic(file, Buffer.concat([key, gzipSync(body, { level: 1 })]));
  console.log(`[transfer] saved trace cache ${map}`);
  return { ...field, hours: clock.hours };
}
