/** The learning half of the network: how each weight moves the outcome, and steps along that. */
import { dlopen } from 'bun:ffi';
import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';

import {
  Chooser,
  CONTEXT,
  countWeights,
  HIDDEN,
  type Layer,
  MAX_OPTIONS,
  OPTION,
  splitLayers,
} from '../../src/ai/squad-policy.ts';
import type { Rng } from '../../src/core/rng.ts';
import { TRUTH } from './fight.ts';

const VALUE_SHAPES = [
  [CONTEXT + TRUTH, HIDDEN],
  [HIDDEN, HIDDEN],
  [HIDDEN, 1],
] as const;
export const VALUE_WEIGHTS = countWeights(VALUE_SHAPES);
export const valueLayers = (weights: Float64Array): Layer[] => splitLayers(weights, VALUE_SHAPES);

const CACHE = join(import.meta.dir, '../../.cache/squad-lab');
/** net.c for this processor, in a file named after what went into it. */
function compile(): string {
  const source = join(import.meta.dir, 'net.c'),
    sizes = Object.entries({ HIDDEN, CONTEXT, OPTION, TRUTH, MAX_OPTIONS }),
    flags = ['-O3', '-ffast-math', '-march=native', '-shared', '-fPIC'],
    command = ['cc', ...flags, ...sizes.map(([name, n]): string => `-D${name}=${n}`), source],
    key = Bun.hash(command.join(' ') + readFileSync(source, 'utf8')).toString(36),
    out = join(CACHE, `net-${key}.so`);
  if (existsSync(out)) return out;
  mkdirSync(CACHE, { recursive: true });
  const part = `${out}.${process.pid}`,
    { success, stderr } = Bun.spawnSync([...command, '-o', part]);
  if (!success) throw new Error(`training needs a C compiler: ${stderr.toString()}`);
  renameSync(part, out);
  return out;
}
const { symbols: net } = dlopen(compile(), {
  weigh: { args: ['ptr', 'ptr', 'ptr', 'i32', 'ptr'] },
  blame: { args: ['ptr', 'ptr', 'ptr', 'ptr', 'i32', 'ptr'] },
  estimate: { args: ['ptr', 'ptr'], returns: 'f32' },
  blame_estimate: { args: ['ptr', 'ptr', 'ptr', 'f32'] },
});

/** Decides as `Policy` does, several times faster, and learns from it. */
export class Learner extends Chooser {
  private readonly scores = new Float32Array(MAX_OPTIONS);
  readonly slopes = new Float32Array(MAX_OPTIONS);

  constructor(private readonly weights: Float32Array) {
    super();
  }
  protected score(context: Float32Array, options: Float32Array, count: number): void {
    net.weigh(this.weights, context, options, count, this.scores);
    this.chances.set(this.scores);
  }
  /** Add to `grad` how each weight moves the scores, each times its `slopes`, as of `weigh` with
   *  these same options. */
  blame(grad: Float32Array, context: Float32Array, options: Float32Array, count: number): void {
    net.blame(this.weights, grad, context, options, count, this.slopes);
  }
}

/** Estimates how a fight will turn out. Only training uses it, so it may know the truth. */
export class Value {
  private readonly input = new Float32Array(CONTEXT + TRUTH);

  constructor(private readonly weights: Float32Array) {}

  estimate(context: Float32Array, truth: Float32Array): number {
    this.input.set(context);
    this.input.set(truth, CONTEXT);
    return net.estimate(this.weights, this.input);
  }
  /** Add to `grad` how each weight moves the last estimate, times `slope`. */
  blame(grad: Float32Array, slope: number): void {
    net.blame_estimate(this.weights, grad, this.input, slope);
  }
}

/** Random weights to learn from; a small `last` layer starts without an opinion. */
export function scatter(layers: readonly Layer[], last: number, rng: Rng): void {
  for (const layer of layers) {
    const inputs = layer.length - 1,
      size = Math.sqrt(2 / inputs) * (layer === layers.at(-1) ? last : 1);
    for (const row of layer.slice(0, inputs))
      for (let o = 0; o < row.length; o++) row[o] = rng.gauss() * size;
  }
}

/** Steps against the slope, each weight at its own pace (Adam). */
export class Steps {
  private readonly mean: Float64Array;
  private readonly square: Float64Array;
  private taken = 0;

  constructor(private readonly weights: Float32Array) {
    this.mean = new Float64Array(weights.length);
    this.square = new Float64Array(weights.length);
  }

  /** Slopes longer than `clip` all together are shortened to it. */
  take(grad: Float64Array, rate: number, clip: number): void {
    const { weights, mean, square } = this;
    let length = 0;
    for (let i = 0; i < grad.length; i++) length += grad[i] * grad[i];
    const scale = Math.min(1, clip / Math.sqrt(length || 1));
    this.taken++;
    const seen = 1 - 0.9 ** this.taken,
      seenSquare = 1 - 0.999 ** this.taken;
    for (let i = 0; i < weights.length; i++) {
      const g = grad[i] * scale;
      mean[i] = 0.9 * mean[i] + 0.1 * g;
      square[i] = 0.999 * square[i] + 0.001 * g * g;
      weights[i] -= (rate * (mean[i] / seen)) / (Math.sqrt(square[i] / seenSquare) + 1e-5);
    }
  }
}
