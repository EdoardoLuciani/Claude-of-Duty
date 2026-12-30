import assert from 'node:assert/strict';

import { CALLOUT_URLS } from '../../src/audio/callouts.ts';
import { WeaponSampleBank } from '../../src/audio/samples.ts';
import { AUDIO_BANKS } from '../lib/audio-banks.ts';
import { createAudioContext, FixtureAudioBuffer } from '../lib/audio-fixture.ts';

let total = 0;
const failedUrls = [
  'mpx-1',
  'rifle-suppressed-1',
  'mcx-distant-1',
  ...AUDIO_BANKS.map((banks): string => Object.values(banks)[0][0]),
];
const fetch = globalThis.fetch;
try {
  for (const failure of [null, ...failedUrls, 'decode']) {
    let decodes = 0;
    globalThis.fetch = Object.assign(
      async (input: Parameters<typeof fetch>[0]): Promise<Response> => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        return new Response(new ArrayBuffer(1), {
          status:
            !failure ||
            failure === 'decode' ||
            !(url === failure || url.endsWith('/' + failure + '.opus'))
              ? 200
              : 404,
        });
      },
      { preconnect: fetch.preconnect }
    );
    const actx = createAudioContext();
    actx.decodeAudioData = async (): Promise<AudioBuffer> => {
      decodes++;
      if (failure === 'decode') throw Error('invalid recording');
      return new FixtureAudioBuffer({ duration: 0.2 });
    };
    const bank = new WeaponSampleBank(actx);
    if (failure)
      await assert.rejects(bank.load(), failure === 'decode' ? /invalid recording/ : /HTTP 404/);
    else {
      await bank.load();
      total = decodes;
    }
    assert.equal(
      decodes,
      failure !== null && failedUrls.includes(failure) ? total - 1 : total,
      'all jobs settle before failure teardown'
    );
    if (failure === null) {
      const shared = new WeaponSampleBank(actx);
      decodes = 0;
      await shared.load(false);
      assert.equal(decodes, total - Object.values(CALLOUT_URLS).flat().length);
      for (const key of Object.keys(CALLOUT_URLS)) assert(!Object.hasOwn(shared.hitBuffers, key));
    }
  }
} finally {
  globalThis.fetch = fetch;
}
console.log('Session recordings, including optional AI callouts, load completely or fail boot');
