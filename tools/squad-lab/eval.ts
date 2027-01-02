/** Repeat identical starts to see how varied and effective a squad is, and record replays. */
import { NOWHERE } from '../../src/ai/squad-map.ts';
import type { Options } from '../../src/ai/squad-options.ts';
import type { Policy } from '../../src/ai/squad-policy.ts';
import { Rng } from '../../src/core/rng.ts';
import {
  APPROACHES,
  type Arena,
  Fight,
  type Setup,
  SQUAD,
  type Start,
  type Unit,
} from './fight.ts';
import { Script } from './script.ts';

const STARTS = 6;
const REPEATS = 30;
/** Seconds between the positions compared for variety, over the first 30. */
const SAMPLE = 3;

type Spot = [x: number, y: number, z: number];
/** One tick, for viewer.html. */
interface Frame {
  /** Everyone: where, facing, health, and flags for crouched, seeing, shooting and climbing. */
  u: [...Spot, yaw: number, hp: number, flags: number][];
  /** Where the squad thinks the player is. */
  b: [...Spot, weight: number][];
  /** Grenades, and whether they just went off. */
  g: [...Spot, boom: number][];
}
interface Played {
  fight: Fight;
  /** Each soldier's position every few seconds. */
  track: number[];
}

const round = (v: number, digits = 1): number => +v.toFixed(digits);
function spot({ map: { pos } }: Arena, p: number): Spot {
  return [round(pos[p * 3]), round(pos[p * 3 + 1]), round(pos[p * 3 + 2])];
}
/** Where a body is between two places. */
function midway({ map: { pos } }: Arena, u: Unit): Spot {
  const back = u.moving ? u.left / u.total : 0;
  const along = (k: number): number =>
    round(pos[u.to * 3 + k] + (pos[u.from * 3 + k] - pos[u.to * 3 + k]) * back);
  return [along(0), along(1), along(2)];
}

/** Everyone who is due makes up their mind, soldiers only once off a ladder; `note` hears of every pick a network makes. */
export function decide(
  fight: Fight,
  policies: readonly Policy[],
  script: Script | null,
  note?: (unit: number, pick: number) => void
): void {
  const { options } = fight;
  script?.watch();
  for (const [i, u] of fight.units.entries()) {
    if (!u.alive || fight.t < u.decideAt || (u.climbing && u.side === SQUAD)) continue;
    if (script && u.side === SQUAD) {
      script.decide(u);
      continue;
    }
    fight.think(u);
    const policy = policies[u.side];
    policy.weigh(options.context, options.inputs, options.count);
    const pick = policy.draw(options.count, fight.rng);
    note?.(i, pick);
    fight.act(u, pick);
  }
}

/** Play one fight, into `frames` when given. */
function play(
  arena: Arena,
  options: Options,
  policies: readonly Policy[],
  seed: number,
  setup: Setup,
  scripted: boolean,
  frames?: Frame[]
): Played {
  const fight = new Fight(arena, options, new Rng(seed), setup),
    script = scripted ? new Script(fight) : null,
    track: number[] = [];
  while (!fight.over) {
    decide(fight, policies, script);
    const shots = fight.units.map((u): number => u.shots);
    fight.step();
    if (fight.t <= 30 && fight.t % SAMPLE === 0)
      track.push(...fight.soldiers.map((u): number => u.place));
    const { now } = fight.sides[SQUAD].outlook;
    frames?.push({
      u: fight.units.map((u, i) => [
        ...midway(arena, u),
        round(u.yaw, 2),
        round(Math.max(0, u.hp), 0),
        u.stand | (+u.seeing << 1) | (+(u.shots > shots[i]) << 2) | (+u.climbing << 3),
      ]),
      b: Array.from({ length: now.count }, (_, k) => [
        ...spot(arena, now.place[k]),
        round(now.weight[k], 2),
      ]),
      g: [
        ...fight.grenades.map(({ place }): Frame['g'][number] => [...spot(arena, place), 0]),
        ...fight.blasts.map((p): Frame['g'][number] => [...spot(arena, p), 1]),
      ],
    });
  }
  return { fight, track };
}

