import { test } from 'bun:test';
import assert from 'node:assert/strict';

import { Vector3 } from 'three';

import {
  CASING_BANK,
  COMBAT_MIX,
  COMBAT_URLS,
  dryBank,
  nearMissGain,
} from '../../src/audio/combat.ts';
import { AudioSystem } from '../../src/audio/index.ts';
import type { BusName } from '../../src/audio/mixer.ts';
import { reloadKind } from '../../src/audio/reloads.ts';
import { WeaponSampleBank } from '../../src/audio/samples.ts';
import { SpatialField } from '../../src/audio/spatial.ts';
import { hasOwn } from '../../src/core/guards.ts';
import { EventBus } from '../../src/core/registry.ts';
import { Rng } from '../../src/core/rng.ts';
import { SURFACE_NAMES, type SurfaceName } from '../../src/physics/surfaces.ts';
import type { UiSystem } from '../../src/ui/index.ts';
import { WEAPON_IDS } from '../../src/weapons/defs.ts';
import { WeaponSystem } from '../../src/weapons/index.ts';
import {
  at,
  audioFixture,
  FixtureAudioBuffer,
  fixtureBuffer,
  fixtureEntries,
  fixtureMixer,
  fixtureTakes,
} from '../lib/audio-fixture.ts';
import { createTestContext, createTestInput } from '../lib/context.ts';
import { fixture } from '../lib/fixture.ts';
import { initializePlayer, presentationViewmodel } from '../lib/player-fixture.ts';

