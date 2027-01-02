/**
 * Train the soldiers' network by letting it fight itself in the game's own code, without a browser.
 *
 *   bun tools/train.ts [--minutes 60] [--from file] [--out file] [--threads n] [--most 6]
 *   bun tools/train.ts versus a.bin b.bin [--most 6]     a's soldiers against b's lone player
 *
 * One fighter plays the player: the same body and network, with the player's health and guns.
 */
import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { parseArgs } from 'node:util';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

import { Grid } from '../src/ai/grid.ts';
import { CONTROLS, HIDDEN, Net, SCORES, shapes } from '../src/ai/net.ts';
import { blast, type Field, type Foe, INPUTS, Soldier, Squad, STEPS } from '../src/ai/soldier.ts';
import {
  GRENADE_FUSE,
  launchGrenade,
  type LiveGrenade,
  updateGrenades,
} from '../src/core/grenades.ts';
import { EventBus } from '../src/core/registry.ts';
import { Rng } from '../src/core/rng.ts';
import { type Motion, readMotion } from '../src/soldiers/puppet.ts';
import { loadCollision, physicsFor, readLevel } from './lib/world-collision.ts';
import { writeAtomic } from './lib/write-atomic.ts';

const BRAIN = new URL('../public/ai/brain.bin', import.meta.url).pathname;
const SIZE = shapes(INPUTS).reduce((a, b): number => a + b, 0);
/** Decisions each thread plays between lessons, and then finishes the fight; how many passes it
 * learns from them, and how many at once. */
const BATCH = 2048;
const ROOM = 2 * BATCH;
const PASSES = 3;
const SLICE = 256;
const DISCOUNT = 0.995;
const TRACE = 0.95;
const CLIP = 0.2;
const RATE = 1e-3;
const CURIOSITY = 0.003;
/** Older networks kept as opponents, and how often one plays a side. */
const PAST = 8;
const OLD = 0.3;
/** How often the player never leaves the spot, so that soldiers learn to come and get them. */
const CAMPERS = 0.25;
/** Reward for each metre closer to the enemy. It fades out by half-way: it only gets them walking. */
const LURE = 0.03;
const LONGEST = 75;
const STEP = 1 / 20;

const floats = (n: number): Float32Array => new Float32Array(new SharedArrayBuffer(n * 4));

/** Remembers what it chose and what came of it. */
class Learner extends Net {
  /** Where its decisions are in the batch, and what each was worth. */
  readonly trail: { at: number; reward: number }[] = [];
  constructor(
    weights: Float32Array,
    private readonly batch: Batch | null
  ) {
    super(weights, INPUTS);
  }
  private input: Float32Array = new Float32Array(0);
  private mayThrow = false;
  override run(input: Float32Array, mayThrow: boolean): void {
    super.run(input, mayThrow);
    this.input = input;
    this.mayThrow = mayThrow;
  }
  override draw(rng: Rng, picks: Uint8Array): void {
    super.draw(rng, picks);
    const { batch, odds } = this;
    if (!batch || batch.n >= ROOM) return;
    const at = batch.n++;
    batch.input.set(this.input, at * INPUTS);
    batch.pick.set(picks, at * CONTROLS.length);
    batch.mayThrow[at] = +this.mayThrow;
    batch.value[at] = this.out[SCORES];
    let chance = 0,
      first = 0;
    for (const [c, n] of CONTROLS.entries()) {
      chance += Math.log(odds[first + picks[c]]);
      first += n;
    }
    batch.chance[at] = chance;
    this.trail.push({ at, reward: 0 });
  }
  earn(reward: number): void {
    const last = this.trail.at(-1);
    if (last) last.reward += reward;
  }
  /** Spread what happened back over the decisions that led to it. */
  settle(batch: Batch): void {
    let next = 0,
      sum = 0;
    for (const { at, reward } of this.trail.reverse()) {
      sum = reward + DISCOUNT * (next + TRACE * sum) - batch.value[at];
      next = batch.value[at];
      batch.credit[at] = sum;
      batch.result[at] = sum + next;
    }
    this.trail.length = 0;
  }
}

