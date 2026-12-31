import { test } from 'bun:test';
import assert from 'node:assert/strict';

import { Ambience } from '../../src/audio/ambience.ts';
import { classifySpace } from '../../src/audio/ir.ts';
import { Rng } from '../../src/core/rng.ts';

// The scheduler needs no AudioContext/NoiseBank: starting ambience must not
// create a continuous noise source.
test('ambience schedules sparse events without a continuous source', (): void => {
  const counts = { volley: 0, boom: 0, oneshot: 0 };
  const ambience = new Ambience(new Rng(1907), {
    distantVolley: (): number => counts.volley++,
    distantBoom: (): number => counts.boom++,
    oneShot: (): number => counts.oneshot++,
  });
  for (let frame = 0; frame < 7200; frame++) ambience.update(1 / 60);
  assert(
    Object.values(counts).every((n): boolean => n > 0),
    'all sparse event types still run'
  );
});

// Space classification excludes the ceiling from the horizon median.
test('space classification ignores the ceiling', (): void => {
  const weights = { tight: 0, room: 0, street: 0, tunnel: 0, open: 0 };
  const hits = new Float64Array(9).fill(2);
  hits.fill(16, 4, 8);
  classifySpace(hits, 40, weights);
  assert.equal(weights.tight, 0);
  assert.ok(weights.room > 0);
  classifySpace(new Float64Array(9).fill(40), 40, weights);
  assert.deepEqual(weights, {
    tight: 0,
    room: 0,
    street: 0,
    tunnel: 0,
    open: 1,
  });
});
