/** The networks of both sides, as kept in brains.bin: two that decide, then two that estimate. */
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { SquadMap } from '../../src/ai/squad-map.ts';
import { Policy, splitLayers, SQUAD_WEIGHTS } from '../../src/ai/squad-policy.ts';
import { Arena } from './fight.ts';
import { VALUE_WEIGHTS } from './learn.ts';

const root = join(import.meta.dir, '../..');
export const SHIPPED = join(import.meta.dir, 'brains.bin');
const SIZES = [SQUAD_WEIGHTS, SQUAD_WEIGHTS, VALUE_WEIGHTS, VALUE_WEIGHTS];

/** Every weight in memory that threads share. */
export function emptyBrains(): Float64Array[] {
  return SIZES.map((size): Float64Array => new Float64Array(new SharedArrayBuffer(size * 8)));
}
export function readBrains(path: string): Float64Array[] {
  const file = new Float32Array(new Uint8Array(readFileSync(path)).buffer);
  const brains = emptyBrains();
  let at = 0;
  for (const weights of brains) weights.set(file.subarray(at, (at += weights.length)));
  if (at !== file.length) throw new Error(`${path} was trained for another network`);
  return brains;
}
export function writeBrains(path: string, brains: readonly Float64Array[]): void {
  const bytes = brains.map((w): Uint8Array => new Uint8Array(Float32Array.from(w).buffer));
  writeFileSync(`${path}.new`, Buffer.concat(bytes));
  renameSync(`${path}.new`, path);
}
/** Who decides for the squad and for the player. */
export const deciders = (brains: readonly Float64Array[]): Policy[] =>
  brains.slice(0, 2).map((weights): Policy => new Policy(splitLayers(weights)));

/** The game's map, in memory that threads share. */
export function readMap(): SquadMap {
  const file = gunzipSync(readFileSync(join(root, 'public/models/squads/squads.bin.gz')));
  const shared = new Uint8Array(new SharedArrayBuffer(file.length));
  shared.set(file);
  return new SquadMap(shared.buffer);
}
export function makeArena(map: SquadMap): Arena {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- tools/validate-world-assets.ts validates it
  const level = JSON.parse(readFileSync(join(root, 'public/models/world/level.json'), 'utf8')) as {
    buildings: { spec: { id: string } }[];
  };
  return new Arena(
    map,
    level.buildings.map(({ spec }): string => spec.id)
  );
}
