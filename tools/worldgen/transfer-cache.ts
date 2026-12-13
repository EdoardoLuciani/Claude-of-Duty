import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';

import { arrayReader } from '../../src/core/packed-planes.ts';
import { SCATTER_BYTES } from '../../src/core/sky-transfer-grid.ts';
import { HOURS, LOBES } from '../../src/core/sky-transfer-grid.ts';
import type { StaticWorld } from '../../src/physics/bvh.ts';
import { hashFiles, sourceClosure } from '../lib/source-hash.ts';
import { packArrays } from '../lib/transfer-arrays.ts';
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
    read = arrayReader(raw, 8);
  return {
    clips: read(Uint32Array, raw.readUInt32LE(4)),
    keys: read(Uint32Array, n),
    depth: read(Int16Array, n),
    normals: read(Uint8Array, 2 * n),
    surface: read(Uint8Array, n),
    support: read(Uint16Array, n),
    sky: read(Uint8Array, n * 6 * LOBES),
    scatter: read(Uint8Array, n * SCATTER_BYTES),
    curves: read(Float32Array, n * HOURS),
  };
}
/** One atomic slot per map and product: a stale key is replaced along with its payload. */
export async function cachedProduct(
  file: string,
  key: Buffer,
  make: () => Promise<Buffer>,
  reuse = true
): Promise<Buffer> {
  const path = join(ROOT, '.cache/sky-transfer', file);
  if (reuse && existsSync(path)) {
    const stored = readFileSync(path);
    if (stored.subarray(0, key.length).equals(key)) {
      console.log(`[transfer] reused cached ${file}`);
      return stored.subarray(key.length);
    }
  }
  const payload = await make();
  writeAtomic(path, Buffer.concat([key, payload]));
  return payload;
}
export async function tracedField(
  map: string,
  w: StaticWorld,
  config: Charts,
  inputs: TransferInputs,
  clock: Clock
): Promise<TraceField> {
  const key = Buffer.from(traceKey(ROOT, inputs, config, clock), 'hex');
  let field: TraceField | undefined;
  const stored = await cachedProduct(map + '.trace', key, async (): Promise<Buffer> => {
    field = await sampleTransfer(
      w,
      inputs.transform,
      config.bounds,
      config.regions,
      clock.directions
    );
    const header = Buffer.alloc(8);
    header.writeUInt32LE(field.clips.length, 4);
    header.writeUInt32LE(field.keys.length);
    const body = packArrays([
      header,
      field.clips,
      field.keys,
      field.depth,
      field.normals,
      field.surface,
      field.support,
      field.sky,
      field.scatter,
      field.curves,
    ]);
    return gzipSync(body, { level: 1 });
  });
  return field ?? unpack(gunzipSync(stored));
}
