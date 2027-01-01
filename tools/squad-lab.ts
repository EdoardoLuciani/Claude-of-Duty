/**
 * Train the soldiers' network, compare it with the hand-written squad it replaced, or watch both
 * fight. See tools/squad-lab/README.md.
 *
 *   bun tools/squad-lab.ts train [--millions 20] [--resume brains] [--out brains] [--threads n]
 *                                [--novelty 0.3] [--seed 1]
 *   bun tools/squad-lab.ts eval [--brains file] [--floor W5,E1@7m] [--soldiers 4]
 *   bun tools/squad-lab.ts replay [--brains file] [--floor W5] [--soldiers 4] [--each 6]
 *                                 [--out page]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';

import { Options } from '../src/ai/squad-options.ts';
import { deciders, makeArena, readBrains, readMap, SHIPPED } from './squad-lab/brains.ts';
import { evaluate, replay } from './squad-lab/eval.ts';
import { CROWD } from './squad-lab/fight.ts';
import { floorplan } from './squad-lab/floorplan.ts';
import { train } from './squad-lab/train.ts';

const LAB = join(import.meta.dir, '../.cache/squad-lab');
const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    millions: { type: 'string', default: '20' },
    threads: { type: 'string', default: String(Math.ceil(availableParallelism() * 0.75)) },
    novelty: { type: 'string', default: '0.3' },
    seed: { type: 'string', default: '1' },
    resume: { type: 'string' },
    brains: { type: 'string', default: SHIPPED },
    floor: { type: 'string' },
    soldiers: { type: 'string', default: '4' },
    each: { type: 'string', default: '6' },
    out: { type: 'string' },
  },
});
const command = positionals[0];

if (command === 'train') {
  const out = args.out ?? join(LAB, 'brains.bin');
  mkdirSync(dirname(out), { recursive: true });
  await train({
    millions: Number(args.millions),
    threads: Number(args.threads),
    novelty: Number(args.novelty),
    seed: Number(args.seed),
    resume: args.resume,
    out,
  });
  console.info(`wrote ${out}`);
} else if (command === 'eval' || command === 'replay') {
  const map = readMap(),
    arena = makeArena(map),
    options = new Options(map),
    policies = deciders(readBrains(args.brains)),
    soldiers = Number(args.soldiers),
    wanted = args.floor?.split(',') ?? (command === 'eval' ? [''] : ['W5']),
    floors = arena.floors.flatMap(({ name }, i): number[] =>
      wanted.some((w): boolean => name.includes(w)) ? [i] : []
    );
  if (!(soldiers >= 1 && soldiers <= CROWD)) throw new Error(`1 to ${CROWD} soldiers can fight`);
  if (!floors.length)
    throw new Error(
      `no such floor; there are ${arena.floors.map((f): string => f.name).join(' ')}`
    );
  if (command === 'eval')
    for (const floor of floors) evaluate(arena, options, policies, floor, soldiers);
  else {
    const fights = replay(arena, options, policies, floors, Number(args.each), soldiers),
      page = readFileSync(join(import.meta.dir, 'squad-lab/viewer.html'), 'utf8'),
      data = JSON.stringify({ fights, plan: await floorplan(map) }),
      out = args.out ?? join(LAB, 'replays.html');
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(
      out,
      page.replace('/*DATA*/ null', (): string => data)
    );
    console.info(`open ${out}`);
  }
} else throw new Error('say train, eval or replay');
