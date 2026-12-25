import assert from 'node:assert/strict';
import { statSync } from 'node:fs';

import { AudioSystem } from '../../src/audio/index.ts';
import { TentRadio, type TentRadioMixer } from '../../src/audio/music.ts';
import { createAudioContext, FixtureAudioBuffer } from '../lib/audio-fixture.ts';

// Baked market soundtrack asset must exist and be non-empty.
const bakedMusic = new URL('../../public/audio/market-music.opus', import.meta.url);
assert(statSync(bakedMusic).size > 100_000, 'baked market soundtrack asset must be present');

// No standard Web Audio API means optional audio stays disabled, even if an
// obsolete prefixed constructor is present. Never build a second graph.
assert.equal(globalThis.AudioContext, undefined);
assert.equal(globalThis.OfflineAudioContext, undefined);
const warn = console.warn;
let prefixedStarts = 0;
const obsoleteContext = class {
  constructor() {
    prefixedStarts++;
    throw Error('obsolete prefixed constructor');
  }
};
for (const name of ['webkitAudioContext', 'webkitOfflineAudioContext'])
  Object.defineProperty(globalThis, name, { configurable: true, value: obsoleteContext });
const origFetch = globalThis.fetch;
try {
  console.warn = (): void => {};
  const audio = new AudioSystem();
  assert.deepEqual(await Promise.all([audio.start(), audio.start()]), [false, false]);
  assert.equal(audio.failed, true);
  assert.equal(audio.running, false);
  assert.equal(audio.actx, null);
  assert.equal(audio._starting, null);
  assert.equal(await audio.start(), false);
  audio.dispose();

  globalThis.fetch = Object.assign(
    async (): Promise<Response> => new Response(null, { status: 404 }),
    { preconnect: origFetch.preconnect }
  );
  const mixer: TentRadioMixer = {
    bus(): never {
      throw Error('unavailable radio must not access the mixer');
    },
  };
  const radio = new TentRadio(createAudioContext(), mixer);
  assert.equal(await radio.warm(), null);
  await radio.start();
  assert.equal(radio.playing, false);
  radio.dispose();
  assert.equal(prefixedStarts, 0, 'prefixed Web Audio constructors must not be used');
} finally {
  console.warn = warn;
  globalThis.fetch = origFetch;
  for (const name of ['webkitAudioContext', 'webkitOfflineAudioContext']) {
    // The prefixed constructors never belong to the standard DOM global type.
    deleteProperty(name);
  }
}
// Leaving a session while the worklet loads must not build a late audio graph.
try {
  const worklet = Promise.withResolvers<void>();
  const ctx = createAudioContext();
  Object.defineProperty(ctx, 'audioWorklet', {
    value: { addModule: (): Promise<void> => worklet.promise },
  });
  Object.defineProperty(globalThis, 'AudioContext', {
    configurable: true,
    value: class {
      constructor() {
        return ctx;
      }
    },
  });
  const audio = new AudioSystem();
  const starting = audio.start();
  audio.dispose();
  assert.equal(ctx.state, 'closed');
  worklet.resolve();
  assert.equal(await starting, false);
  assert.equal(audio.failed, false, 'deliberate teardown is not an audio startup failure');
  assert.equal(audio.running, false);
  assert.equal(await audio.start(), false, 'a disposed session cannot start a new graph');
} finally {
  deleteProperty('AudioContext');
}
// Shop close/disposal can precede the baked market soundtrack decode's completion,
// and an ordinary stop allows a later start with exact Opus wrap-around loop bounds.
try {
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      assert.equal(url, 'audio/market-music.opus');
      return new Response(new ArrayBuffer(16), { status: 200 });
    },
    { preconnect: origFetch.preconnect }
  );
  for (const action of ['stop', 'dispose'] as const) {
    const decoded = Promise.withResolvers<AudioBuffer>();
    const actx = createAudioContext();
    actx.decodeAudioData = (): Promise<AudioBuffer> => decoded.promise;
    const radio = new TentRadio(actx, { bus: (): AudioNode => actx.createGain() });
    const starting = radio.start();
    radio[action]();
    decoded.resolve(new FixtureAudioBuffer({ duration: 87.04 }));
    await starting;
    assert.equal(actx.sources.length, 0, action + ' cancels the pending loop');
    assert.equal(radio.playing, false);
    if (action === 'stop') {
      await radio.start();
      assert.equal(actx.sources.length, 1, 'ordinary stop allows a later start');
      assert.equal(radio.playing, true);
      assert.equal(actx.sources[0].loop, true);
      assert.equal(actx.sources[0].loopStart, 2.56);
      assert.equal(actx.sources[0].loopEnd, 84.48);
      radio.dispose();
    }
  }
} finally {
  globalThis.fetch = origFetch;
}
console.log('Audio API fallback, pending session startup and deferred shop-radio cleanup passed');

function deleteProperty(name: string): void {
  Reflect.deleteProperty(globalThis, name);
}
