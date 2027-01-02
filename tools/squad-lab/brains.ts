/** The networks of both sides, as kept in brains.bin: two that decide, then two that estimate. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { SquadMap } from '../../src/ai/squad-map.ts';
import { Policy, splitLayers, SQUAD_WEIGHTS } from '../../src/ai/squad-policy.ts';
import { readLevel } from '../lib/world-collision.ts';
import { writeAtomic } from '../lib/write-atomic.ts';
import { Arena } from './fight.ts';
import { VALUE_WEIGHTS } from './learn.ts';

const root = join(import.meta.dir, '../..');
export const SHIPPED = join(import.meta.dir, 'brains.bin');
const SIZES = [SQUAD_WEIGHTS, SQUAD_WEIGHTS, VALUE_WEIGHTS, VALUE_WEIGHTS];

/** Every weight in memory that threads share. */
export function emptyBrains(): Float32Array[] {
  return SIZES.map((size): Float32Array => new Float32Array(new SharedArrayBuffer(size * 4)));
}
export function readBrains(path: string): Float32Array[] {
  const file = new Float32Array(new Uint8Array(readFileSync(path)).buffer);
  const brains = emptyBrains();
  let at = 0;
  for (const weights of brains) weights.set(file.subarray(at, (at += weights.length)));
  if (at !== file.length) throw new Error(`${path} was trained for another network`);
  return brains;
}
export function writeBrains(path: string, brains: readonly Float32Array[]): void {
  const bytes = brains.map((w): Uint8Array => new Uint8Array(w.buffer));
  writeAtomic(path, Buffer.concat(bytes));
}
/** Who decides for the squad and for the player. */
export const deciders = (brains: readonly Float32Array[]): Policy[] =>
  brains.slice(0, 2).map((weights): Policy => new Policy(splitLayers(Float64Array.from(weights))));

/** The game's map, in memory that threads share. */
export function readMap(): SquadMap {
  const file = gunzipSync(readFileSync(join(root, 'public/models/squads/squads.bin.gz')));
  const shared = new Uint8Array(new SharedArrayBuffer(file.length));
  shared.set(file);
  return new SquadMap(shared.buffer);
}
export function makeArena(map: SquadMap): Arena {
  return new Arena(map, readLevel().buildings?.map(({ spec }): string => spec.id) ?? []);
}
