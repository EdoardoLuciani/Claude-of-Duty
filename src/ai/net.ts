/** The soldiers' network: two hidden layers, then one group of scores for each control. */

/** Choices per control: where to move (or not), how to turn, whether to crouch, fire and throw. */
export const CONTROLS = [9, 5, 2, 2, 2] as const;
export const SCORES: number = CONTROLS.reduce((a, b): number => a + b, 0);
export const HIDDEN = 128;

/** out = in * w + bias, where w holds one row per input and then the bias row. */
function layer(input: Float32Array, w: Float32Array, out: Float32Array): void {
  const n = out.length,
    last = input.length * n;
  for (let k = 0; k < n; k++) out[k] = w[last + k];
  for (let i = 0; i < input.length; i++) {
    const v = input[i];
    if (v === 0) continue;
    for (let k = 0, at = i * n; k < n; k++) out[k] += v * w[at + k];
  }
}
const relu = (x: Float32Array): void => {
  for (let i = 0; i < x.length; i++) if (x[i] < 0) x[i] = 0;
};
export const shapes = (inputs: number): number[] => [
  (inputs + 1) * HIDDEN,
  (HIDDEN + 1) * HIDDEN,
  // One more output, used only in training: how well this will end.
  (HIDDEN + 1) * (SCORES + 1),
];

export class Net {
  readonly layers: Float32Array[];
  readonly first = new Float32Array(HIDDEN);
  readonly second = new Float32Array(HIDDEN);
  readonly out = new Float32Array(SCORES + 1);
  /** How likely each choice is, control by control. */
  readonly odds = new Float32Array(SCORES);

  constructor(weights: Float32Array, inputs: number) {
    let at = 0;
    this.layers = shapes(inputs).map((n): Float32Array => weights.subarray(at, (at += n)));
    if (at !== weights.length)
      throw new Error(`[ai] ${weights.length} weights do not fit a network of ${at}`);
  }

  run(input: Float32Array, mayThrow: boolean): void {
    const { layers, first, second, out, odds } = this;
    layer(input, layers[0], first);
    relu(first);
    layer(first, layers[1], second);
    relu(second);
    layer(second, layers[2], out);
    if (!mayThrow) out[SCORES - 1] = -Infinity;
    let at = 0;
    for (const n of CONTROLS) {
      let top = -Infinity,
        sum = 0;
      for (let k = 0; k < n; k++) top = Math.max(top, out[at + k]);
      for (let k = 0; k < n; k++) sum += odds[at + k] = Math.exp(out[at + k] - top);
      for (let k = 0; k < n; k++) odds[at + k] /= sum;
      at += n;
    }
  }

  /** Pick something for each control by its odds. */
  draw(rng: { float(): number }, picks: Uint8Array): void {
    let at = 0;
    for (const [c, n] of CONTROLS.entries()) {
      let left = rng.float(),
        k = 0;
      while (k < n - 1 && (left -= this.odds[at + k]) > 0) k++;
      picks[c] = k;
      at += n;
    }
  }
}
