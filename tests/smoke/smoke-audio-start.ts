import assert from 'node:assert/strict';
import { statSync } from 'node:fs';

import { AudioSystem } from '../../src/audio/index.ts';
import { MARKET_MUSIC, TentRadio, type TentRadioMixer } from '../../src/audio/music.ts';
import { createAudioContext, FixtureAudioBuffer } from '../lib/audio-fixture.ts';

// Baked market soundtrack asset must exist and be non-empty.
const bakedMusic = new URL(`../../public/${MARKET_MUSIC.url}`, import.meta.url);
assert(statSync(bakedMusic).size > 100_000, 'baked market soundtrack asset must be present');

// No standard Web Audio API means optional audio stays disabled, even if an
// obsolete prefixed constructor is present. Never build a second graph.
assert.equal(globalThis.AudioContext, undefined);
const warn = console.warn;
let prefixedStarts = 0;
const obsoleteContext = class {
  constructor() {
    prefixedStarts++;
    throw Error('obsolete prefixed constructor');
  }
};
Object.defineProperty(globalThis, 'webkitAudioContext', {
  configurable: true,
  value: obsoleteContext,
});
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

  // Transient load failure must neither access the mixer nor permanently mute the session.
  let attempts = 0;
  globalThis.fetch = Object.assign(
    async (): Promise<Response> => {
      attempts++;
      const ok = attempts >= 3;
      return new Response(ok ? new ArrayBuffer(16) : null, {
        status: ok ? 200 : 404,
      });
    },
    { preconnect: origFetch.preconnect }
  );
  const mixer: TentRadioMixer = {
    bus(): never {
      throw Error('unavailable radio must not access the mixer');
    },
  };
  const retryCtx = createAudioContext();
  retryCtx.decodeAudioData = async (): Promise<AudioBuffer> =>
    new FixtureAudioBuffer({ duration: 0.2 });
  const radio = new TentRadio(retryCtx, mixer);
  assert.equal(await radio.warm(), null);
  await radio.start();
  assert.equal(radio.playing, false);
  // Second attempt succeeds after transient 404.
  assert.notEqual(await radio.warm(), null, 'transient failure allows retry');
  radio.dispose();
  assert.equal(prefixedStarts, 0, 'prefixed Web Audio constructors must not be used');
} finally {
  console.warn = warn;
  globalThis.fetch = origFetch;
  deleteProperty('webkitAudioContext');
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

// Shop close/disposal can precede the baked market soundtrack decode's completion;
// ordinary stop anchors gain, disconnects via onended, and allows a later start.
try {
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      assert.equal(url, MARKET_MUSIC.url);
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
    decoded.resolve(new FixtureAudioBuffer({ duration: MARKET_MUSIC.totalSec }));
    await starting;
    assert.equal(actx.sources.length, 0, action + ' cancels the pending loop');
    assert.equal(radio.playing, false);
    if (action === 'stop') {
      await radio.start();
      assert.equal(actx.sources.length, 1, 'ordinary stop allows a later start');
      assert.equal(radio.playing, true);
      assert.equal(actx.sources[0].loop, true);
      assert.equal(actx.sources[0].loopStart, MARKET_MUSIC.loopStartSec);
      assert.equal(actx.sources[0].loopEnd, MARKET_MUSIC.loopEndSec);
      assert.equal(actx.sources[0].offset, MARKET_MUSIC.loopStartSec);
      const gainNode = actx.gains[0];
      radio.stop();
      // Gain is anchored before fading out and source disconnects via onended.
      assert(
        gainNode.gain.events.some((ev): boolean => ev[0] === 'set'),
        'stop anchors current gain before fade-out'
      );
      assert.equal(actx.sources[0].disconnected, true, 'source disconnects on stop completion');
      assert.equal(gainNode.disconnected, true, 'gain disconnects on stop completion');
      radio.dispose();
    } else {
      // Disposed radio refuses any subsequent start() or warm().
      await radio.start();
      assert.equal(radio.playing, false);
      assert.equal(actx.sources.length, 0);
    }
  }

  // Short non-loopable buffer falls back cleanly to 0..duration.
  const shortCtx = createAudioContext();
  shortCtx.decodeAudioData = async (): Promise<AudioBuffer> =>
    new FixtureAudioBuffer({ duration: 1.5 });
  const shortRadio = new TentRadio(shortCtx, { bus: (): AudioNode => shortCtx.createGain() });
  await shortRadio.start();
  assert.equal(shortCtx.sources[0].loopStart, 0);
  assert.equal(shortCtx.sources[0].loopEnd, 1.5);
  assert.equal(shortCtx.sources[0].offset, 0);
  shortRadio.dispose();
} finally {
  globalThis.fetch = origFetch;
}
console.log('Audio API fallback, pending session startup and deferred shop-radio cleanup passed');

function deleteProperty(name: string): void {
  Reflect.deleteProperty(globalThis, name);
}
