import { createHash } from 'node:crypto';

import { isRecord } from '../../src/core/guards.ts';
import {
  readTransfer,
  CONTEXTS,
  HEADER,
  VERSION,
  type TransferField,
} from '../../src/core/sky-transfer-format.ts';
import { SURFACE_NAMES } from '../../src/physics/surfaces.ts';
import { Celestial } from '../../src/sky/celestial.ts';
import { hashFiles, sourceClosure } from './source-hash.ts';
import { packArrays } from './transfer-arrays.ts';
import { LOBES, DEPTH_RANGE, coneWeight, type Region } from './transfer-constants.ts';
export {
  COORDS,
  CONTEXTS,
  GRID,
  GATES,
  FEATURES,
  TRANSFER_LIMIT,
  projectClock,
  liftFeatures,
  type Codes,
  type Network,
} from '../../src/core/sky-transfer-format.ts';
export const TRANSFER_GZIP_LIMIT = 8 * 1024 * 1024;
export interface SkyConfig {
  bounds: Region;
  regions: Region[];
}
export function skyConfigHash({ bounds, regions }: SkyConfig): string {
  return createHash('sha256')
    .update(JSON.stringify([bounds, regions]))
    .digest('hex');
}
export interface TransferInputs {
  collisionAsset: string;
  transform: readonly number[];
  skyConfigHash: string;
  bakeSourceHash: string;
  latitudeDeg: number;
  northAngleDeg: number;
  dayOfYear: number;
}
export function transferInputs(
  root: string,
  collisionAsset: string,
  transform: readonly number[],
  configHash: unknown
): TransferInputs {
  check(typeof configHash === 'string' && /^[a-f\d]{64}$/.test(configHash), 'skyConfigHash');
  const { latitudeDeg, northAngleDeg, dayOfYear } = new Celestial().site;
  return {
    collisionAsset,
    transform,
    skyConfigHash: configHash,
    bakeSourceHash: hashFiles(root, sourceClosure(root, ['tools/worldgen/transfer-bake.ts'])),
    latitudeDeg,
    northAngleDeg,
    dayOfYear,
  };
}
export interface Transfer extends TransferField {
  inputs: TransferInputs;
}
function check(ok: boolean, field: string): asserts ok {
  if (!ok) throw new Error(`invalid sky transfer ${field}`);
}
export function writeTransfer(t: Transfer): Buffer {
  const metadata = Buffer.from(JSON.stringify(t.inputs)),
    n = t.keys.length;
  const header = Buffer.alloc(HEADER);
  header.write('SKYT');
  header.writeUInt32LE(VERSION, 4);
  header.writeUInt32LE(n, 8);
  header.writeUInt32LE(metadata.length, 12);
  return packArrays([
    header,
    metadata,
    t.hours,
    t.mean,
    t.grid,
    t.projection,
    t.projectionScale,
    t.unit,
    t.gateScale,
    t.gateBias,
    t.gain,
    t.context,
    t.exponent,
    t.coordinates,
    t.keys,
    t.depth,
    t.normals,
    t.surface,
    t.sky,
  ]);
}
export function validateTransfer(bytes: Uint8Array, expected: TransferInputs): Transfer {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const field = readTransfer(bytes),
    { keys, hours, depth, surface, context, sky } = field,
    n = keys.length,
    at = HEADER + b.readUInt32LE(12);
  const stored: unknown = JSON.parse(b.toString('utf8', HEADER, at));
  check(isRecord(stored), 'metadata');
  for (const [field, value] of Object.entries(expected))
    check(JSON.stringify(stored[field]) === JSON.stringify(value), field + ' mismatch');
  check(
    hours.every((h, i): boolean => h >= 0 && h <= 24 && (!i || h > hours[i - 1])),
    'clock'
  );
  const areas = new Uint16Array(sky.buffer),
    weights = new Float16Array(sky.buffer);
  for (let i = 0; i < n; i++) {
    check(keys[i] >>> 29 < 6 && (i === 0 || keys[i] > keys[i - 1]), 'chart order');
    check(
      Math.abs(depth[i]) <= Math.round(32767 * DEPTH_RANGE) && surface[i] < SURFACE_NAMES.length,
      'surface'
    );
    check(context[i] < CONTEXTS, 'context index');
    let solidAngle = 0,
      total = 0;
    for (let j = 0; j < LOBES; j++) {
      const o = (i * LOBES + j) * 3;
      solidAngle += areas[o + 1];
      const weight = coneWeight(weights, i * LOBES + j);
      check(weight >= 0 && Number.isFinite(weight), 'cone weight');
      total += weight;
    }
    check(solidAngle <= 65535 + LOBES && total <= Math.PI + 0.005, 'cone integral');
  }
  return { inputs: expected, ...field };
}
