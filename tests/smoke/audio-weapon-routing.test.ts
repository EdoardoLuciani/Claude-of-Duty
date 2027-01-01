import { test } from 'bun:test';
import assert from 'node:assert/strict';

import { Vector3 } from 'three';

import { AudioSystem } from '../../src/audio/index.ts';
import { WeaponSampleBank } from '../../src/audio/samples.ts';
import type { SpatialField } from '../../src/audio/spatial.ts';
import type { WeaponProfile } from '../../src/audio/types.ts';
import { resolveProfile, WEAPON_PROFILES } from '../../src/audio/weapons.ts';
import { Rng } from '../../src/core/rng.ts';
import type { MuzzleGas } from '../../src/weapons/attachment-rules.ts';
import { WEAPON_DEFS } from '../../src/weapons/defs.ts';
import {
  at,
  audioFixture,
  FixtureAudioBuffer,
  fixtureBuffer,
  fixtureEntries,
  fixtureMixer,
} from '../lib/audio-fixture.ts';
import { fixture } from '../lib/fixture.ts';

// Exercise the real event-definition seam and sample bank, with no synthesis nodes.
test('every firearm bank switches on the next shot at every range', (): void => {
  const { actx, sources } = audioFixture(3);
  const audio = new AudioSystem(),
    samples = new WeaponSampleBank(actx);
  const profiles: WeaponProfile[] = [
    ...Object.values(WEAPON_PROFILES),
    ...Object.keys(WEAPON_PROFILES).flatMap(
      (name): WeaponProfile | never[] => resolveProfile(name, true) ?? []
    ),
  ];
  for (const profile of profiles) {
    samples.buffers[profile.sample] = [
      new FixtureAudioBuffer({ duration: 3, kind: profile.sample }),
    ];
    samples.buffers[profile.distantSample] = [
      new FixtureAudioBuffer({ duration: 4, kind: profile.distantSample }),
    ];
  }
  audio.running = true;
  audio.actx = actx;
  audio.samples = samples;
  audio.rng = new Rng(1);
  audio.mixer = fixtureMixer(actx);
  audio.field = fixture<SpatialField>({
    distanceTo: ({ x }): number => Math.abs(x),
    occlusionAt: (_x, _y, z): number => (z ? 1 : 0), // anything off the x axis is walled off
  });
  type Seen = { profile: WeaponProfile | undefined; path: string; buffers: string[] };
  const captured: Seen[] = [];
  const gains: number[] = [];
  function capture(
    options: NonNullable<Parameters<AudioSystem['_playAt']>[2]>,
    distance: number,
    path: string
  ): boolean {
    const before = sources.length;
    const voice = audio._build('shot', 4, distance, options);
    captured.push({
      profile: options.profile,
      path,
      buffers: sources.slice(before).map((s): string => fixtureBuffer(s.buffer).kind),
    });
    assert.equal(voice.send, 0, 'recorded decay only');
    assert.equal(voice.node.gain.value, options.level ?? 1, 'no per-profile boost');
    return true;
  }
  audio._playDry = (kind, options, bus, send): boolean => {
    assert.equal(kind, 'shot');
    assert.equal(bus, 'weapons');
    assert.equal(send, 0);
    assert(options);
    return capture(options, 0, 'dry');
  };
  audio._playAt = (kind, { x }, options): boolean => {
    assert.equal(kind, 'shot');
    assert(options);
    assert((options.gain ?? 1) <= 1, 'no per-shot boost');
    gains.push(options.gain ?? 1);
    return capture(options, Math.abs(x), 'spatial');
  };
  const expected = {
    rifle: 'rifle',
    mcx: 'mcx',
    pistol: 'pistol',
    lmg: 'lmg',
    smg: 'mpx',
    sniper: 'sniper',
    shotgun: 'shotgun',
  } as const;
  function expectedBanks(profile: WeaponProfile, distance: number): string[] {
    if (distance <= 20) return [profile.sample];
    return distance >= 140 ? [profile.distantSample] : [profile.sample, profile.distantSample];
  }
  for (const [id, key] of fixtureEntries(expected)) {
    const def = WEAPON_DEFS[id],
      original = JSON.stringify(def);
    const weapon: typeof def & { muzzleGas: MuzzleGas } = { ...def, muzzleGas: 'open' };
    // The player's own gun, then an enemy's from arm's length outwards.
    for (const distance of [0, 1, 20, 45, 70, 140, 300]) {
      for (const suppressed of [false, true, false]) {
        weapon.muzzleGas = suppressed ? 'trapped' : 'open';
        const expectedProfile = resolveProfile(key, suppressed);
        assert(
          expectedProfile && expectedProfile.sample === `${key}${suppressed ? '-suppressed' : ''}`
        );
        captured.length = 0;
        audio._onFire({
          weapon,
          origin: new Vector3(distance, 0, 0),
          actor: distance ? null : { isPlayer: true },
          dir: new Vector3(),
        });
        assert.deepEqual(
          captured,
          [
            {
              profile: expectedProfile,
              path: distance ? 'spatial' : 'dry',
              buffers: expectedBanks(expectedProfile, distance),
            },
          ],
          `${id}: next shot follows suppression state`
        );
      }
    }
    assert.equal(JSON.stringify(def), original, 'routing does not mutate definitions');
  }
  // Enemies firing behind a wall barely soften one shooting in the open, even from farther away.
  const shoot = (id: number, x: number, z: number): void =>
    audio._onFire({
      weapon: 'ai_rifle',
      origin: new Vector3(x, 0, z),
      actor: { id },
      dir: new Vector3(),
    });
  actx.currentTime += 1;
  gains.length = 0;
  for (const id of [1, 2, 3]) shoot(id, 10, 1);
  shoot(4, 20, 0);
  assert(at(gains, -1) > 0.9);
  // A suppressed player gun pushes enemy fire back while it shoots.
  actx.currentTime += 1;
  audio._onFire({
    weapon: { ...WEAPON_DEFS.mcx, muzzleGas: 'trapped' },
    origin: new Vector3(),
    actor: { isPlayer: true },
    dir: new Vector3(),
  });
  shoot(4, 20, 0);
  assert.equal(at(gains, -1), 0.5);
  assert.equal(WEAPON_DEFS.smg.audio, 'mpx');
  assert.equal(resolveProfile(null), WEAPON_PROFILES.rifle);
  assert.equal(resolveProfile('ai_rifle'), WEAPON_PROFILES.rifle);
});
