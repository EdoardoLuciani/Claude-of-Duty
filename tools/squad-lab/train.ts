/**
 * Self-play: the squad and the player fight on every core, each fight is scored, and both
 * networks move towards what paid off (PPO). Threads share the map, the weights and everything
 * they record, and get their jobs by message.
 */
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';

import { SquadMap } from '../../src/ai/squad-map.ts';
import { Options } from '../../src/ai/squad-options.ts';
import {
  CONTEXT,
  MAX_OPTIONS,
  OPTION,
  splitLayers,
  SQUAD_WEIGHTS,
} from '../../src/ai/squad-policy.ts';
import { Rng } from '../../src/core/rng.ts';
import { emptyBrains, makeArena, readBrains, readMap, writeBrains } from './brains.ts';
import { decide } from './eval.ts';
import { DT, Fight, PLAYER, SQUAD, TRUTH } from './fight.ts';
import { Learner, scatter, Steps, Value, valueLayers } from './learn.ts';

/** Decisions by soldiers in a round, how often each is learned from, and how many at a time. */
const ROUND = 120_000;
const PASSES = 2;
const BATCH = 8192;
/** What a reward is worth a second later, and how far surprises reach back. */
const DISCOUNT = 0.98;
const TRACE = 0.95;
/** How far one round may move the chance of a choice. */
const CLIP = 0.2;
/** Earlier players stay in the mix, a copy every so many rounds, so the squad cannot forget. */
const PAST = 12;
const PAST_EVERY = 15;
/** Chance that a fight is against an earlier player. */
const OLD_PLAYER = 0.35;
/** Chance that the player keeps to one floor. */
const CAMPING = 0.6;
const SQUADS = [1, 1, 2, 2, 3, 3, 4, 4, 5, 6] as const;
/** The player's aim error is somewhere around the recorded one. */
const HANDICAP = [0.6, 1.5] as const;
const REPORT_EVERY = 10;

/** One side's decisions in a round, as one thread recorded them. */
interface Batch {
  context: Float32Array;
  truth: Float32Array;
  /** The options of all decisions one after another, where each one's start and their number. */
  options: Float32Array;
  start: Uint32Array;
  count: Uint8Array;
  pick: Uint8Array;
  /** Logarithm of the chance the pick had. */
  chance: Float32Array;
  /** How the fight was expected to go, how it did, and the difference as credited to the pick. */
  value: Float32Array;
  result: Float32Array;
  credit: Float32Array;
}
interface Shared {
  map: SquadMap;
  brains: Float32Array[];
  past: Float32Array[];
  batches: [Batch, Batch][];
  /** Slopes by thread, for deciding and for estimating. */
  grads: [Float32Array, Float32Array][];
  /** Every decision of the side that is learning, in random order: thread and index. */
  order: Uint32Array;
}
interface PlayJob {
  seed: number;
  want: number;
  /** Earlier players there are. */
  past: number;
}
interface LearnJob {
  side: number;
  from: number;
  to: number;
  mean: number;
  deviation: number;
  entropy: number;
}
interface Outcome {
  soldiers: number;
  won: boolean;
  lost: number;
  seconds: number;
}
type Played = { outcomes: Outcome[]; decisions: [number, number] };

/** Index bits of a decision's place in `Shared.order`. */
const INDEX = 20;

const shared = <T>(
  View: { new (buffer: SharedArrayBuffer): T; BYTES_PER_ELEMENT: number },
  length: number
): T => new View(new SharedArrayBuffer(length * View.BYTES_PER_ELEMENT));

function makeBatch(size: number): Batch {
  return {
    context: shared(Float32Array, size * CONTEXT),
    truth: shared(Float32Array, size * TRUTH),
    options: shared(Float32Array, size * MAX_OPTIONS * OPTION),
    start: shared(Uint32Array, size),
    count: shared(Uint8Array, size),
    pick: shared(Uint8Array, size),
    chance: shared(Float32Array, size),
    value: shared(Float32Array, size),
    result: shared(Float32Array, size),
    credit: shared(Float32Array, size),
  };
}

