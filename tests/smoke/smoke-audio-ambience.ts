import assert from 'node:assert/strict';

import { Ambience } from '../../src/audio/ambience.ts';
import { classifySpace } from '../../src/audio/ir.ts';
import { Rng } from '../../src/core/rng.ts';
import { fixtureEntries } from '../lib/audio-fixture.ts';

// The scheduler needs no AudioContext/NoiseBank: starting ambience must not
// create a continuous noise source. Native mix tests also assert exact silence.
for (const seed of [1907, 3074, 7528]) {
  const ambience = new Ambience(new Rng(seed));
  const counts = { volley: 0, boom: 0, oneshot: 0 };
  const api = {
    distantVolley: (): number => counts.volley++,
    distantBoom: (): number => counts.boom++,
    oneShot: (): number => counts.oneshot++,
  };
  ambience.update(120, api);
  assert(
    Object.values(counts).every((n): boolean => n === 0),
    'inactive scheduler is silent'
  );
  ambience.start();
  const timers = { ...ambience._timers };
  for (const [name, [min, max]] of fixtureEntries({
    volley: [3, 11],
    boom: [14, 44],
    oneshot: [5, 17],
  }))
    assert(timers[name] >= min && timers[name] < max, `${name}: initial timing retained`);
  ambience.start();
  assert.deepEqual(ambience._timers, timers, 'start remains idempotent');
  for (let frame = 0; frame < 7200; frame++) ambience.update(1 / 60, api);
  assert(
    (['volley', 'boom', 'oneshot'] as const).every((name): boolean => counts[name] > 0),
    'all sparse event types still run'
  );
  const before = { ...counts };
  const stoppedTimers = { ...ambience._timers };
  ambience.dispose();
  ambience.dispose();
  ambience.update(120, api);
  assert.deepEqual(counts, before, 'disposed scheduler emits no events');
  assert.deepEqual(ambience._timers, stoppedTimers, 'disposed timers do not advance');
  ambience.start();
  ambience.update(120, api);
  assert(
    (['volley', 'boom', 'oneshot'] as const).every((name): boolean => counts[name] > before[name]),
    'sparse events resume after restarting'
  );
  ambience.dispose();
}

// Space classification excludes the ceiling from the horizon median.
{
  const weights = { tight: 0, room: 0, street: 0, tunnel: 0, open: 0, enclosure: 0, meanFree: 0 };
  const hits = new Float64Array(17).fill(2);
  hits.fill(16, 8, 16);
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
    enclosure: 0,
    meanFree: 40,
  });
}
console.log('PASS: quiet ambience scheduler, sparse events, start/stop/restart');