class Camper extends Net {
  override draw(rng: Rng, picks: Uint8Array): void {
    super.draw(rng, picks);
    picks[0] = 0;
  }
}

class Batch {
  n = 0;
  readonly input: Float32Array;
  readonly pick: Uint8Array;
  readonly mayThrow: Uint8Array;
  readonly chance: Float32Array;
  readonly value: Float32Array;
  readonly credit: Float32Array;
  readonly result: Float32Array;
  constructor(size: number) {
    this.input = new Float32Array(size * INPUTS);
    this.pick = new Uint8Array(size * CONTROLS.length);
    this.mayThrow = new Uint8Array(size);
    this.chance = new Float32Array(size);
    this.value = new Float32Array(size);
    this.credit = new Float32Array(size);
    this.result = new Float32Array(size);
  }
}

interface Outcome {
  soldiers: number;
  won: boolean;
  lost: number;
  seconds: number;
  /** When a soldier first saw the player, or Infinity. */
  seen: number;
  /** The soldiers' rounds and hits by range, every ten metres, and their grenades. */
  shots: number[];
  hits: number[];
  grenades: number;
}

/** The real map, and everything a fight needs of the game. */
class World {
  private fight: {
    outcome: Outcome;
    soldiers: Soldier[];
    squads: Squad[];
    hit(target: Soldier, share: number): void;
  } | null = null;

  private constructor(
    readonly field: Field,
    readonly grenades: LiveGrenade[],
    readonly motion: Motion,
    readonly rng: Rng
  ) {
    const { phys, events } = field;
    phys.ctx = { rng, events, time: { alpha: 1 } };
    events.on('damage:dealt', ({ target, amount, point, incident, from }): void => {
      if (!(target instanceof Soldier) || !target.alive || !this.fight) return;
      const before = target.health;
      target.hurt(amount, point!, incident!);
      this.fight.hit(target, (before - Math.max(0, target.health)) / 100);
      // A bullet tells where it came from.
      if (from) target.squad.learn(from);
    });
    events.on('explosion', (e): void => {
      if (this.fight) blast(this.fight.soldiers, field, e);
    });
    const hear = (from: unknown, at: THREE.Vector3, loudness: number): void => {
      for (const s of this.fight?.squads ?? [])
        if (from instanceof Soldier && from.squad !== s) s.hear(at, loudness, rng);
    };
    events.on('shot:resolved', ({ shooter, from, target }): void => {
      const { fight } = this;
      if (!fight || !(shooter instanceof Soldier) || shooter.squad !== fight.squads[0]) return;
      const band = Math.min(3, Math.floor(from.distanceTo(shooter.aim) / 10));
      fight.outcome.shots[band]++;
      if (target) fight.outcome.hits[band]++;
    });
    events.on('weapon:fire', ({ actor, origin }): void => hear(actor, origin, 80));
    events.on('ai:footstep', ({ actor, position, gait }): void =>
      hear(actor, position, gait === 'run' ? STEPS.run : STEPS.walk)
    );
  }

  static async open(seed: number): Promise<World> {
    const level = readLevel(),
      phys = physicsFor(await loadCollision(level)),
      file = readFileSync(new URL('../public/models/soldiers/motion.glb', import.meta.url)),
      motion = readMotion(await new GLTFLoader().parseAsync(new Uint8Array(file).buffer, '')),
      [cos, , , , , , , , sin] = level.transform,
      spawns = level.spawns.map(
        ({ position: [x, y, z] }): THREE.Vector3 => new THREE.Vector3(x, y, z)
      ),
      grenades: LiveGrenade[] = [];
    const field: Field = {
      phys,
      events: new EventBus((type, error): void => {
        throw new Error(`in ${type}: ${String(error)}`);
      }),
      grid: new Grid(phys, spawns, { cos, sin }),
      grenades,
      hidden: (): boolean => false,
      toss(source, from, velocity): void {
        launchGrenade(
          grenades,
          { mesh: new THREE.Object3D(), fuse: GRENADE_FUSE, source },
          from,
          velocity,
          field,
          phys
        );
      },
    };
    return new World(field, grenades, motion, new Rng(seed));
  }

