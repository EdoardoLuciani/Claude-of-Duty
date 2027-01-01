/**
 * Bandage healing.
 *
 * Replaces passive regen with hold-to-heal consumables. Covers the contract
 * in issue #287: no waiting refill, cancel preserves the item, completion
 * heals and consumes once, armour-only hits do not cancel, health damage does.
 */
import { test } from 'bun:test';
import assert from 'node:assert/strict';

import { Object3D } from 'three';

import { AudioSystem } from '../../src/audio/index.ts';
import reference from '../../src/audio/samples/reference.json';
import { bindingLabel, DEFAULT_BINDINGS } from '../../src/core/bindings.ts';
import type { EngineContext } from '../../src/core/context.ts';
import type { EngineEventMap } from '../../src/core/events.ts';
import type { Input } from '../../src/core/input.ts';
import { MarketSystem } from '../../src/market/index.ts';
import { Health } from '../../src/player/health.ts';
import type { PlayerSystem } from '../../src/player/index.ts';
import { HEALING, HEALTH } from '../../src/player/tuning.ts';
import type { RenderSystem } from '../../src/render/index-webgpu.ts';
import { createBackdrop } from '../../src/render/webgpu-pipeline.ts';
import { UiSystem } from '../../src/ui/index.ts';
import { Prompt } from '../../src/ui/prompts.ts';
import { FEED, HEAL_BEATS, HEAL_SECONDS } from '../../src/weapons/bandage-motion.ts';
import type { WeaponDef } from '../../src/weapons/defs.ts';
import { WeaponSystem } from '../../src/weapons/index.ts';
import type { WeaponEntry } from '../../src/weapons/runtime-types.ts';
import { Viewmodel } from '../../src/weapons/viewmodel.ts';
import { createTestContext, createTestInput } from '../lib/context.ts';
import type { TestProviders } from '../lib/context.ts';
import { fixture } from '../lib/fixture.ts';
import {
  initializePlayer,
  initializeWeapons,
  presentationViewmodel,
} from '../lib/player-fixture.ts';
import { installUiDocument } from '../lib/ui-fixture.ts';

// Unlike a bare assert, this does not narrow the state under test.
const check = (name: string, cond: boolean): void => assert(cond, name);

function makeHealth(): Health {
  return new Health(createTestContext(), null);
}

test('waiting never restores health and a heal clamps at max', (): void => {
  const hp = makeHealth();
  hp.damage(45, null);
  check('damage lands on health', Math.abs(hp.value - 55) < 1e-6);
  for (let i = 0; i < 600; i++) {
    hp.ctx.time.elapsed += 1 / 60;
    hp.update(1 / 60);
  }
  check('waiting never restores health', Math.abs(hp.value - 55) < 1e-6);
  check('heal clamps at max and returns applied', hp.heal(80) === 45 && hp.value === 100);
  hp.dead = true;
  hp.value = 0;
  check('heal refuses a dead player', hp.heal(50) === 0 && hp.value === 0);
});

test('a racing heart still rests longer than the gap inside a beat', (): void => {
  const hp = makeHealth();
  hp.setDebugValue(1);
  let beat = 0;
  const beats: number[] = [];
  hp.ctx.events.on('player:heartbeat', (): void => void beats.push(beat));
  for (; beat < 600; beat++) hp.update(1 / 60);
  const [lub, dub] = reference.files.heartbeat.pulsePeaksSec;
  const gap = dub - lub;
  for (const [i, onset] of HEALTH.effect.thumps.entries()) {
    const rise = [lub, dub][i] - onset;
    assert(rise >= 0 && rise < 0.03, 'the lens pulses with the recording');
  }
  assert(beats.length > 10, 'the heart keeps beating');
  for (let i = 1; i < beats.length; i++)
    assert((beats[i] - beats[i - 1]) / 60 - gap > gap * 1.4, 'thumps stay in pairs');
});

