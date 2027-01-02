/** The learning half of the network: slopes of every weight, and steps along them. */
import {
  add,
  CONTEXT,
  countWeights,
  findLive,
  forward,
  forwardLast,
  HIDDEN,
  type Layer,
  live,
  type Policy,
  relu,
  splitLayers,
  vectors,
} from '../../src/ai/squad-policy.ts';
import type { Rng } from '../../src/core/rng.ts';
import { TRUTH } from './fight.ts';

const VALUE_SHAPES = [
  [CONTEXT + TRUTH, HIDDEN],
  [HIDDEN, HIDDEN],
  [HIDDEN, 1],
] as const;
export const VALUE_WEIGHTS = countWeights(VALUE_SHAPES);

/** row += input * slope, four rows at once. */
function spreadFour(
  a: Float64Array,
  b: Float64Array,
  c: Float64Array,
  d: Float64Array,
  slope: Float64Array,
  va: number,
  vb: number,
  vc: number,
  vd: number
): void {
  for (let o = 0; o < HIDDEN; o++) {
    const s = slope[o];
    a[o] += va * s;
    b[o] += vb * s;
    c[o] += vc * s;
    d[o] += vd * s;
  }
}
/** `slope` is how the loss changes with each output of a layer; adds what each weight did. Returns
 *  how many inputs are on and leaves them in `live`. */
function backward(grad: Layer, x: Float64Array, slope: Float64Array): number {
  const inputs = grad.length - 1,
    count = findLive(x, inputs);
  add(grad[inputs], slope, 1);
  let i = 0;
  for (; i + 3 < count; i += 4) {
    const a = live[i],
      b = live[i + 1],
      c = live[i + 2],
      d = live[i + 3];
    spreadFour(grad[a], grad[b], grad[c], grad[d], slope, x[a], x[b], x[c], x[d]);
  }
  for (; i < count; i++) add(grad[live[i]], slope, x[live[i]]);
  return count;
}

/** Four rows times `slope`, into `out` at the places in `live` from `at`. */
function dotFour(
  a: Float64Array,
  b: Float64Array,
  c: Float64Array,
  d: Float64Array,
  slope: Float64Array,
  out: Float64Array,
  at: number
): void {
  let sa = 0,
    sb = 0,
    sc = 0,
    sd = 0;
  for (let o = 0; o < HIDDEN; o++) {
    const s = slope[o];
    sa += a[o] * s;
    sb += b[o] * s;
    sc += c[o] * s;
    sd += d[o] * s;
  }
  out[live[at]] = sa;
  out[live[at + 1]] = sb;
  out[live[at + 2]] = sc;
  out[live[at + 3]] = sd;
}
function dot(row: Float64Array, slope: Float64Array): number {
  let sum = 0;
  for (let o = 0; o < HIDDEN; o++) sum += row[o] * slope[o];
  return sum;
}
/** `backward` for a layer behind another: `out` becomes the slope of its inputs. */
function through(
  layer: Layer,
  grad: Layer,
  x: Float64Array,
  slope: Float64Array,
  out: Float64Array
): void {
  const count = backward(grad, x, slope);
  out.fill(0); // inputs that are off were cut by `relu`
  let i = 0;
  for (; i + 3 < count; i += 4)
    dotFour(
      layer[live[i]],
      layer[live[i + 1]],
      layer[live[i + 2]],
      layer[live[i + 3]],
      slope,
      out,
      i
    );
  for (; i < count; i++) out[live[i]] = dot(layer[live[i]], slope);
}
/** The same for a layer with a single output. */
function throughLast(
  layer: Layer,
  grad: Layer,
  x: Float64Array,
  slope: number,
  out: Float64Array
): void {
  for (let i = 0; i < HIDDEN; i++) {
    grad[i][0] += x[i] * slope;
    out[i] = +(x[i] > 0) * layer[i][0] * slope;
  }
  grad[HIDDEN][0] += slope;
}

const [afterFirst, afterSecond, afterSeen, afterSituation] = vectors(4);

/** Add to `grad` how each weight moves the score of every option, times `slopes`, as of the last
 *  `policy.weigh` of `count` options. */
export function blame(
  policy: Policy,
  grad: readonly Layer[],
  slopes: Float64Array,
  count: number
): void {
  const { layers, seen, first, second, options, context } = policy;
  afterSituation.fill(0);
  for (let k = 0; k < count; k++) {
    throughLast(layers[4], grad[4], second[k], slopes[k], afterSecond);
    through(layers[3], grad[3], first[k], afterSecond, afterFirst);
    backward(grad[2], options[k], afterFirst);
    add(afterSituation, afterFirst, 1);
  }
  through(layers[1], grad[1], seen, afterSituation, afterSeen);
  backward(grad[0], context, afterSeen);
}

/** Estimates how a fight will turn out. Only training uses it, so it may know the truth. */
export class Value {
  readonly layers: readonly Layer[];
  private readonly input = new Float64Array(CONTEXT + TRUTH);
  private readonly first = new Float64Array(HIDDEN);
  private readonly second = new Float64Array(HIDDEN);

  constructor(weights: Float64Array) {
    this.layers = splitLayers(weights, VALUE_SHAPES);
  }

  estimate(context: Float32Array, truth: Float32Array): number {
    const { layers, input, first, second } = this;
    for (let i = 0; i < CONTEXT; i++) input[i] = context[i];
    for (let i = 0; i < TRUTH; i++) input[CONTEXT + i] = truth[i];
    forward(layers[0], input, first);
    relu(first);
    forward(layers[1], first, second);
    relu(second);
    return forwardLast(layers[2], second);
  }
  /** Add to `grad` how each weight moves the last estimate, times `slope`. */
  blame(grad: readonly Layer[], slope: number): void {
    const { layers, input, first, second } = this;
    throughLast(layers[2], grad[2], second, slope, afterSecond);
    through(layers[1], grad[1], first, afterSecond, afterFirst);
    backward(grad[0], input, afterFirst);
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

  constructor(private readonly weights: Float64Array) {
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