  private spot(): THREE.Vector3 {
    const { at, size } = this.field.grid;
    return new THREE.Vector3().fromArray(at, this.rng.int(0, size - 1) * 3);
  }

  /** `count` soldiers against one player, until either side is down or time is up. */
  play(count: number, soldierNet: () => Net, playerNet: () => Net, lure = 0): Outcome {
    const { field, motion, rng, grenades } = this,
      { phys } = field,
      home = this.spot(),
      foes: [Foe[], Foe[]] = [[], []],
      squads = [new Squad(field, foes[0]), new Squad(field, foes[1])],
      player = new Soldier(squads[1], playerNet(), rng, motion, home, rng.range(-3, 3));
    const full = (player.health = rng.range(100, 250));
    // People hit someone standing still two or three times as often as someone moving.
    player.skill = rng.range(0.3, 0.8);
    player.trail = rng.range(0.15, 0.3);
    player.power = rng.range(1, 3);
    player.grenades = rng.int(0, 2);
    foes[0].push(player);
    // Some start close, so that fighting is learned before searching.
    const [near, far] = rng.float() < 0.35 ? [6, 25] : [25, 70];
    for (let i = 0; i < count; i++) {
      let at = this.spot();
      for (let tries = 0; tries < 200; tries++, at = this.spot()) {
        const away = at.distanceTo(home);
        if (away > near && away < far) break;
      }
      foes[1].push(new Soldier(squads[0], soldierNet(), rng, motion, at, rng.range(-3, 3)));
    }
    const team = squads[0].members,
      everyone = [...team, player],
      earn = ({ net }: Soldier, reward: number): void => {
        if (net instanceof Learner) net.earn(reward);
      };
    const outcome: Outcome = {
      soldiers: count,
      won: false,
      lost: 0,
      seconds: 0,
      seen: Infinity,
      shots: [0, 0, 0, 0],
      hits: [0, 0, 0, 0],
      grenades: 0,
    };
    this.fight = {
      outcome,
      soldiers: everyone,
      squads,
      hit(target, share): void {
        if (target === player) {
          for (const s of team) earn(s, (0.5 * share * 100) / full);
          earn(player, (-0.3 * share * 100) / full);
        } else {
          // Dying needs no penalty: the dead cannot help to win.
          earn(target, -0.1 * share);
          earn(player, (0.3 * share + (target.alive ? 0 : 0.7)) / count);
        }
      },
    };
    const gaps = team.map((s): number => s.position.distanceTo(home));
    let t = 0;
    for (; t < LONGEST && player.alive && team.some((s): boolean => s.alive); t += STEP) {
      for (const s of squads) s.update(STEP);
      for (const s of everyone) s.update(STEP);
      if (lure)
        for (const [i, s] of team.entries()) {
          if (!s.alive) continue;
          const closer = gaps[i] - (gaps[i] = s.position.distanceTo(player.position));
          earn(s, lure * closer);
          earn(player, (lure * closer) / count);
        }
      if (grenades.length) {
        phys.fixedUpdate(STEP / 2);
        phys.fixedUpdate(STEP / 2);
        updateGrenades(grenades, STEP, field, phys);
      }
      if (outcome.seen === Infinity && team.some((s): boolean => s.alive && !!s.seeing))
        outcome.seen = t;
    }
    outcome.won = !player.alive;
    outcome.lost = team.filter((s): boolean => !s.alive).length;
    outcome.seconds = t;
    outcome.grenades = team.filter((s): boolean => !s.grenades).length;
    for (const s of team) earn(s, outcome.won ? 1 : 0);
    // The player has to clear the wave: running out of time is no better than dying.
    earn(player, player.alive && team.every((s): boolean => !s.alive) ? 0 : -0.7);
    for (const s of everyone) s.leave();
    for (const g of grenades) phys.removeRigidBody(g.body);
    grenades.length = 0;
    this.fight = null;
    return outcome;
  }
}

