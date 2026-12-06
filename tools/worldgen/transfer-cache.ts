import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';

import type { StaticWorld } from '../../src/physics/bvh.ts';
import { hashFiles, sourceClosure } from '../lib/source-hash.ts';
import { HOURS, LOBES } from '../lib/transfer-chart.ts';
import type { TransferInputs, SkyConfig } from '../lib/transfer-format.ts';
import { writeAtomic } from '../lib/write-atomic.ts';
import { sampleTransfer, type TraceField } from './transfer-sample.ts';

const ROOT = join(import.meta.dirname, '../..');
export function traceKey(
  root: string,
  inputs: TransferInputs,
  { bounds, regions }: SkyConfig
): string {
  const { collisionAsset, transform, latitudeDeg, northAngleDeg, dayOfYear } = inputs;
  const sources = hashFiles(root, sourceClosure(root, ['tools/worldgen/transfer-sample.ts']));
  return createHash('sha256')
    .update(
      JSON.stringify([
        1,
        sources,
        collisionAsset,
        transform,
        bounds,
        regions,
        latitudeDeg,
        northAngleDeg,
        dayOfYear,
      ])
    )
    .digest('hex');
}
function unpack(raw: Buffer): TraceField {
  const n = raw.readUInt32LE(0);
  if (!n || raw.length !== 4 + n * (9 + 6 * LOBES + 4 * HOURS))
    throw new Error('invalid trace field dimensions');
  let at = 4;
  function take(bytes: number): ArrayBuffer {
    const data = Uint8Array.from(raw.subarray(at, at + bytes));
    at += bytes;
    return data.buffer;
  }
  return {
    keys: new Uint32Array(take(n * 4)),
    depth: new Int16Array(take(n * 2)),
    normals: new Uint8Array(take(n * 2)),
    surface: new Uint8Array(take(n)),
    sky: new Uint8Array(take(n * 6 * LOBES)),
    curves: new Float32Array(take(n * HOURS * 4)),
  };
}
export async function tracedField(
  w: StaticWorld,
  config: SkyConfig,
  inputs: TransferInputs
): Promise<TraceField> {
  const key = traceKey(ROOT, inputs, config);
  const file = join(ROOT, '.cache/sky-transfer', `${key}.gz`);
  if (existsSync(file)) {
    try {
      const field = unpack(gunzipSync(readFileSync(file), { maxOutputLength: 256 * 1024 * 1024 }));
      console.log(`[transfer] trace cache hit ${key}`);
      return field;
    } catch (err) {
      console.warn(`[transfer] rebuilding unreadable trace cache ${key}`, err);
    }
  }
  const field = await sampleTransfer(w, inputs.transform, config.bounds, config.regions);
  const header = Buffer.alloc(4);
  header.writeUInt32LE(field.keys.length);
  const data = [field.keys, field.depth, field.normals, field.surface, field.sky, field.curves];
  writeAtomic(
    file,
    gzipSync(
      Buffer.concat([
        header,
        ...data.map((v): Buffer => Buffer.from(v.buffer, v.byteOffset, v.byteLength)),
      ]),
      { level: 1 }
    )
  );
  console.log(`[transfer] saved trace cache ${key}`);
  return field;
}