test('crossfire splashes both sides, then clears', (): void => {
  const hp = makeHealth();
  const right = hp.ctx.camera.position.clone(),
    left = right.clone();
  right.x += 5;
  left.x -= 5;
  hp.damage(20, right);
  hp.damage(20, left);
  hp.damage(20, right);
  const [first, second] = hp.splashes;
  assert(first.x > 0.9 && second.x < -0.5, 'opposite hits do not cancel');
  assert(Math.abs(first.y) + Math.abs(second.y) < 1e-6);
  for (let i = 0; i < 600; i++) hp.update(1 / 60);
  assert(first.length() + second.length() < 0.001);
});

test('armour absorbs damage before health', (): void => {
  const hp = makeHealth();
  hp.addArmour(50);
  hp.damage(20, null);
  check('armour-only hit leaves health full', hp.value === 100 && hp.armour === 35);
  const dealt = hp.damage(80, null);
  check('overflow reaches health', dealt === 25 && hp.value === 75);
});

class HealingWeapons extends WeaponSystem {
  begun = 0;
  ended = 0;
  shown = 0;
  override beginHeal(): boolean {
    this.begun++;
    return true;
  }
  override endHeal(): void {
    this.ended++;
  }
  override setHealProgress(p: number): void {
    this.shown = p;
  }
}

/** An injured player, already holding the heal key when `start` is set. */
function makePlayer(start = true): {
  player: PlayerSystem;
  input: Input;
  weapons: HealingWeapons;
  events: EngineEventMap['player:heal'][];
} {
  const events: EngineEventMap['player:heal'][] = [];
  const input = createTestInput();
  const weapons = new HealingWeapons();
  const ctx = createTestContext({ input, providers: { weapons, audio: new AudioSystem() } });
  ctx.events.on('player:heal', (p): number => events.push({ ...p }));
  const player = initializePlayer(ctx);
  player.health.value = 40;
  if (start) pressHeal(player, input);
  return { player, input, weapons, events };
}
function pressHeal(player: PlayerSystem, input: Input): void {
  input.down.add('KeyH');
  input._pressed.add('KeyH');
  player.healCtrl.update(0);
  input._pressed.clear();
}
const MOTIONS = ['sprinting', 'sliding', 'mantling', 'airborne', 'jumped'] as const;
function setMotion(
  { movement }: PlayerSystem,
  motion: (typeof MOTIONS)[number],
  active: boolean
): void {
  if (motion === 'mantling') movement.mantleMotion.active = active;
  else if (motion === 'airborne') movement.grounded = !active;
  else movement[motion] = active;
}

test('holding heals, and releasing early grants nothing', (): void => {
  const { player, input, weapons, events } = makePlayer();
  check('starts while injured with a bandage', player.healCtrl.active && weapons.begun === 1);
  player.healCtrl.update(1.5);
  check(
    'partial hold grants no health',
    player.health.value === 40 && player.healCtrl.bandages === 2
  );
  input.down.clear();
  player.healCtrl.update(0);
  check(
    'release cancels without consuming',
    !player.healCtrl.active && player.healCtrl.bandages === 2 && player.health.value === 40
  );
  check(
    'cancel event fired',
    events.some((e): boolean => e.phase === 'cancel')
  );
  input.down.add('KeyH');
  player.healCtrl.update(0);
  check('holding after cancel does not restart', !player.healCtrl.active);
  pressHeal(player, input);
  check(
    'fresh press restarts with no saved progress',
    player.healCtrl.active && player.healCtrl.progress === 0
  );
  player.healCtrl.update(HEALING.duration);
  check(
    'completion heals 50 and consumes one',
    player.health.value === 90 && player.healCtrl.bandages === 1
  );
  check(
    'completion is atomic',
    events.some((e): boolean => e.phase === 'complete' && e.amount === 50)
  );
  check('weapon presentation ended on complete', weapons.ended >= 2);
  input.down.add('KeyH');
  player.healCtrl.update(0);
  check(
    'holding after complete does not spend another',
    player.healCtrl.bandages === 1 && !player.healCtrl.active
  );
});