/** Adds the gradient of one slice of decisions to `grad`. */
class Teacher extends Net {
  private readonly grads: Float32Array[];
  private readonly score = new Float32Array(SCORES + 1);
  private readonly back = [new Float32Array(HIDDEN), new Float32Array(HIDDEN)];
  constructor(weights: Float32Array, grad: Float32Array) {
    super(weights, INPUTS);
    this.grads = new Net(grad, INPUTS).layers;
  }
  learn(batch: Batch, at: number, credit: number): void {
    const input = batch.input.subarray(at * INPUTS, (at + 1) * INPUTS),
      { score, odds, back, first, second, layers, grads } = this;
    this.run(input, batch.mayThrow[at] === 1);
    let chance = 0,
      start = 0;
    for (const [c, n] of CONTROLS.entries()) {
      chance += Math.log(Math.max(1e-9, odds[start + batch.pick[at * CONTROLS.length + c]]));
      start += n;
    }
    const ratio = Math.exp(chance - batch.chance[at]),
      // Past the clip there is nothing more to gain from moving this way.
      pull =
        (ratio > 1 + CLIP && credit > 0) || (ratio < 1 - CLIP && credit < 0) ? 0 : ratio * credit;
    start = 0;
    for (const [c, n] of CONTROLS.entries()) {
      const pick = batch.pick[at * CONTROLS.length + c];
      let mix = 0;
      for (let k = 0; k < n; k++)
        mix -= odds[start + k] * Math.log(Math.max(1e-9, odds[start + k]));
      for (let k = 0; k < n; k++) {
        const p = odds[start + k];
        score[start + k] =
          -pull * (+(k === pick) - p) + CURIOSITY * p * (Math.log(Math.max(1e-9, p)) + mix);
      }
      start += n;
    }
    score[SCORES] = 0.5 * (this.out[SCORES] - batch.result[at]);
    const down = (
      from: Float32Array,
      error: Float32Array,
      w: Float32Array,
      g: Float32Array,
      out: Float32Array | null
    ): void => {
      const n = error.length,
        last = from.length * n;
      for (let k = 0; k < n; k++) g[last + k] += error[k];
      for (let i = 0; i < from.length; i++) {
        const v = from[i];
        if (v === 0) {
          if (out) out[i] = 0;
          continue;
        }
        let sum = 0;
        for (let k = 0, j = i * n; k < n; k++) {
          sum += error[k] * w[j + k];
          g[j + k] += error[k] * v;
        }
        if (out) out[i] = sum;
      }
    };
    down(second, score, layers[2], grads[2], back[1]);
    down(first, back[1], layers[1], grads[1], back[0]);
    down(input, back[0], layers[0], grads[0], null);
  }
}

interface Shared {
  weights: Float32Array;
  past: Float32Array[];
  grad: Float32Array;
  most: number;
  seed: number;
}
type Job =
  { play: number; lure: number } | { learn: number } | { versus: Float32Array[]; fights: number };