/** A fixed, fair start: the player on a floor and the squad together in the street. */
function start({ map, ground, floors }: Arena, floor: number, seed: number): Start {
  const rng = new Rng(seed),
    player = rng.pick(floors[floor].places) ?? NOWHERE,
    fair = ground.filter((p): boolean => {
      const away = map.distance(p, player);
      return map.building[p] === 0 && away > 24 && away < 36;
    });
  return { player, squad: rng.pick(fair) ?? NOWHERE };
}

/** How many equally common approaches would be this unpredictable. */
function kinds(played: readonly Played[]): number {
  const count = new Float64Array(APPROACHES);
  for (const { fight } of played) count[fight.approach] += 1 / played.length;
  return Math.exp(count.reduce((sum, p): number => (p ? sum - p * Math.log(p) : sum), 0));
}
/** Mean metres between two repeats of the same start, soldier by soldier. */
function apart({ map }: Arena, played: readonly Played[]): number {
  let sum = 0,
    n = 0;
  for (const [i, a] of played.entries())
    for (const b of played.slice(i + 1))
      for (let k = 0; k < Math.min(a.track.length, b.track.length); k++, n++)
        sum += map.distance(a.track[k], b.track[k]);
  return sum / n;
}

/** One line for the hand-written squad and one for the learned one. */
export function evaluate(
  arena: Arena,
  options: Options,
  policies: readonly Policy[],
  floor: number,
  soldiers: number
): void {
  for (const scripted of [true, false]) {
    const starts = Array.from({ length: STARTS }, (_, s): Played[] => {
      const setup = { soldiers, floor, start: start(arena, floor, s), handicap: 1 };
      return Array.from({ length: REPEATS }, (__, k): Played =>
        play(arena, options, policies, s * 1000 + k, setup, scripted)
      );
    });
    const fights = starts.flat().map(({ fight }): Fight => fight),
      mean = (of: (f: Fight) => number): number =>
        fights.reduce((sum, f): number => sum + of(f), 0) / fights.length,
      share = (of: (f: Fight) => boolean): string =>
        `${(mean((f): number => +of(f)) * 100).toFixed(0).padStart(3)}%`,
      each = (of: (played: readonly Played[]) => number): string =>
        (starts.reduce((sum, s): number => sum + of(s), 0) / STARTS).toFixed(1);
    console.info(
      arena.floors[floor].name.padEnd(8),
      scripted ? 'scripted' : 'learned ',
      `win ${share((f): boolean => !f.player.alive)}`,
      `timeout ${share((f): boolean => f.player.alive && f.living > 0)}`,
      `lost ${mean((f): number => soldiers - f.living).toFixed(1)}`,
      `${mean((f): number => f.t).toFixed(0)}s`,
      `| by 30s: on the player's floor ${share((f): boolean => f.approach >= 8)}`,
      `high ${share((f): boolean => (f.approach & 4) > 0)}`,
      `grenade ${share((f): boolean => (f.approach & 2) > 0)}`,
      `around ${share((f): boolean => (f.approach & 1) > 0)}`,
      `| approaches ${each(kinds)} apart ${each((p): number => apart(arena, p))}m`
    );
  }
}

/** Fights from the same start, hand-written and learned squads side by side, for viewer.html. */
export function replay(
  arena: Arena,
  options: Options,
  policies: readonly Policy[],
  floors: readonly number[],
  each: number,
  soldiers: number
): object[] {
  return floors.flatMap((floor): object[] =>
    [true, false].flatMap((scripted): object[] =>
      Array.from({ length: each }, (_, k): object => {
        const setup = { soldiers, floor, start: start(arena, floor, 1), handicap: 1 },
          frames: Frame[] = [],
          { fight } = play(arena, options, policies, 900 + k, setup, scripted, frames);
        return {
          floor: arena.floors[floor].name,
          ai: scripted ? 'scripted' : 'learned',
          run: k + 1,
          end: !fight.player.alive ? 'player down' : fight.living ? 'time up' : 'squad down',
          lost: soldiers - fight.living,
          frames,
        };
      })
    )
  );
}
