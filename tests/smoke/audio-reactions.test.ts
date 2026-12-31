import { test } from 'bun:test';
import assert from 'node:assert/strict';

import { Vector3 } from 'three';

import { CalloutPlayer } from '../../src/audio/callouts.ts';
import { AudioSystem } from '../../src/audio/index.ts';
import { REACTION_URLS, reactionBank } from '../../src/audio/reactions.ts';
import { WeaponSampleBank } from '../../src/audio/samples.ts';
import type { SpatialField } from '../../src/audio/spatial.ts';
import { Rng } from '../../src/core/rng.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import {
  at,
  audioFixture,
  FixtureAudioBuffer,
  fixtureBuffer,
  fixtureEntries,
} from '../lib/audio-fixture.ts';
import { createTestContext } from '../lib/context.ts';
import { fixture } from '../lib/fixture.ts';

test('pain and death reactions play recorded variants once', (): void => {
  const { actx, sources } = audioFixture(0);
  const bank = new WeaponSampleBank(actx),
    rng = new Rng(474);
  for (const [key, urls] of fixtureEntries(REACTION_URLS))
    bank.hitBuffers[key] = urls.map(
      (_, i): FixtureAudioBuffer => new FixtureAudioBuffer({ key, index: i, duration: 0.5 })
    );
  for (const id of [0, 1, 2, 3])
    for (const kind of ['hurt', 'death'] as const) {
      const voice = bank.reaction(kind, id, rng, { when: 2 });
      const source = at(sources, -1);
      assert.equal(fixtureBuffer(source.buffer).key, reactionBank(id, kind));
      assert.equal(source.playbackRate.value, 1);
      assert.equal(source.when, 2);
      assert.equal(voice.end, 2.52);
    }
  const audio = new AudioSystem();
  audio.running = true;
  audio.actx = actx;
  audio.samples = bank;
  audio.rng = rng;
  assert(audio._build('bark', 1, 8, { bark: 'hurt', voice: 1 }).end > 1);
  assert.equal(fixtureBuffer(at(sources, -1).buffer).key, 'reaction-1-hurt');
  const calls: Array<{ kind?: string | undefined; voice?: number | undefined }> = [];
  audio._playAt = (kind, _at, { bark, voice }): boolean => {
    if (kind === 'bark') calls.push({ kind: bark, voice });
    return true;
  };
  audio._lastReactionEnd = 10;
  audio._callouts = new CalloutPlayer(actx, fixture<SpatialField>({}), bank, rng);
  audio._callouts.play = (): boolean => true;
  audio._callouts.stop = (): void => {};
  const forgotten: number[] = [];
  audio._callouts.forget = (voice): void => {
    forgotten.push(voice);
  };
  actx.currentTime = 9;
  assert.equal(
    audio._react('hurt', { x: 1, y: 1, z: 1 }, 0),
    false,
    'duration-aware reaction gate'
  );
  assert.equal(
    audio._callout('grenade', { x: 1, y: 1, z: 1 }, 0),
    true,
    'reaction tail never blocks tactical warning'
  );
  assert.equal(audio._react('death', { x: 1, y: 1, z: 1 }, 1), true);
  assert.deepEqual(calls, [{ kind: 'death', voice: 1 }]);
  const actor = { id: 31 };
  calls.length = 0;
  audio.ctx = createTestContext({ rng, providers: { physics: new PhysicsSystem() } });
  audio.ui = (): boolean => false;
  rng.float = (): number => 0;
  audio._react = (kind, _pos, voice): boolean => {
    calls.push({ kind, voice });
    return true;
  };
  audio._onDamageDealt({ target: actor, point: new Vector3(1, 1, 1), killed: false, amount: 0 });
  audio._onDeath({ actor, point: new Vector3(1, 1, 1), impulse: new Vector3() });
  assert.deepEqual(forgotten, [31], "death cancels the speaker's callouts");
  assert.deepEqual(calls, [
    { kind: 'hurt', voice: 31 },
    { kind: 'death', voice: 31 },
  ]);
});