async function work({ weights, past, grad, most, seed }: Shared): Promise<void> {
  const world = await World.open(seed),
    { rng } = world,
    teacher = new Teacher(weights, grad),
    batch = new Batch(ROOM),
    order = new Uint32Array(ROOM);
  parentPort!.on('message', (job: Job): void => {
    if ('versus' in job) {
      const [a, b] = job.versus,
        outcomes = Array.from({ length: job.fights }, (): Outcome =>
          world.play(
            rng.int(1, most),
            (): Net => new Net(a, INPUTS),
            (): Net => new Net(b, INPUTS)
          )
        );
      parentPort!.postMessage(outcomes);
    } else if ('play' in job) {
      batch.n = 0;
      const outcomes: Outcome[] = [];
      while (batch.n < BATCH) {
        const old =
            job.play && rng.float() < OLD ? past[rng.int(0, Math.min(PAST, job.play) - 1)] : null,
          oldSoldiers = old && rng.float() < 0.5,
          learners: Learner[] = [],
          learner = (): Net => {
            const l = new Learner(weights, batch);
            learners.push(l);
            return l;
          },
          veteran = (): Net => new Net(old!, INPUTS),
          camper = (): Net => new Camper(weights, INPUTS);
        outcomes.push(
          world.play(
            rng.int(1, most),
            oldSoldiers ? veteran : learner,
            rng.float() < CAMPERS ? camper : old && !oldSoldiers ? veteran : learner,
            job.lure
          )
        );
        for (const l of learners) l.settle(batch);
      }
      const credit = batch.credit.subarray(0, batch.n);
      let mean = 0,
        wide = 0;
      for (const c of credit) mean += c / batch.n;
      for (const c of credit) wide += (c - mean) ** 2 / batch.n;
      wide = Math.sqrt(wide) + 1e-6;
      for (let i = 0; i < batch.n; i++) credit[i] = (credit[i] - mean) / wide;
      parentPort!.postMessage(outcomes);
    } else {
      if (job.learn === 0) {
        for (let i = 0; i < batch.n; i++) order[i] = i;
        for (let i = batch.n - 1; i > 0; i--) {
          const k = rng.int(0, i);
          [order[i], order[k]] = [order[k], order[i]];
        }
      }
      grad.fill(0);
      for (let i = 0; i < SLICE; i++) {
        const at = order[job.learn * SLICE + i];
        teacher.learn(batch, at, batch.credit[at]);
      }
      parentPort!.postMessage(null);
    }
  });
  parentPort!.postMessage(null);
}

/** Small random weights; the scores start nearly even. */
function fresh(rng: Rng): Float32Array {
  const weights = floats(SIZE),
    { layers } = new Net(weights, INPUTS);
  for (const [l, [inputs, outputs]] of [
    [INPUTS, HIDDEN],
    [HIDDEN, HIDDEN],
    [HIDDEN, SCORES + 1],
  ].entries())
    for (let i = 0; i < inputs * outputs; i++)
      layers[l][i] = rng.gauss() * (l < 2 ? Math.sqrt(2 / inputs) : 0.01 / Math.sqrt(inputs));
  return weights;
}
function read(path: string): Float32Array {
  const weights = floats(SIZE);
  weights.set(new Float32Array(new Uint8Array(readFileSync(path)).buffer));
  return weights;
}

