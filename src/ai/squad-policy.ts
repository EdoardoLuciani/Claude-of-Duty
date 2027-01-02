/**
 * The network that decides for soldiers: it scores every option given the situation. Trained in
 * tools/squad-lab, whose net.c repeats this maths and adds the learning half.
 */
import type { Rng } from '../core/rng.ts';

export const HIDDEN = 64;
/** Numbers describing a situation, and one option (squad-options.ts). */
export const CONTEXT = 30;
export const OPTION = 33;
export const MAX_OPTIONS = 32;

/**
 * Weights leaving each input, then the biases. They are 64-bit because JavaScript converts every
 * 32-bit number it reads or writes, and each row is its own array to spare the index arithmetic:
 * together that makes the loops below twice as fast.
 */
export type Layer = readonly Float64Array[];
type Shape = readonly [inputs: number, outputs: number];

const SHAPES: readonly Shape[] = [
  [CONTEXT, HIDDEN],
  [HIDDEN, HIDDEN],
  [OPTION, HIDDEN],
  [HIDDEN, HIDDEN],
  [HIDDEN, 1],
];
export const countWeights = (shapes: readonly Shape[]): number =>
  shapes.reduce((sum, [inputs, outputs]): number => sum + (inputs + 1) * outputs, 0);
export const SQUAD_WEIGHTS = countWeights(SHAPES);

/** Views of `weights`, layer by layer. */
export function splitLayers(weights: Float64Array, shapes: readonly Shape[] = SHAPES): Layer[] {
  let at = 0;
  return shapes.map(([inputs, outputs]): Layer =>
    Array.from({ length: inputs + 1 }, (): Float64Array => {
      at += outputs;
      return weights.subarray(at - outputs, at);
    })
  );
}

/** Indices of the inputs that are not zero; only those do any work. */
const live = new Uint8Array(HIDDEN + 1);
/** Fill `live` and return how many there are. No branch: which are zero is a coin toss. */
function findLive(x: Float64Array, count: number): number {
  let found = 0;
  for (let i = 0; i < count; i++) {
    live[found] = i;
    found += +(x[i] !== 0);
  }
  return found;
}

/** out += v * row */
function add(out: Float64Array, row: Float64Array, v: number): void {
  for (let o = 0; o < HIDDEN; o++) out[o] += v * row[o];
}
/** Four of those at once, to read and write `out` less. */
function addFour(
  out: Float64Array,
  a: Float64Array,
  b: Float64Array,
  c: Float64Array,
  d: Float64Array,
  va: number,
  vb: number,
  vc: number,
  vd: number
): void {
  for (let o = 0; o < HIDDEN; o++) out[o] += va * a[o] + vb * b[o] + vc * c[o] + vd * d[o];
}

/** `out` becomes the outputs of a layer, `HIDDEN` of them. */
function forward(layer: Layer, x: Float64Array, out: Float64Array): void {
  const inputs = layer.length - 1,
    count = findLive(x, inputs);
  out.set(layer[inputs]);
  let i = 0;
  for (; i + 3 < count; i += 4) {
    const a = live[i],
      b = live[i + 1],
      c = live[i + 2],
      d = live[i + 3];
    addFour(out, layer[a], layer[b], layer[c], layer[d], x[a], x[b], x[c], x[d]);
  }
  for (; i < count; i++) add(out, layer[live[i]], x[live[i]]);
}
/** The output of a layer with a single one. */
function forwardLast(layer: Layer, x: Float64Array): number {
  let sum = layer[HIDDEN][0];
  for (let i = 0; i < HIDDEN; i++) sum += x[i] * layer[i][0];
  return sum;
}
/** Negative values become zero, without a branch. */
function relu(x: Float64Array): void {
  for (let i = 0; i < HIDDEN; i++) x[i] = (x[i] + Math.abs(x[i])) * 0.5;
}

/** Picks an option by its chance. */
export abstract class Chooser {
  /** Chance of taking each option. */
  readonly chances = new Float64Array(MAX_OPTIONS);

  /** Fill `chances` with a score for each of the first `count` options. */
  protected abstract score(context: Float32Array, options: Float32Array, count: number): void;

  /** Fill `chances` for the first `count` options. */
  weigh(context: Float32Array, options: Float32Array, count: number): void {
    const { chances } = this;
    this.score(context, options, count);
    let top = -Infinity,
      sum = 0;
    for (let k = 0; k < count; k++) top = Math.max(top, chances[k]);
    for (let k = 0; k < count; k++) sum += chances[k] = Math.exp(chances[k] - top);
    for (let k = 0; k < count; k++) chances[k] /= sum;
  }

  /** Draw one of the first `count` options by its chance. */
  draw(count: number, rng: Pick<Rng, 'float'>): number {
    let left = rng.float();
    for (let k = 0; k < count; k++) {
      left -= this.chances[k];
      if (left < 0) return k;
    }
    return count - 1;
  }
}

export class Policy extends Chooser {
  private readonly context = new Float64Array(CONTEXT);
  private readonly option = new Float64Array(OPTION);
  private readonly situation = new Float64Array(HIDDEN);
  private readonly first = new Float64Array(HIDDEN);
  private readonly second = new Float64Array(HIDDEN);

  constructor(private readonly layers: readonly Layer[]) {
    super();
  }

  protected score(context: Float32Array, options: Float32Array, count: number): void {
    const { layers, chances, option, situation, first, second } = this;
    this.context.set(context);
    forward(layers[0], this.context, first);
    relu(first);
    forward(layers[1], first, situation);
    for (let k = 0; k < count; k++) {
      for (let i = 0; i < OPTION; i++) option[i] = options[k * OPTION + i];
      forward(layers[2], option, first);
      add(first, situation, 1);
      relu(first);
      forward(layers[3], first, second);
      relu(second);
      chances[k] = forwardLast(layers[4], second);
    }
  }
}