// These requests are checked before weapons/UI run on the completion frame.
for (const request of [
  'fire',
  'reload',
  'inspect',
  'grenade',
  'radio',
  'pause',
  'slot1',
  'slot2',
  'wheel-up',
  'wheel-down',
] as const)
  test(`${request} interrupts a completing heal`, (): void => {
    const { player, input, weapons, events } = makePlayer();
    player.healCtrl.elapsed = HEALING.duration - 0.01;
    if (request === 'wheel-up') input.wheel = 1;
    else if (request === 'wheel-down') input.wheel = -1;
    else input._pressed.add(DEFAULT_BINDINGS[request][0]);
    player.healCtrl.update(1 / 60);
    check(
      `final-frame ${request} cancels without healing or spending`,
      !player.healCtrl.active &&
        player.health.value === 40 &&
        player.healCtrl.bandages === 2 &&
        events.at(-1)?.phase === 'cancel' &&
        events.at(-1)?.reason === 'interrupt'
    );
    check('a cancelled heal never shows a finished dressing', weapons.shown < 1);
  });

for (const guard of ['release', 'frozen', 'disabled', 'dead'])
  test(`${guard} prevents a heal from completing`, (): void => {
    const { player, input, events } = makePlayer();
    if (guard === 'release') input.down.clear();
    if (guard === 'frozen') input.frozen = true;
    if (guard === 'disabled') input.enabled = false;
    if (guard === 'dead') player.health.dead = true;
    player.healCtrl.update(HEALING.duration);
    check(
      `final-frame ${guard} wins over completion`,
      !player.healCtrl.active &&
        player.health.value === 40 &&
        player.healCtrl.bandages === 2 &&
        events.at(-1)?.phase === 'cancel' &&
        events.at(-1)?.reason === (guard === 'release' ? 'release' : 'interrupt')
    );
  });

for (const request of ['flashlight', 'use'] as const)
  test(`${request} does not interrupt a heal`, (): void => {
    const { player, input, events } = makePlayer();
    input._pressed.add(DEFAULT_BINDINGS[request][0]);
    player.healCtrl.update(HEALING.duration);
    check(
      `${request} does not interrupt completion`,
      player.health.value === 90 &&
        player.healCtrl.bandages === 1 &&
        events.at(-1)?.phase === 'complete'
    );
  });

for (const motion of MOTIONS)
  test(`${motion} prevents and interrupts healing`, (): void => {
    const { player, input, events } = makePlayer(false);
    setMotion(player, motion, true);
    pressHeal(player, input);
    check(`${motion} prevents starting`, !player.healCtrl.active);
    setMotion(player, motion, false);
    pressHeal(player, input);
    setMotion(player, motion, true);
    player.healCtrl.update(HEALING.duration);
    check(
      `${motion} wins over completion and preserves health/item`,
      !player.healCtrl.active &&
        player.health.value === 40 &&
        player.healCtrl.bandages === 2 &&
        events.at(-1)?.phase === 'cancel' &&
        events.at(-1)?.reason === 'move'
    );
  });

test('full health cannot start a heal', (): void => {
  const { player, input } = makePlayer(false);
  player.health.value = 100;
  pressHeal(player, input);
  check('full health cannot start', !player.healCtrl.active);
  player.health.value = 40;
  player.healCtrl.bandages = 0;
  pressHeal(player, input);
  check('empty inventory cannot start', !player.healCtrl.active);
  player.healCtrl.bandages = 2;
  player.health.dead = true;
  player.health.value = 0;
  pressHeal(player, input);
  check('dead player cannot start', !player.healCtrl.active);
});

test('a pause or shop interrupt cannot complete a heal', (): void => {
  const { player, weapons } = makePlayer();
  player.controlEnabled = false;
  player.healCtrl.update(0);
  check(
    'pause/shop interrupt cannot complete',
    !player.healCtrl.active && player.healCtrl.bandages === 2
  );
  check('weapon restored on interrupt', weapons.ended >= 1);
});

test('bandages start at two and respect the carry limit', (): void => {
  const { player } = makePlayer();
  check('starting loadout is 2', player.healCtrl.bandages === HEALING.startCount);
  player.healCtrl.add(8);
  check('added bandages respect the carry limit', player.healCtrl.bandages === 4);
  player.healCtrl.bandages = 1;
  player.healCtrl.reset();
  check(
    'reset restores the starting loadout',
    player.healCtrl.bandages === 2 && !player.healCtrl.active
  );
});