interface Duty {
  shared: Shared;
  me: number;
  threads: number;
}
function work({ shared: all, me, threads }: Duty): void {
  // Cloning keeps the shared arrays but not the class.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const map = Object.setPrototypeOf(all.map, SquadMap.prototype) as SquadMap;
  const arena = makeArena(map),
    options = new Options(map),
    policies = all.brains.slice(0, 2).map((w): Learner => new Learner(w)),
    values = all.brains.slice(2).map((w): Value => new Value(w)),
    past = all.past.map((w): Learner => new Learner(w)),
    batches = all.batches[me],
    [policyGrad, valueGrad] = all.grads[me];

  /** Play whole fights until the soldiers have made `want` decisions. */
  function play({ seed, want, past: olds }: PlayJob): Played {
    const rng = new Rng(seed),
      outcomes: Outcome[] = [],
      decisions: [number, number] = [0, 0],
      used = [0, 0];
    while (decisions[SQUAD] < want) {
      const floor = rng.float() < CAMPING ? rng.int(0, arena.floors.length - 1) : undefined,
        soldiers = rng.pick(SQUADS),
        old = olds && rng.float() < OLD_PLAYER ? past[rng.int(0, olds - 1)] : null;
      const fight = new Fight(arena, options, rng, {
          soldiers,
          floor,
          handicap: rng.range(...HANDICAP),
        }),
        { units, player } = fight,
        runs = units.map((): { at: number; reward: number; seconds: number }[] => []),
        deciding = [policies[SQUAD], old ?? policies[PLAYER]];
      while (!fight.over) {
        decide(fight, deciding, (i, pick): void => {
          const { side } = units[i],
            policy = deciding[side],
            { count } = options;
          if (policy === old) return;
          const batch = batches[side],
            at = decisions[side]++;
          if (at >= batch.pick.length) throw new Error('a batch is full');
          batch.context.set(options.context, at * CONTEXT);
          batch.truth.set(fight.truth, at * TRUTH);
          batch.options.set(options.inputs.subarray(0, count * OPTION), used[side]);
          batch.start[at] = used[side];
          batch.count[at] = count;
          batch.pick[at] = pick;
          batch.chance[at] = Math.log(Math.max(1e-8, policy.chances[pick]));
          batch.value[at] = values[side].estimate(options.context, fight.truth);
          used[side] += count * OPTION;
          runs[i].push({ at, reward: 0, seconds: 0 });
        });
        fight.step();
        for (const [i, u] of units.entries()) {
          const last = runs[i].at(-1);
          if (last) {
            last.reward += u.reward * DISCOUNT ** last.seconds;
            last.seconds += DT;
          }
          u.reward = 0;
        }
      }
      for (const [i, run] of runs.entries()) {
        const { value, result, credit } = batches[units[i].side];
        let next = 0,
          sum = 0;
        for (const { at, reward, seconds } of run.reverse()) {
          const discount = DISCOUNT ** seconds;
          sum = reward + discount * (next + TRACE ** seconds * sum) - value[at];
          next = value[at];
          credit[at] = sum;
          result[at] = sum + next;
        }
      }
      outcomes.push({
        soldiers,
        won: !player.alive,
        lost: soldiers - fight.living,
        seconds: fight.t,
      });
    }
    return { outcomes, decisions };
  }

  /** The slopes for this thread's share of a batch; returns the sums of doubt and error. */
  function learn({ side, from, to, mean, deviation, entropy }: LearnJob): [number, number] {
    const policy = policies[side],
      value = values[side],
      share = Math.ceil((to - from) / threads),
      end = Math.min(to, from + (me + 1) * share);
    policyGrad.fill(0);
    valueGrad.fill(0);
    let doubt = 0,
      error = 0;
    for (let o = from + me * share; o < end; o++) {
      const batch = all.batches[all.order[o] >>> INDEX][side],
        at = all.order[o] & ((1 << INDEX) - 1),
        count = batch.count[at],
        pick = batch.pick[at],
        start = batch.start[at],
        context = batch.context.subarray(at * CONTEXT, (at + 1) * CONTEXT);
      const options = batch.options.subarray(start, start + count * OPTION);
      policy.weigh(context, options, count);
      const { chances, slopes } = policy,
        credit = (batch.credit[at] - mean) / deviation,
        ratio = Math.exp(Math.log(Math.max(1e-8, chances[pick])) - batch.chance[at]),
        far = credit > 0 ? ratio > 1 + CLIP : ratio < 1 - CLIP,
        push = far ? 0 : credit * ratio;
      let spread = 0;
      for (let k = 0; k < count; k++) spread -= chances[k] * Math.log(Math.max(1e-8, chances[k]));
      for (let k = 0; k < count; k++)
        slopes[k] =
          push * (chances[k] - +(k === pick)) +
          entropy * chances[k] * (Math.log(Math.max(1e-8, chances[k])) + spread);
      policy.blame(policyGrad, context, options, count);
      const off =
        value.estimate(context, batch.truth.subarray(at * TRUTH, (at + 1) * TRUTH)) -
        batch.result[at];
      value.blame(valueGrad, off);
      doubt += spread;
      error += off * off;
    }
    return [doubt, error];
  }

  parentPort!.on('message', (job: PlayJob | LearnJob): void =>
    parentPort!.postMessage('seed' in job ? play(job) : learn(job))
  );
}
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `train` sends it
if (!isMainThread) work(workerData as Duty);

