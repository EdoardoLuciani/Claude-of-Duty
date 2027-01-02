/** The soldiers' trainer, which CI otherwise never runs. */
import { expect, test } from 'bun:test';

import { Options } from '../../src/ai/squad-options.ts';
import { CONTEXT, OPTION, Policy, splitLayers, SQUAD_WEIGHTS } from '../../src/ai/squad-policy.ts';
import { Rng } from '../../src/core/rng.ts';
import { decide } from '../../tools/squad-lab/eval.ts';
import { Arena, Fight, TRUTH } from '../../tools/squad-lab/fight.ts';
import {
  Learner,
  scatter,
  Value,
  VALUE_WEIGHTS,
  valueLayers,
} from '../../tools/squad-lab/learn.ts';
import { openField } from '../lib/squad-map-fixture.ts';

const noise = (rng: Rng, length: number): Float32Array =>
  Float32Array.from({ length }, (): number => rng.gauss());

/** Nudge random weights and compare what that does with the slope worked out for them. */
function expectSlopes(
  weights: Float32Array | Float64Array,
  slopes: Float32Array,
  outcome: () => number,
  rng: Rng,
  nudge: number
): void {
  for (let i = 0; i < 300; i++) {
    const at = rng.int(0, weights.length - 1),
      was = weights[at];
    weights[at] = was + nudge;
    const up = outcome();
    weights[at] = was - nudge;
    const down = outcome();
    weights[at] = was;
    expect((up - down) / (2 * nudge)).toBeCloseTo(slopes[at], 2);
  }
}

test('training decides as the game does, and learns what nudging a weight really does', (): void => {
  const rng = new Rng(3),
    context = noise(rng, CONTEXT),
    count = 3,
    options = noise(rng, count * OPTION),
    pull = [0.7, -1.1, 0.4];
  // Some inputs are off, as most are in a fight.
  for (let i = 0; i < options.length; i += 3) options[i] = 0;

  const weights = new Float64Array(SQUAD_WEIGHTS),
    slopes = new Float32Array(SQUAD_WEIGHTS),
    layers = splitLayers(weights),
    policy = new Policy(layers);
  scatter(layers, 1, rng);
  // Chances only tell the scores apart, so pull them towards a mix that adds up to nothing.
  const outcome = (): number => {
    policy.weigh(context, options, count);
    return pull.reduce((sum, p, k): number => sum + p * Math.log(policy.chances[k]), 0);
  };
  const learner = new Learner(Float32Array.from(weights));
  learner.weigh(context, options, count);
  outcome();
  for (let k = 0; k < count; k++) expect(learner.chances[k]).toBeCloseTo(policy.chances[k], 5);
  learner.slopes.set(pull);
  learner.blame(slopes, context, options, count);
  expectSlopes(weights, slopes, outcome, rng, 1e-5);

  const truth = noise(rng, TRUTH),
    random = new Float64Array(VALUE_WEIGHTS),
    guessSlopes = new Float32Array(VALUE_WEIGHTS);
  scatter(valueLayers(random), 1, rng);
  const guess = Float32Array.from(random),
    value = new Value(guess);
  value.estimate(context, truth);
  value.blame(guessSlopes, 1);
  expectSlopes(guess, guessSlopes, (): number => value.estimate(context, truth), rng, 1e-3);
});

test('both sides fight to an end', (): void => {
  const { map, weights } = openField({ 6: 50 }), // they shoot when they can
    policy = new Policy(splitLayers(Float64Array.from(weights))),
    fight = new Fight(new Arena(map, []), new Options(map), new Rng(1), {
      soldiers: 6,
      handicap: 1,
    });
  while (!fight.over) {
    decide(fight, [policy, policy]);
    fight.step();
  }
  expect(fight.player.alive).not.toBe(fight.living > 0);
  expect(fight.soldiers.some((s): boolean => s.shots > 0)).toBe(true);
});
