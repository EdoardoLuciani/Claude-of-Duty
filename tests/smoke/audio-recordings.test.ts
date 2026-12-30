import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';

import { CALLOUT_URLS } from '../../src/audio/callouts.ts';
import { COMBAT_URLS } from '../../src/audio/combat.ts';
import { ENVIRONMENT_URLS } from '../../src/audio/environment.ts';
import { EXPLOSION_URLS } from '../../src/audio/explosions.ts';
import { FOLEY_URLS } from '../../src/audio/foley-urls.ts';
import { HIT_URLS } from '../../src/audio/hits.ts';
import { RADIO_URLS } from '../../src/audio/radio.ts';
import { REACTION_URLS } from '../../src/audio/reactions.ts';
import { RELOAD_URLS } from '../../src/audio/reloads.ts';
import { WeaponSampleBank } from '../../src/audio/samples.ts';
import reports from '../../src/audio/samples/weapon-reports-provenance.json' with { type: 'json' };
import {
  createAudioContext,
  FixtureAudioBuffer,
  fixtureBuffer,
  fixtureEntries,
} from '../lib/audio-fixture.ts';

/** Every bank of recordings besides the firearm reports and the heartbeat. */
test('every local recording loads once in take order, or fails the boot', async (): Promise<void> => {
  const AUDIO_BANKS: ReadonlyArray<Record<string, readonly string[]>> = [
    CALLOUT_URLS,
    ENVIRONMENT_URLS,
    EXPLOSION_URLS,
    FOLEY_URLS,
    HIT_URLS,
    RADIO_URLS,
    REACTION_URLS,
    RELOAD_URLS,
    COMBAT_URLS,
  ];
  // Resolve like the browser when the site is hosted under a subdirectory.
  const page = new URL('https://example.test/game/');
  const root = new URL('../../public/audio/samples/', import.meta.url);
  const relative = (url: string): string => {
    const prefix = new URL('audio/samples/', page).href;
    const resolved = new URL(url, page).href;
    assert(resolved.startsWith(prefix), `${url}: served from ${prefix}`);
    return resolved.slice(prefix.length);
  };
  const fetched: string[] = [];
  let missing: string | undefined;
  const pending: Array<() => void> = [];
  const actx = createAudioContext();
  actx.decodeAudioData = (bytes): Promise<AudioBuffer> =>
    new Promise((resolve): void => {
      pending.push((): void =>
        resolve(new FixtureAudioBuffer({ name: new TextDecoder().decode(bytes), duration: 0.5 }))
      );
    });
  const bank = new WeaponSampleBank(actx);
  const fetch = globalThis.fetch;
  try {
    globalThis.fetch = Object.assign(
      async (input: Parameters<typeof fetch>[0]): Promise<Response> => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        fetched.push(relative(url));
        const name = relative(url);
        return new Response(new TextEncoder().encode(name), {
          status: name === missing ? 404 : 200,
        });
      },
      { preconnect: fetch.preconnect }
    );
    const loading = bank.load();
    await new Promise((resolve): NodeJS.Immediate => setImmediate(resolve));
    assert.equal(pending.length, fetched.length);
    // Completing decodes backwards must not reorder the takes.
    for (const finish of pending.reverse()) finish();
    await loading;

    let decodes = 0;
    actx.decodeAudioData = async (): Promise<AudioBuffer> => {
      decodes++;
      if (missing === 'decode') throw Error('invalid recording');
      return new FixtureAudioBuffer();
    };
    const shared = new WeaponSampleBank(actx);
    await shared.load(false);
    assert.equal(decodes, pending.length - Object.values(CALLOUT_URLS).flat().length);
    for (const key of Object.keys(CALLOUT_URLS)) assert(!Object.hasOwn(shared.hitBuffers, key));
    // One bad recording fails the boot, once every other job has settled.
    const banks = AUDIO_BANKS.map((bank): string => relative(Object.values(bank)[0][0]));
    for (missing of [
      'mpx-1.opus',
      'rifle-suppressed-1.opus',
      'mcx-distant-1.opus',
      ...banks,
      'decode',
    ]) {
      decodes = 0;
      await assert.rejects(
        new WeaponSampleBank(actx).load(),
        missing === 'decode' ? /invalid recording/ : /HTTP 404/
      );
      assert.equal(decodes, pending.length - Number(missing !== 'decode'), missing);
    }
  } finally {
    globalThis.fetch = fetch;
  }
  const localFiles = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(
    (name): boolean => name.endsWith('.opus')
  );
  assert.deepEqual(
    fetched.slice(0, pending.length).sort(),
    localFiles.sort(),
    'every local recording is loaded once'
  );
  for (const [name, recording] of Object.entries(reports.files)) {
    const bytes = readFileSync(new URL(`${name}.opus`, root));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), recording.sha256, name);
  }
  for (const banks of AUDIO_BANKS) {
    for (const [kind, urls] of fixtureEntries(banks)) {
      const reload = urls[0].includes('/reloads/');
      const buffers = (
        reload ? fixtureEntries(bank.reloadBuffers) : fixtureEntries(bank.hitBuffers)
      ).find(([key]): boolean => key === kind)?.[1];
      assert(buffers);
      assert.deepEqual(
        buffers.map((buffer): string => fixtureBuffer(buffer).name),
        urls.map(relative),
        kind
      );
    }
  }
  for (const [kind, buffers] of fixtureEntries(bank.buffers)) {
    assert(buffers);
    assert.deepEqual(
      buffers.map((buffer): string => fixtureBuffer(buffer).name),
      buffers.map((_, i): string => `${kind}-${i + 1}.opus`)
    );
  }
  assert.equal(fixtureBuffer(bank.heartbeatBuffer).name, 'heartbeat.opus');
});