function describe(outcomes: readonly Outcome[]): string {
  const n = Math.max(1, outcomes.length),
    mean = (of: (o: Outcome) => number): number =>
      outcomes.reduce((sum, o): number => sum + of(o), 0) / n,
    share = (of: (o: Outcome) => boolean): string =>
      `${(mean((o): number => +of(o)) * 100).toFixed(0)}%`;
  return `win ${share((o): boolean => o.won)} timeout ${share((o): boolean => !o.won && o.lost < o.soldiers)} lost ${mean((o): number => o.lost).toFixed(1)} ${mean((o): number => o.seconds).toFixed(0)}s`;
}

export interface Training {
  /** Decisions to learn from, in millions. */
  millions: number;
  threads: number;
  /** Where the brains go, every few rounds. */
  out: string;
  /** Brains to go on from. */
  resume?: string | undefined;
  seed: number;
}

export async function train(o: Training): Promise<void> {
  const rng = new Rng(o.seed),
    map = readMap(),
    brains = o.resume ? readBrains(o.resume) : emptyBrains(),
    want = Math.ceil(ROUND / o.threads);
  if (!o.resume)
    for (const [i, brain] of brains.entries()) {
      const weights = new Float64Array(brain.length);
      if (i < 2) scatter(splitLayers(weights), 0.05, rng);
      else scatter(valueLayers(weights), 0.1, rng);
      brain.set(weights);
    }
  const all: Shared = {
    map,
    brains,
    past: Array.from({ length: PAST }, (): Float32Array => shared(Float32Array, SQUAD_WEIGHTS)),
    // A fight runs on past the end of a round, and a player decides while a soldier climbs.
    batches: Array.from({ length: o.threads }, (): [Batch, Batch] => [
      makeBatch(want + 3000),
      makeBatch(Math.ceil(want * 1.5) + 3000),
    ]),
    grads: Array.from({ length: o.threads }, (): [Float32Array, Float32Array] => [
      shared(Float32Array, brains[0].length),
      shared(Float32Array, brains[2].length),
    ]),
    order: shared(Uint32Array, ROUND * 4),
  };
  const workers = Array.from({ length: o.threads }, (_, me): Worker => {
    const duty: Duty = { shared: all, me, threads: o.threads },
      worker = new Worker(import.meta.path, { workerData: duty });
    worker.on('error', (error): never => {
      console.error(error);
      process.exit(1);
    });
    return worker;
  });
  /** Give every thread its job and wait for all of them. */
  const run = <T>(job: (me: number) => PlayJob | LearnJob): Promise<T[]> =>
    Promise.all(
      workers.map(
        (worker, me): Promise<T> =>
          new Promise((resolve): void => {
            worker.once('message', resolve);
            worker.postMessage(job(me));
          })
      )
    );

  const steps = brains.map((w): Steps => new Steps(w)),
    totals = [new Float64Array(brains[0].length), new Float64Array(brains[2].length)],
    began = performance.now();
  let decisions = 0,
    past = 0,
    outcomes: Outcome[] = [];
  for (let round = 0, done = 0; done < 1; round++) {
    const left = 1 - 0.8 * done,
      started = performance.now();
    const played = await run<Played>((): PlayJob => ({
      seed: rng.u32(),
      want,
      past: Math.min(past, PAST),
    }));
    const learning = performance.now();
    for (const p of played) outcomes.push(...p.outcomes);

    const learned: string[] = [];
    for (const side of [SQUAD, PLAYER]) {
      let n = 0,
        mean = 0,
        square = 0;
      for (const [t, p] of played.entries())
        for (let i = 0; i < p.decisions[side]; i++) {
          const credit = all.batches[t][side].credit[i];
          all.order[n++] = (t << INDEX) | i;
          mean += credit;
          square += credit * credit;
        }
      mean /= n;
      const deviation = Math.sqrt(square / n - mean * mean) + 1e-6;
      decisions += n;
      let doubt = 0,
        error = 0,
        seen = 0;
      for (let pass = 0; pass < PASSES; pass++) {
        for (let i = n - 1; i > 0; i--) {
          const j = rng.int(0, i),
            swap = all.order[i];
          all.order[i] = all.order[j];
          all.order[j] = swap;
        }
        for (let from = 0; from + 1024 <= n; from += BATCH) {
          const to = Math.min(n, from + BATCH);
          const sums = await run<[number, number]>((): LearnJob => ({
            side,
            from,
            to,
            mean,
            deviation,
            entropy: 0.002 * left,
          }));
          for (const s of sums) {
            doubt += s[0];
            error += s[1];
          }
          seen += to - from;
          for (const [kind, total] of totals.entries()) {
            total.fill(0);
            for (const grads of all.grads)
              for (let i = 0; i < total.length; i++) total[i] += grads[kind][i] / (to - from);
          }
          steps[side].take(totals[0], 6e-4 * left, 0.5);
          steps[2 + side].take(totals[1], 12e-4 * left, 1);
        }
      }
      learned.push(`${(doubt / seen).toFixed(2)}/${(error / seen).toFixed(3)}`);
    }
    if (round % PAST_EVERY === 0) {
      all.past[past < PAST ? past : rng.int(0, PAST - 1)].set(brains[PLAYER]);
      past++;
    }

    done = decisions / 1e6 / o.millions;
    if (round % REPORT_EVERY && done < 1) continue;
    const now = performance.now(),
      of = (test: (o: Outcome) => boolean): string => describe(outcomes.filter(test));
    console.info(
      `${round} ${((now - began) / 1000).toFixed(0)}s ${(decisions / 1e6).toFixed(1)}M`,
      `| 1-4 ${of((f): boolean => f.soldiers < 5)}`,
      `| 5-6 ${of((f): boolean => f.soldiers > 4)}`,
      `| doubt/error ${learned.join(' ')}`,
      `| play ${((learning - started) / 1000).toFixed(1)}s learn ${((now - learning) / 1000).toFixed(1)}s`
    );
    outcomes = [];
    writeBrains(o.out, brains);
  }
  for (const worker of workers) void worker.terminate();
}
