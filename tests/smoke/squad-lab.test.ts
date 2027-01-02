/** The soldiers' trainer, which CI otherwise never runs. */
import { expect, test } from 'bun:test';

import { Options } from '../../src/ai/squad-options.ts';
import {
  CONTEXT,
  type Layer,
  OPTION,
  Policy,
  splitLayers,
  SQUAD_WEIGHTS,
} from '../../src/ai/squad-policy.ts';
import { Rng } from '../../src/core/rng.ts';
import { decide } from '../../tools/squad-lab/eval.ts';
import { Arena, Fight, TRUTH } from '../../tools/squad-lab/fight.ts';
import { blame, scatter, Value, VALUE_WEIGHTS } from '../../tools/squad-lab/learn.ts';
import { Script } from '../../tools/squad-lab/script.ts';
import { openField } from '../lib/squad-map-fixture.ts';

const noise = (rng: Rng, length: number): Float32Array =>
  Float32Array.from({ length }, (): number => rng.gauss());

/** Nudge random weights and compare what that does with the slope worked out for them. */
function expectSlopes(
  weights: Float64Array,
  slopes: Float64Array,
  outcome: () => number,
  rng: Rng
): void {
  const nudge = 1e-5;
  for (let i = 0; i < 300; i++) {
    const at = rng.int(0, weights.length - 1),
      was = weights[at];
    weights[at] = was + nudge;
    const up = outcome();
    weights[at] = was - nudge;
    const down = outcome();
    weights[at] = was;
    expect((up - down) / (2 * nudge)).toBeCloseTo(slopes[at], 4);
  }
}

test('the slopes learning follows are what nudging a weight really does', (): void => {
  const rng = new Rng(3),
    context = noise(rng, CONTEXT),
    count = 3,
    options = noise(rng, count * OPTION),
    pull = Float64Array.of(0.7, -1.1, 0.4);
  // Some inputs are off, as most are in a fight.
  for (let i = 0; i < options.length; i += 3) options[i] = 0;

  const weights = new Float64Array(SQUAD_WEIGHTS),
    slopes = new Float64Array(SQUAD_WEIGHTS),
    policy = new Policy(splitLayers(weights));
  scatter(policy.layers, 1, rng);
  // Chances only tell the scores apart, so pull them towards a mix that adds up to nothing.
  const outcome = (): number => {
    policy.weigh(context, options, count);
    return pull.reduce((sum, p, k): number => sum + p * Math.log(policy.chances[k]), 0);
  };
  outcome();
  blame(policy, splitLayers(slopes), pull, count);
  expectSlopes(weights, slopes, outcome, rng);

  const truth = noise(rng, TRUTH),
    guess = new Float64Array(VALUE_WEIGHTS),
    guessSlopes = new Float64Array(VALUE_WEIGHTS),
    value = new Value(guess),
    layers: readonly Layer[] = new Value(guessSlopes).layers;
  scatter(value.layers, 1, rng);
  value.estimate(context, truth);
  value.blame(layers, 1);
  expectSlopes(guess, guessSlopes, (): number => value.estimate(context, truth), rng);
});

test('learned and hand-written squads fight to an end', (): void => {
  const { map, weights } = openField(),
    arena = new Arena(map, []),
    options = new Options(map),
    policy = new Policy(splitLayers(Float64Array.from(weights)));
  for (const scripted of [false, true]) {
    const fight = new Fight(arena, options, new Rng(1), { soldiers: 6, handicap: 1 }),
      script = scripted ? new Script(fight) : null;
    while (!fight.over) {
      decide(fight, [policy, policy], script);
      fight.step();
    }
    expect(fight.player.alive).not.toBe(fight.living > 0);
    expect(fight.soldiers.some((s): boolean => s.shots > 0)).toBe(true);
  }
});