function report(outcomes: readonly Outcome[]): string {
  const mean = (of: (o: Outcome) => number, from = outcomes): number =>
      from.reduce((sum, o): number => sum + of(o), 0) / from.length,
    found = outcomes.filter((o): boolean => o.seen < Infinity),
    by = [1, 2, 3, 4, 5, 6].map((n): string => {
      const some = outcomes.filter((o): boolean => o.soldiers === n);
      return some.length ? `${n}:${(mean((o): number => +o.won, some) * 100).toFixed(0)}%` : '';
    }),
    accuracy = [0, 1, 2, 3].map((band): string => {
      const shots = mean((o): number => o.shots[band]);
      return `${((mean((o): number => o.hits[band]) / shots) * 100).toFixed(0)}% of ${shots.toFixed(0)}`;
    });
  return `soldiers win ${by.filter(Boolean).join(' ')} | unfinished ${(mean((o): number => +(!o.won && o.lost < o.soldiers)) * 100).toFixed(0)}% | ${mean((o): number => o.seconds).toFixed(0)}s | found ${((found.length / outcomes.length) * 100).toFixed(0)}% after ${mean((o): number => o.seen, found).toFixed(0)}s | hit ${accuracy.join(', ')} | ${mean((o): number => o.grenades).toFixed(1)} grenades`;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      minutes: { type: 'string', default: '60' },
      from: { type: 'string' },
      out: { type: 'string', default: BRAIN },
      threads: { type: 'string', default: String(Math.ceil(availableParallelism() * 0.75)) },
      most: { type: 'string', default: '6' },
      fights: { type: 'string', default: '600' },
      seed: { type: 'string', default: '1' },
    },
  });
  const threads = Number(values.threads),
    seed = Number(values.seed),
    weights = values.from ? read(values.from) : fresh(new Rng(seed)),
    past = Array.from({ length: PAST }, (): Float32Array => floats(SIZE)),
    grads = Array.from({ length: threads }, (): Float32Array => floats(SIZE));
  const workers = grads.map(
    (grad, i): Worker =>
      new Worker(new URL(import.meta.url), {
        workerData: {
          weights,
          past,
          grad,
          most: Number(values.most),
          seed: seed * 1000 + i,
        } satisfies Shared,
      })
  );
  const replies = <T>(): Promise<T[]> =>
      Promise.all(
        workers.map(
          (w): Promise<T> =>
            new Promise((done, fail): void => {
              w.once('message', (reply: T): void => {
                w.off('error', fail);
                done(reply);
              });
              w.once('error', fail);
            })
        )
      ),
    ask = <T>(job: Job): Promise<T[]> => {
      const answer = replies<T>();
      for (const w of workers) w.postMessage(job);
      return answer;
    };
  await replies();
  if (positionals[0] === 'versus') {
    const nets = positionals
      .slice(1, 3)
      .map((f): Float32Array => (f === 'fresh' ? fresh(new Rng(99)) : read(f)));
    console.info(
      report(
        (
          await ask<Outcome[]>({ versus: nets, fights: Math.ceil(Number(values.fights) / threads) })
        ).flat()
      )
    );
    process.exit(0);
  }
  const began = performance.now(),
    end = began + Number(values.minutes) * 60_000,
    slope = new Float32Array(SIZE),
    speed = new Float32Array(SIZE),
    sum = new Float32Array(SIZE);
  let steps = 0,
    recent: Outcome[] = [],
    said = began;
  for (let round = 0, kept = 0; performance.now() < end; round++) {
    const done = (performance.now() - began) / (end - began),
      left = Math.max(0.1, 1 - done),
      lure = LURE * Math.max(0, 1 - 2 * done);
    recent.push(...(await ask<Outcome[]>({ play: kept, lure })).flat());
    for (let pass = 0; pass < PASSES; pass++)
      for (let slice = 0; slice < BATCH / SLICE; slice++) {
        await ask({ learn: slice });
        sum.fill(0);
        for (const g of grads) for (let i = 0; i < SIZE; i++) sum[i] += g[i] / (SLICE * threads);
        let norm = 0;
        for (const g of sum) norm += g * g;
        const scale = Math.min(1, 0.5 / Math.sqrt(norm)),
          now = ++steps,
          rate = (RATE * left * Math.sqrt(1 - 0.999 ** now)) / (1 - 0.9 ** now);
        for (let i = 0; i < SIZE; i++) {
          const g = sum[i] * scale;
          slope[i] += 0.1 * (g - slope[i]);
          speed[i] += 0.001 * (g * g - speed[i]);
          weights[i] -= (rate * slope[i]) / (Math.sqrt(speed[i]) + 1e-8);
        }
      }
    if (round % 20 === 0) past[kept++ % PAST].set(weights);
    if (performance.now() - said < 15_000 && performance.now() < end) continue;
    said = performance.now();
    console.info(
      `${((said - began) / 60_000).toFixed(1)} min, ${(((round + 1) * BATCH * threads) / 1e6).toFixed(1)}M: ${report(recent)}`
    );
    recent = [];
    writeAtomic(values.out, new Uint8Array(new Float32Array(weights).buffer));
  }
  process.exit(0);
}

if (isMainThread) await main();
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only `main` starts workers
else await work(workerData as Shared);