test('recorded combat foley routes by material, family and timing', (): void => {
  const { actx, sources } = audioFixture(2);
  const gains = actx.gains;
  const bank = new WeaponSampleBank(actx),
    rng = new Rng(535);
  fixtureTakes(bank.hitBuffers, COMBAT_URLS, 0.2, 0.01);

  const audio = new AudioSystem();
  audio.actx = actx;
  audio.samples = bank;
  audio.rng = rng;
  for (const [miss, expected] of [
    [0, 1],
    [0.5, 1],
    [3, 0.6],
    [6, 0.1],
    [100, 0.1],
  ] as const)
    assert(Math.abs(nearMissGain(miss) - expected) < 1e-12);
  let previous = 1;
  for (let miss = 0; miss < 8; miss += 0.01) {
    const value = nearMissGain(miss);
    assert(value > 0 && value <= previous);
    previous = value;
  }
  audio._build('whizz', 4, 1, { miss: 3, level: 0.5 });
  assert.equal(fixtureBuffer(at(sources, -1).buffer).key, 'whizz');
  assert(Math.abs(at(gains, -1).gain.value - 0.3 * COMBAT_MIX.whizzLevel) < 1e-12);
  for (const [surface, key] of fixtureEntries(CASING_BANK)) {
    const result = audio._build('shell', 4, 1, { surface: surfaceName(surface) });
    assert.equal(fixtureBuffer(at(sources, -1).buffer).key, key);
    assert.equal(result.end, 4 + fixtureBuffer(at(sources, -1).buffer).duration + 0.02);
    assert.equal(result.send, COMBAT_MIX.casingSend);
  }
  for (const [weapon, expected] of [
    ['rifle', 'dry-ar'],
    ['mcx', 'dry-ar'],
    ['lmg', 'dry-ar'],
    ['pistol', 'dry-pistol'],
    ['smg', 'dry-smg'],
    ['sniper', 'dry-bolt'],
    ['shotgun', 'dry-shotgun'],
  ] as const) {
    assert.equal(dryBank(weapon), expected);
    audio._build('dryfire', 4, 0, { dryWeapon: weapon });
    assert.equal(fixtureBuffer(at(sources, -1).buffer).key, expected);
  }
  audio._build('grenade_throw', 4, 0, { level: 0.8 });
  assert.equal(fixtureBuffer(at(sources, -1).buffer).key, 'grenade-throw');
  assert.equal(at(sources, -1).when, 4);
  assert.equal(at(gains, -1).gain.value, 0.8);
  for (const key of ['supply', 'gear'] as const)
    bank.hitBuffers[key] = [new FixtureAudioBuffer({ key })];
  audio._build('market_buy', 4, 0, { level: 0.5 });
  assert.deepEqual(
    sources.slice(-2).map((source): string => fixtureBuffer(source.buffer).key),
    ['supply', 'gear'],
    'buying supplies is recorded, not synthesized'
  );
  for (const id of WEAPON_IDS) {
    const kind = reloadKind(id, 'boltclose');
    assert(kind, id + ': every shop weapon has an equip recording');
    bank.reloadBuffers[kind] = [new FixtureAudioBuffer({ key: kind })];
    assert.equal(audio._build('market_equip', 4, 0, { reloadWeapon: id }).send, 0);
    assert.equal(fixtureBuffer(at(sources, -1).buffer).key, kind);
  }
  for (const [phase, expected] of [
    ['start', 'gear'],
    ['magout', 'sniper-out'],
    ['magin', 'sniper-in'],
    ['charge', 'ar-charge'],
    ['boltclose', 'ar-close'],
    ['end', 'gear'],
  ] as const) {
    assert.equal(reloadKind('lmg', phase), expected, `lmg/${phase}`);
  }
  // Public grenade callbacks keep physical handling on foley, hit feedback on UI.
  const calls: Parameters<AudioSystem['_playDry']>[] = [];
  audio._playDry = (...args): boolean => {
    calls.push(args);
    return true;
  };
  for (const cue of ['grenade_throw', 'hitmarker']) audio.ui(cue, 0.9);
  assert.deepEqual(
    calls.map((c): BusName | undefined => c[2]),
    ['foley', 'ui']
  );
  assert(calls.every((c): boolean => c[1]?.level === 0.9));
  // Firefox has no AudioParam listener pose; the deprecated setters must carry it.
  const listenerPose: number[][] = [];
  SpatialField.prototype.setListener.call(
    {
      listenerPos: new Vector3(),
      actx: {
        currentTime: 0,
        listener: {
          setPosition: (...position: number[]): void => void listenerPose.push(position),
          setOrientation: (...orientation: number[]): void => void listenerPose.push(orientation),
        },
      },
    },
    ...([1, 2, 3, 0, 0, -1, 0, 1, 0] as const)
  );
  assert.deepEqual(listenerPose, [
    [1, 2, 3],
    [0, 0, -1, 0, 1, 0],
  ]);
  audio.running = true;
  // Keep reached-segment ownership, shot deduplication and local-shooter rejection.
  const nearCalls: Parameters<AudioSystem['_playAt']>[] = [];
  audio.field = fixture<SpatialField>({ listenerPos: new Vector3(0, 1.6, 0) });
  audio._playAt = (...args): boolean => {
    nearCalls.push(args);
    return true;
  };
  const segment = {
    from: new Vector3(-10, 1.6, -1),
    to: new Vector3(10, 1.6, -1),
    shot: 123,
    shooter: null,
    weapon: 'rifle' as const,
    speed: 0,
  };
  audio._onBulletSegment(segment);
  audio._onBulletSegment(segment);
  assert.equal(nearCalls.length, 1);
  assert.equal(nearCalls[0][0], 'whizz');
  assert.equal(nearCalls[0][2]?.noDelay, true);
  audio._onBulletSegment({ ...segment, shot: 124, from: new Vector3(0, 1.6, 0) });
  assert.equal(nearCalls.length, 1, 'own muzzle does not generate a pass-by');
  audio._onBulletSegment({
    ...segment,
    shot: 125,
    from: new Vector3(-10, 1.6, -6),
    to: new Vector3(10, 1.6, -6),
  });
  assert.equal(nearCalls.length, 1, 'out-of-range rounds are culled');
  // An enemy reload is heard at the enemy; the player's own stays head-locked.
  const dryBefore = calls.length;
  audio._onReload({ weapon: 'ai_rifle', phase: 'start', position: new Vector3(4, 0, -9) });
  assert.deepEqual(at(nearCalls, -1).slice(0, 2), ['reload', new Vector3(4, 0, -9)]);
  assert.equal(calls.length, dryBefore);
  audio._onReload({ weapon: 'rifle', phase: 'magout' });
  assert.equal(at(calls, -1)[0], 'reload');
  assert.equal(nearCalls.length, 2);
  // A squad firing together is as loud as one rifle, but the clearest keeps its level.
  const share = (actor: string, level: number): number => audio._shareEnemyFire(actor, level);
  assert.equal(share('clear', 0.4), 1);
  assert(Math.abs(share('equal', 0.4) - Math.SQRT1_2) < 1e-12);
  assert(share('faint', 0.1) < 0.6);
  actx.currentTime += 1.5;
  assert.equal(share('faint', 0.1), 1, 'alone again once the others stop');
  assert(share('clear', 0.4) > 0.95, 'a distant or walled-off rifle barely softens a clear one');
  // A hit on the player pushes enemy fire back; the player's own gun is never turned down.
  audio.mixer = fixtureMixer(actx);
  actx.currentTime += 1.5;
  audio._onDamageTaken({
    amount: 20,
    armourAbsorbed: 0,
    plateBreak: false,
    health: 80,
    armour: 0,
    direction: 0,
    from: new Vector3(0, 0, -9),
  });
  assert.equal(share('clear', 0.4), 0.5);
  // The first state report is not a stance change, so it must not rustle.
  const reported = { sprinting: true, sliding: false, ads: false, grounded: true, mantling: false };
  calls.length = 0;
  audio._onPlayerState({ ...reported, state: 'sprint', stance: 'stand' });
  assert.equal(calls.length, 0);
  audio._onPlayerState({ ...reported, state: 'crouch', stance: 'crouch' });
  assert.deepEqual(
    calls.map((c): string => c[0]),
    ['cloth']
  );

  // Real empty-trigger producer: click only, cooldown respected, no shot side effects.
  const weapon = new WeaponSystem(),
    dryCalls: Parameters<AudioSystem['play']>[] = [];
  const state = weapon._makeState('pistol');
  state.chambered = false;
  state.mag = 0;
  weapon.states.set('pistol', state);
  weapon._hideModuleEffects = (): void => {};
  weapon.audio = new AudioSystem();
  weapon.audio.play = (...args): boolean => {
    dryCalls.push(args);
    return true;
  };
  const events = new EventBus();
  events.emit = (): never => {
    throw Error('empty trigger emitted gameplay evidence');
  };
  weapon.ctx = createTestContext({ events, rng });
  weapon.player = initializePlayer(weapon.ctx);
  weapon.viewmodel = presentationViewmodel(weapon.ctx);
  weapon.ui = fixture<UiSystem>({ clearPrompt(): void {}, setPrompt(): void {} });
  assert.equal(weapon.trigger.tryFire(), false);
  assert.deepEqual(dryCalls, [['dryfire', null, { dryWeapon: 'pistol' }]]);
  assert.equal(weapon.trigger.pendingShots, 0);
  assert.equal(weapon.trigger.cooldown, 0.25);
  assert.equal(weapon.trigger.tryFire(), false);
  assert.equal(dryCalls.length, 1, 'cooldown prevents duplicate click');
  weapon.trigger.cooldown = 0;
  const grenadeInput = createTestInput();
  grenadeInput._pressed.add('KeyG');
  weapon.grenade.update(0, grenadeInput, true);
  assert.equal(weapon.trigger.tryFire(), false);
  assert.equal(dryCalls.length, 1);
  weapon.grenade.stow();
  weapon.disabled = true;
  assert.equal(weapon.trigger.tryFire(), false);
  assert.equal(dryCalls.length, 1);

  function surfaceName(name: string): SurfaceName {
    assert(hasOwn(CASING_BANK, name));
    const surface = SURFACE_NAMES.find((surface): boolean => surface === name);
    assert(surface);
    return surface;
  }
});