test('healing stows the gun and weapon actions cancel it', (): void => {
  const wp = new WeaponSystem();
  const input = createTestInput();
  const ctx = createTestContext({ input });
  const player = initializePlayer(ctx);
  player.cancelHeal = (): void => {
    wp.endHeal();
  };
  const vm = presentationViewmodel(ctx);
  const patch: Partial<WeaponDef> = { label: 'test', magSize: 30, modes: ['auto'], rpm: 700 };
  initializeWeapons(wp, ctx, { player, viewmodel: vm, patch });
  wp.activeId = 'rifle';
  wp.owned = new Set(['rifle', 'smg', 'pistol']);

  check('idle weapons can begin heal', wp.canBeginHeal() === true);
  check(
    'beginHeal stows the gun',
    wp.beginHeal() === true && wp.healing && vm.heldBandage.state === 1
  );
  check('cannot overlap a second heal', wp.canBeginHeal() === false);
  const rifle = wp.states.get('rifle');
  assert.ok(rifle);
  rifle.chambered = false;
  check('empty trigger fires no shot', !wp.trigger.tryFire());
  check('tryFire cancels healing', wp.healing === false);
  rifle.chambered = true;
  assert(wp.beginHeal());
  assert(wp.reloader.start());
  check('reload cancels healing', wp.healing === false);
  check('cannot start during reload', wp.canBeginHeal() === false);
  wp.viewmodel.stopClip();
  assert(wp.beginHeal());
  assert(wp.inspect());
  check('inspect cancels healing', wp.healing === false);
  wp.viewmodel.stopClip();
  input._pressed.add('KeyG');
  wp.grenade.update(0, input, true);
  check('cannot start during grenade', wp.canBeginHeal() === false);
  assert(wp.setWeapon(wp.activeId));
  assert(wp.radio.equip());
  check('cannot start during radio', wp.canBeginHeal() === false);
  assert(wp.setWeapon(wp.activeId));
  wp.endHeal();
});

test('the gun leaves and returns around the bandaging arms', (): void => {
  const vm = new Viewmodel(createTestContext());
  const group = new Object3D();
  vm.active = fixture<WeaponEntry>({ group });
  const { heldBandage } = vm;
  const beats: string[] = [];
  vm.onClipEvent = (name): void => void beats.push(name);
  const bandageTo = (progress: number): void => {
    heldBandage.setProgress(progress);
    heldBandage.update(1 / 60);
  };

  heldBandage.hold();
  bandageTo(0.01);
  check('the gun is lowered in view first', group.visible && !heldBandage.posing);
  bandageTo(0.5);
  check('then the arms take over', !group.visible && heldBandage.posing);
  heldBandage.end();
  heldBandage.update(1 / 60);
  check('a cancel lets the arms fall before the gun shows', !group.visible && heldBandage.posing);
  heldBandage.update(1);
  check('the gun is back', group.visible && !heldBandage.posing);

  heldBandage.hold();
  bandageTo(0.5);
  heldBandage.end();
  heldBandage.hurry();
  check('firing skips the fall', group.visible && !heldBandage.posing);

  heldBandage.hold();
  bandageTo(0.5);
  heldBandage.end();
  heldBandage.hurry();
  vm.heldRadio.hold();
  check('another accessory keeps the gun stowed', !group.visible && !heldBandage.posing);
  vm.heldRadio.end();

  vm.onClipEvent = null;
  heldBandage.hold();
  bandageTo(1);
  heldBandage.end();
  vm.onClipEvent = (name): void => void beats.push(name);

  beats.length = 0;
  heldBandage.hold();
  for (let i = 0; i <= 90; i++) bandageTo(i / 90);
  assert.deepEqual(
    beats,
    HEAL_BEATS.map((beat): string => beat.name),
    'each beat sounds once, in order'
  );
  heldBandage.end();
  assert.equal(beats.at(-1), 'heal:raise', 'the gun is heard coming back up');
});

test('cloth once laid stays on the arm', (): void => {
  for (let t = 0; t < HEAL_SECONDS; t += 1 / 240)
    assert(FEED.at(t + 1 / 240) > FEED.at(t) - 1e-9, `the strip unwinds at ${t.toFixed(2)} s`);
  assert.equal(FEED.at(HEAL_SECONDS), 1);
});

test('Space is swallowed only during gameplay', (): void => {
  const input = createTestInput();
  let n = 0;
  const ev = (code: string): KeyboardEvent =>
    fixture<KeyboardEvent>({
      code,
      preventDefault(): void {
        n++;
      },
    });
  installUiDocument();
  n = 0;
  input._preventBrowserShortcut(ev('Space'));
  check('unlocked Space is not swallowed', n === 0);
  input._gameplayFocus = true;
  n = 0;
  input._preventBrowserShortcut(ev('Space'));
  check('gameplay Space is swallowed', n === 1);
});

// Prompt ownership across heal release, completion, and grenade handoff.
test('the heal prompt keeps its owner across handoffs', (): void => {
  const noop = (): void => {};
  class RecordingPrompt extends Prompt {
    value: Parameters<Prompt['set']>[0] | null = null;
    override set(p: Parameters<Prompt['set']>[0]): void {
      super.set(p);
      this.value = p;
    }
    override clear(): void {
      super.clear();
      this.value = null;
    }
    override update(): void {}
  }
  for (const ending of ['release', 'complete', 'grenade'] as const) {
    const weapons = new WeaponSystem();
    const input = createTestInput();
    input.down.add('KeyH');
    const market = new MarketSystem();
    const render = fixture<RenderSystem>({ backdrop: createBackdrop(), registerPass: noop });
    const providers: TestProviders = { weapons, audio: new AudioSystem(), market, render };
    const ctx: EngineContext = createTestContext({ input, providers });
    const player = initializePlayer(ctx);
    providers.player = player;
    player.health.value = 40;
    const patch: Partial<WeaponDef> = { magSize: 30, modes: ['semi'], spreadAds: 0.1 };
    initializeWeapons(weapons, ctx, { player, patch });
    weapons.activeId = 'rifle';
    weapons.owned = new Set(['rifle', 'pistol']);
    assert.equal(player.healCtrl.tryStart(), true);

    const ui = new UiSystem();
    ui.ctx = ctx;
    ui.menu = fixture<UiSystem['menu']>({ open: false, opacity: 0, update: noop });
    ui.gameOver = fixture<UiSystem['gameOver']>({ opacity: 0, update: noop });
    ui.shop = fixture<UiSystem['shop']>({ active: false, shown: 0, update: noop });
    const prompt = new RecordingPrompt();
    ui.prompt = prompt;
    weapons.ui = ui;
    ui.lateUpdate(1 / 60, ctx);
    assert.deepEqual(render.backdrop.value.toArray(), [0, 1, 1], 'play leaves the picture alone');
    assert.ok(prompt.value);
    assert.equal(prompt.value.text, 'BANDAGING');
    const bandageKey = prompt.value.key;

    if (ending === 'release') input.down.delete('KeyH');
    else if (ending === 'complete') player.healCtrl.elapsed = HEALING.duration - 0.01;
    else input._pressed.add('KeyG');
    player.healCtrl.update(1 / 60);
    weapons.update(1 / 60, ctx);
    if (ending === 'grenade') assert.equal(prompt.value?.text, 'LONG THROW');
    ui.lateUpdate(1 / 60, ctx);
    input._pressed.clear();
    for (let i = 0; i < 60; i++) {
      weapons.update(1 / 60, ctx);
      ui.lateUpdate(1 / 60, ctx);
    }
    assert.equal(player.healCtrl.active, false);
    assert.deepEqual(
      [player.health.value, player.healCtrl.bandages],
      ending === 'complete' ? [90, 1] : [40, 2]
    );
    if (ending === 'grenade') {
      assert.equal(weapons.grenadeEquipped, true);
      assert.equal(prompt.value?.text, 'LONG THROW');
    } else assert.equal(prompt.value, null);
    assert.equal(bandageKey, bindingLabel('heal'));
  }
});
