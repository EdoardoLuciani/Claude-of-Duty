import assert from 'node:assert/strict';

import * as THREE from 'three';

/**
 * Bun smoke test for the grenade launch flow — no browser.
 *
 * Issue #83: G no longer throws. G equips the grenade (weapon stowed; a
 * weapon key stows it back); LMB held + release cooks and LONG-throws; RMB
 * held + release cooks and SHORT-throws; each throw type has its own
 * viewmodel animation and its own launch velocity. Overcooking detonates in
 * the hand.
 *
 *   bun test ./tests/smoke/smoke-grenades.ts
 */
import { AudioSystem } from '../../src/audio/index.ts';
import type { EngineEventMap } from '../../src/core/events.ts';
import {
  GRENADE_BODY,
  GRENADE_DAMAGE,
  GRENADE_FUSE,
  GRENADE_RADIUS,
} from '../../src/core/grenades.ts';
import { Input } from '../../src/core/input.ts';
import { Rng } from '../../src/core/rng.ts';
import type { FxSystem } from '../../src/fx/index.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import type { RigidBody } from '../../src/physics/rigidbody.ts';
import { RadioSystem } from '../../src/radio/index.ts';
import type { RenderSystem } from '../../src/render/index-webgpu.ts';
import { BASE_ATTACHMENTS } from '../../src/weapons/attachment-rules.ts';
import { WeaponSystem } from '../../src/weapons/index.ts';
import type { WeaponLaser } from '../../src/weapons/laser.ts';
import { createTestContext } from '../lib/context.ts';
import { fixture } from '../lib/fixture.ts';
import {
  inertProjectileSim,
  initializePlayer,
  initializeWeaponStates,
  presentationViewmodel,
} from '../lib/player-fixture.ts';
import { addTriangles } from '../lib/static-world.ts';

// ---- fakes ---------------------------------------------------------------

const calls: string[] = []; // viewmodel grenade calls, in order
const bodies: RigidBody[] = []; // launch history, including bodies already removed
type ExplosionEvent = { type: 'explosion'; payload: EngineEventMap['explosion'] };
const events: ExplosionEvent[] = []; // ctx.events explosion captures

const input = {
  fire: false,
  firePressed: false,
  wheel: 0,
  frozen: false,
  enabled: true,
  down: new Set<string>(),
  _gPressed: false,
  _rmbPressed: false,
  _xPressed: false,
  _digit: 0,
  _action: '',
  ads: false,
  actionPressed(name: string): boolean {
    if (name === this._action) return true;
    if (name === 'grenade') return this._gPressed;
    if (name === 'radio') return this._xPressed;
    if (name === 'fire') return this.firePressed;
    if (name === 'ads') return this._rmbPressed;
    return name === `slot${this._digit}`;
  },
  action(name: string): boolean {
    if (name === 'fire') return this.down.has('Mouse0');
    if (name === 'ads') return this.down.has('Mouse2');
    return false;
  },
  actionReleased(): boolean {
    return false;
  },
};

const ctx = createTestContext({ input: fixture<Input>(input) });
ctx.camera.position.set(0, 1.6, 0);
const player = initializePlayer(ctx);
player.rig.eyePosition.set(0, 1.6, 0);
player.addTrauma = (): void => {};
player.setAdsProgress = (): void => {};
const physics = new PhysicsSystem();
const addRigidBody = physics.addRigidBody.bind(physics);
physics.addRigidBody = (opts): RigidBody => {
  const body = addRigidBody(opts);
  bodies.push(body);
  return body;
};
const wp = new WeaponSystem();
wp.createGrenade = (): THREE.Mesh => new THREE.Mesh();
wp.ctx = createTestContext({
  input: ctx.input,
  camera: ctx.camera,
  providers: { player },
});
wp.ctx.events.on('explosion', (payload): void => {
  events.push({ type: 'explosion', payload });
});
wp.rng = new Rng(0x1234abcd);
wp.sim = inertProjectileSim();
const vm = presentationViewmodel(wp.ctx, calls);
vm.heldGrenade.releasePoint = (out): THREE.Vector3 => out.copy(player.eyePosition);
wp.viewmodel = vm;
wp.physics = physics;
wp.player = player;
initializeWeaponStates(wp);
wp.owned = new Set(['rifle', 'pistol']);
wp.activeId = 'rifle';

const step = (dt = 1 / 60): void => wp.update(dt, wp.ctx);
const pressG = (): void => {
  input._gPressed = true;
  step();
  input._gPressed = false;
};
const pressDigit = (n: number): void => {
  input._digit = n;
  step();
  input._digit = 0;
};
const resetLive = (): void => {
  wp.grenade.clear();
  bodies.length = 0;
  events.length = 0;
};

// ---- number keys select the equipped slots; cycling stays between them ----
wp.setWeaponImmediate('pistol');
pressDigit(1);
assert.equal(wp._switchTo, 'rifle', '1 selects the primary');
wp.setWeaponImmediate('rifle');
pressDigit(2);
assert.equal(wp._switchTo, 'pistol', '2 selects the starting secondary');
wp.setWeaponImmediate('rifle');
assert.equal(wp.nextWeapon(), true);
assert.equal(wp._switchTo, 'pistol');
wp.setWeaponImmediate('pistol');
assert.equal(wp.nextWeapon(), true);
assert.equal(wp._switchTo, 'rifle');
wp.applyBuild('lmg', BASE_ATTACHMENTS);
wp.setWeaponImmediate('pistol');
pressDigit(1);
assert.equal(wp._switchTo, 'lmg', '1 follows the primary slot after a purchase');
wp.applyBuild('rifle', BASE_ATTACHMENTS);
wp.applyBuild('smg', BASE_ATTACHMENTS);
wp.setWeaponImmediate('rifle');
pressDigit(2);
assert.equal(wp._switchTo, 'smg', '2 follows the MPX secondary');
wp.applyBuild('shotgun', BASE_ATTACHMENTS);
wp.setWeaponImmediate('rifle');
pressDigit(2);
assert.equal(wp._switchTo, 'shotgun', '2 follows the shotgun secondary');
wp.resetForNewGame();
wp.owned = new Set(['rifle', 'pistol']);
wp.activeId = 'rifle';

// ---- G equips, never throws or stows; the weapon key stows for free --------
pressG();
assert.equal(wp.grenadeEquipped, true, 'G equips the grenade');
assert.equal(wp.grenade.count, 2, 'equipping spends nothing');
assert(calls.includes('hold'), 'viewmodel holds the grenade');
assert(!calls.some((call): boolean => call.startsWith('throw:')), 'G does not throw');

pressG();
assert.equal(wp.grenadeEquipped, true, 'G again keeps the grenade out');
pressDigit(1);
assert.equal(wp.grenadeEquipped, false, 'the active weapon slot stows the grenade');
assert.equal(wp.grenade.count, 2, 'stowing spends nothing');
assert(calls.at(-1) === 'end', 'viewmodel stows the grenade');
assert.equal(wp.viewmodel.clipName, 'draw', 'the active weapon is drawn back');

// ---- switching weapons while equipped stows the grenade --------------------
pressG();
assert.equal(wp.grenadeEquipped, true);
calls.length = 0;
assert.equal(wp.setWeapon('pistol'), true, 'weapon switch is allowed while equipped');
assert.equal(wp.grenadeEquipped, false, 'the switch stows the grenade');
assert(calls.includes('end'));
wp._switchTo = null; // the harness has no holster clip to complete

// ---- LMB: cook while held, LONG throw on release ---------------------------
pressG();
assert.equal(wp.grenadeEquipped, true);
assert.equal(wp.trigger.tryFire(), false, 'tryFire is blocked while the grenade is equipped');
assert.equal(wp.reloader.start(), false, 'reload is blocked while the grenade is equipped');

input.firePressed = true;
step(); // cook starts
assert.equal(wp.cooking, true, 'LMB starts the cook');
assert.equal(wp.grenade.count, 1, 'the pin is pulled — the grenade is spent');
assert(calls.includes('cook:long'), 'viewmodel cocks for the long throw');
input.firePressed = false;
input.down.add('Mouse0');
input.fire = true;
for (let i = 0; i < 10; i++) step(); // hold: the fuse burns
assert.equal(wp.cooking, true, 'still cooking while the button is held');
assert(!calls.some((call): boolean => call.startsWith('throw:')), 'not thrown while held');
input.down.delete('Mouse0');
input.fire = false;
step(); // release commits the throw
assert.equal(wp.cooking, false, 'release ends the cook');
assert.equal(calls.at(-1), 'throw:long', 'LMB release commits a long throw');

// The release beat spawns the live grenade with the long-launch velocity.
wp._onClipEvent('grenade:release', 'grenadeThrow');
assert.equal(wp.grenade.live.length, 1, 'one live grenade in the world');
assert.equal(bodies.length, 1);
const longVel = bodies[0].linearVelocity;
assert.equal(longVel.y, 2.6, 'long throw has the lofted arc (+2.6 m/s up)');
assert(Math.hypot(longVel.x, longVel.z) > 25, 'long throw leaves much faster than today (30 m/s)');
wp._onClipEvent('grenade:done', 'grenadeThrow');
assert.equal(wp.grenadeEquipped, false, 'the rifle is back after the throw');
resetLive();

// ---- RMB: cook while held, SHORT throw on release --------------------------
pressG();
assert.equal(wp.grenadeEquipped, true);
input._rmbPressed = true;
step(); // cook starts
assert.equal(wp.cooking, true, 'RMB starts the cook');
assert.equal(wp.grenade.count, 0, 'second grenade spent');
assert(calls.includes('cook:short'), 'viewmodel cocks for the short throw');
input._rmbPressed = false;
input.down.add('Mouse2');
for (let i = 0; i < 5; i++) step();
assert.equal(wp.cooking, true, 'still cooking while RMB is held');
input.down.delete('Mouse2');
step(); // release
assert.equal(calls.at(-1), 'throw:short', 'RMB throws SHORT');

wp._onClipEvent('grenade:release', 'grenadeThrow');
assert.equal(bodies.length, 1);
const shortVel = bodies[0].linearVelocity;
assert.equal(shortVel.y, 1.2, 'short throw has the low arc (+1.2 m/s up)');
const shortSpeed = Math.hypot(shortVel.x, shortVel.z);
assert(
  shortSpeed > 10 && shortSpeed < 20,
  `short throw keeps roughly today reach (15 m/s, got ${shortSpeed})`
);
wp._onClipEvent('grenade:done', 'grenadeThrow');
assert.equal(wp.grenadeEquipped, false);
resetLive();

// ---- no grenades left: G cannot equip --------------------------------------
pressG();
assert.equal(wp.grenadeEquipped, false, 'with zero grenades G does not equip');

// ---- overcook detonates in the hand, without synthetic fuse warnings --------
const cookAudio: string[] = [],
  previousAudio = wp.audio;
wp.audio = new AudioSystem();
wp.audio.ui = (kind): boolean => {
  cookAudio.push(kind);
  return true;
};
wp.grenade.count = 2; // a market pack — the harness skipped init()
const overcook = (): void => {
  pressG();
  input.firePressed = true;
  step(); // cook starts
  input.firePressed = false;
  input.down.add('Mouse0');
  input.fire = true;
  const fuseFrames = Math.ceil(GRENADE_FUSE / (1 / 60));
  for (let i = 0; i < fuseFrames + 5; i++) step();
  input.down.delete('Mouse0');
  input.fire = false;
};
overcook();
assert.equal(wp.cooking, false, 'overcook ends the cook');
assert.equal(wp.grenadeEquipped, false, 'overcook drops the grenade in the hand');
const booms = events.filter((e): e is ExplosionEvent => e.type === 'explosion');
assert.equal(booms.length, 1, 'overcook emits exactly one explosion');
assert.deepEqual(
  cookAudio,
  [],
  'arming and holding the full fuse are silent: no rejected pin donor or warning beep'
);
wp.audio = previousAudio;
assert.equal(booms[0].payload.kind, 'grenade', 'overcook selects grenade audio');
assert.equal(booms[0].payload.damage, GRENADE_DAMAGE, 'blast carries the tuned damage');
assert.equal(booms[0].payload.radius, GRENADE_RADIUS, 'blast carries the tuned radius');
assert.equal(wp.grenade.count, 1, 'the overcooked grenade stays spent');

const firstBlast = booms[0].payload;
const firstPosition = firstBlast.position.clone();
const eyeX = player.rig.eyePosition.x;
player.rig.eyePosition.x += 2;
overcook();
player.rig.eyePosition.x = eyeX;
assert.equal(events.length, 2, 'the second overcook emits one more explosion');
assert.equal(
  events[1].payload.position.x - firstPosition.x,
  2,
  'the second blast moves with the player'
);
assert.deepEqual(firstBlast.position, firstPosition, 'the retained first blast does not move');

// ---- simultaneous fuse expiry emits one stable blast per grenade ----------
resetLive();
const releaseOrigin = new THREE.Vector3(0, 1.6, 0);
const secondOrigin = new THREE.Vector3(2, 1.6, 0);
const still = new THREE.Vector3();
wp.grenade.spawn(releaseOrigin, still, 0.001);
wp.grenade.spawn(secondOrigin, still, 0.001);
assert(bodies[0].object3D?.position.equals(releaseOrigin), 'draw at release before physics sync');
step(0);
assert.equal(events.length, 0, 'paused time does not expire a live fuse');
step();
step(); // expired grenades must not detonate twice
assert.deepEqual(
  events.map(({ payload }): THREE.Vector3 => payload.position),
  [secondOrigin, releaseOrigin],
  'detonation positions stay distinct and most recent launch is handled first'
);
for (const { payload } of events) {
  assert.equal(payload.kind, 'grenade', 'thrown grenade selects grenade audio');
  assert.equal(payload.source, player, 'the blast is credited to the player');
  assert.equal(payload.damage, GRENADE_DAMAGE, 'detonation carries the tuned damage');
  assert.equal(payload.radius, GRENADE_RADIUS, 'detonation carries the tuned radius');
}
assert.equal(physics.bodies.bodies.length, 0, 'spent bodies are removed');
assert(bodies.every((body): boolean => body.object3D?.parent === null));
resetLive();

// ---- a follow-through click cannot recook a committed throw ----------------
wp.grenade.count = 2; // market pack — the harness skipped init()
pressG();
assert.equal(wp.grenadeEquipped, true);
input.firePressed = true;
step(); // cook starts
assert.equal(wp.cooking, true);
input.firePressed = false;
input.down.add('Mouse0');
input.fire = true;
for (let i = 0; i < 3; i++) step();
input.down.delete('Mouse0');
input.fire = false;
step(); // release commits the throw
assert.equal(calls.at(-1), 'throw:long', 'release commits the throw');
assert.equal(wp.grenade.count, 1, 'one grenade spent');
const spent = wp.grenade.count;
// The throw is in flight (release beat not reached yet): a follow-through
// click must not start a second cook — no softlock, no extra grenade spent.
input.firePressed = true;
step();
assert.equal(wp.cooking, false, 'follow-through click does not recook before the release beat');
assert.equal(wp.grenade.count, spent, 'follow-through spends nothing');
assert(!wp.trigger.tryFire(), 'the throw stays committed');
input.firePressed = false;
wp._onClipEvent('grenade:release', 'grenadeThrow');
input.firePressed = true;
step(); // same check after the release beat, before grenade:done
assert.equal(wp.cooking, false, 'follow-through click does not recook after the release beat');
assert.equal(wp.grenade.count, spent, 'still no second grenade spent');
assert(!wp.trigger.tryFire(), 'still committed until grenade:done');
input.firePressed = false;
wp._onClipEvent('grenade:done', 'grenadeThrow');
assert.equal(wp.cooking, false, 'grenade:done leaves cooking unset');
assert.equal(wp.grenadeEquipped, false, 'grenade:done stows the hand');
assert.equal(wp.trigger.tryFire(), true, 'the rifle fires again after the throw');
resetLive();

// ---- a weapon switch cannot cancel a committed throw -----------------------
wp.grenade.count = 2; // market pack — the harness skipped init()
pressG();
input.firePressed = true;
step(); // cook starts
input.firePressed = false;
input.down.add('Mouse0');
input.fire = true;
for (let i = 0; i < 3; i++) step();
input.down.delete('Mouse0');
input.fire = false;
step(); // release commits
assert.equal(
  wp.setWeapon('pistol'),
  false,
  'weapon switch is refused while the throw is committed'
);
assert.equal(wp.grenadeEquipped, true, 'the committed grenade stays in hand');
assert.equal(wp.grenade.count, 1, 'the spent grenade is not restored');
wp._onClipEvent('grenade:release', 'grenadeThrow');
assert.equal(wp.setWeapon('pistol'), false, 'still refused after the release beat, before done');
wp._onClipEvent('grenade:done', 'grenadeThrow');
assert.equal(wp.setWeapon('pistol'), true, 'the switch works once the throw finished');
wp._switchTo = null; // the harness has no holster clip to complete
resetLive();

// ---- a weapon-slot change stows an equipped grenade ------------------------
pressG();
assert.equal(wp.grenadeEquipped, true);
calls.length = 0;
assert.equal(wp.setWeaponImmediate('pistol'), true, 'slot switch applies');
assert.equal(wp.grenadeEquipped, false, 'the swap stows the equipped grenade');
assert(calls.includes('end'), 'the stow calls endGrenade');
assert.equal(wp.trigger.tryFire(), true, 'the bought gun fires right away');
resetLive();

// ---- a market primary swap mid-throw force-releases exactly one grenade -----
wp.grenade.count = 2; // market pack — the harness skipped init()
pressG();
assert.equal(wp.grenadeEquipped, true);
input.firePressed = true;
step(); // cook starts
input.firePressed = false;
input.down.add('Mouse0');
input.fire = true;
for (let i = 0; i < 3; i++) step();
input.down.delete('Mouse0');
input.fire = false;
step(); // release commits the throw; the release beat has not fired yet
assert.equal(calls.at(-1), 'throw:long', 'throw committed (windup)');
assert.equal(bodies.length, 0, 'release beat not reached yet');
calls.length = 0;
assert.equal(wp.setWeaponImmediate('smg'), true, 'market swap applies mid-throw');
assert.equal(wp.grenade.live.length, 1, 'exactly one grenade in the world');
assert.equal(bodies.length, 1, 'one rigid body — no double spawn');
assert.equal(wp.grenadeEquipped, false, 'the grenade hand is cleared');
assert(calls.includes('end'), 'the viewmodel throw timeline is stopped');
assert.equal(wp.trigger.tryFire(), true, 'the bought gun fires right away');
// The pre-fix bug: the viewmodel throw timeline kept running after the swap,
// so grenade:release fired again when time resumed — a second live grenade
// from the same spent throw. The release beat must be a no-op now.
wp._onClipEvent('grenade:release', 'grenadeThrow');
assert.equal(wp.grenade.live.length, 1, 'a late grenade:release does not respawn');
assert.equal(bodies.length, 1, 'still one rigid body');
// The cancelled timeline cannot supply done. The next cook must reset release.
pressG();
input.firePressed = true;
input.down.add('Mouse0');
step();
input.firePressed = false;
input.down.delete('Mouse0');
step();
wp._onClipEvent('grenade:release', 'grenadeThrow');
wp._onClipEvent('grenade:release', 'grenadeThrow');
assert.equal(bodies.length, 2, 'the next spent grenade releases exactly once');
assert.equal(wp.grenade.count, 0);
wp._onClipEvent('grenade:done', 'grenadeThrow');
assert.equal(wp.grenadeEquipped, false, 'no phantom grenade left behind');
resetLive();

// ---- death drops a cook, releases a commitment, or leaves a launched grenade ----
for (const phase of ['cooking', 'committed', 'released']) {
  wp.grenade.count = 2;
  pressG();
  input.firePressed = true;
  input.down.add('Mouse0');
  step();
  input.firePressed = false;
  if (phase !== 'cooking') {
    input.down.delete('Mouse0');
    step();
    assert.equal(calls.at(-1), 'throw:long');
  }
  if (phase === 'released') wp._onClipEvent('grenade:release', 'grenadeThrow');
  assert.equal(bodies.length, phase === 'released' ? 1 : 0);
  wp._onPlayerDeath();
  assert.equal(wp.grenadeEquipped, false, `${phase}: death clears the grenade hand`);
  assert.equal(wp.disabled, true, 'death disables the weapon system');
  assert.equal(bodies.length, 1, `${phase}: the spent grenade survives death`);
  assert.equal(bodies[0].linearVelocity.y, phase === 'cooking' ? 1 : 2.6);
  if (phase === 'cooking') {
    const height = bodies[0].position.y - player.feetPosition.y;
    assert(height >= GRENADE_BODY.radius, 'dropped clear of the floor');
  }
  wp._onClipEvent('grenade:release', 'grenadeThrow');
  assert.equal(bodies.length, 1, `${phase}: a late release does not spawn another body`);
  input.down.delete('Mouse0');
  wp._setDeathDisabled(false);
  resetLive();
}

// ==========================================================================
//  FIELD RADIO (accessory) — issue #99
// ==========================================================================
const pressX = (): void => {
  input._xPressed = true;
  step();
  input._xPressed = false;
};
const pressAction = (action: string): void => {
  input._action = action;
  step();
  input._action = '';
};
let strikeCalls = 0;
wp.setWeaponImmediate('rifle'); // the market case above left an unowned SMG active
wp.radioSys = new RadioSystem();
wp.radioSys.callStrike = (): boolean => {
  strikeCalls++;
  return true;
};
/** Stand in for the last frame's laser hit. */
const launch = (action = 'fire'): void => {
  wp.radio.marked = true;
  pressAction(action);
};

// ---- X equips the radio; the weapon key stows it for free -----------------
pressX();
assert.equal(wp.radioEquipped, true, 'X equips the radio');
assert.equal(wp.radio.strikes, 0, 'player spawns with 0 strike charges');
wp.radio.addStrikes(1);
assert(calls.includes('holdRadio'), 'viewmodel holds the radio');
assert.equal(wp.trigger.tryFire(), false, 'tryFire is blocked while the radio is out');
assert.equal(wp.reloader.start(), false, 'reload is blocked while the radio is out');
assert.equal(wp.inspect(), false, 'inspect is blocked while the radio is out');

pressX();
assert.equal(wp.radioEquipped, true, 'X again keeps the radio out');
pressDigit(1);
assert.equal(wp.radioEquipped, false, 'the active weapon slot stows the radio');
assert(calls.at(-1) === 'endRadio', 'viewmodel stows the radio');
assert.equal(wp.trigger.tryFire(), true, 'the rifle fires again after stowing');

// ---- the two accessory holds are exclusive: X then G ---------------------
pressX();
assert.equal(wp.radioEquipped, true, 'radio is out');
assert.equal(wp.grenadeEquipped, false, 'grenade is not out');
pressG();
assert.equal(wp.grenadeEquipped, true, 'G equips the grenade while the radio is out');
assert.equal(wp.radioEquipped, false, 'equipping the grenade stows the radio');
pressDigit(1); // stow again for the next case
assert.equal(wp.grenadeEquipped, false, '1 stows the grenade');

// ---- ...and G then X: X is refused while the grenade holds the hand -----
pressG();
assert.equal(wp.grenadeEquipped, true, 'grenade is out');
pressX();
assert.equal(wp.radioEquipped, false, 'X is refused while the grenade is out');
assert.equal(wp.grenadeEquipped, true, 'the grenade stays equipped');
pressDigit(1); // stow
assert.equal(wp.grenadeEquipped, false, '1 stows the grenade');

// ---- switching weapons while the radio is out stows it --------------------
pressX();
assert.equal(wp.radioEquipped, true);
calls.length = 0;
assert.equal(wp.setWeapon('pistol'), true, 'weapon switch is allowed while the radio is out');
assert.equal(wp.radioEquipped, false, 'the switch stows the radio');
assert(calls.includes('endRadio'));
wp._switchTo = null; // the harness has no holster clip to complete

// Capture can present a mounted weapon without buying it; stowing is not a purchase.
assert(!wp.owns('smg') && wp.setWeaponImmediate('smg'));
pressX();
pressAction('radioSend');
assert(
  wp.radio.markingTarget && strikeCalls === 0,
  'the request turns the laser on, launching nothing'
);
pressAction('ads');
assert(wp.radioEquipped && !wp.radio.markingTarget, 'aim cancels back to the request list');
assert.equal(wp.radio.strikes, 1, 'cancelling keeps the charge');
pressAction('radioSend');
pressAction('fire');
assert(wp.radio.markingTarget && strikeCalls === 0, 'no launch while the laser marks nothing');
launch();
assert.equal(wp.radioEquipped, false, 'calling a strike stows the radio');
assert.equal(wp.trigger.latched, true, 'the launching press does not fire the returning weapon');
assert.equal(wp.radio.strikes, 0, 'the charge is spent');
assert.equal(strikeCalls, 1, 'the strike system was invoked exactly once');

// ---- out of charges: the strike is denied and spends nothing ---------
pressX();
pressAction('radioSend');
assert.equal(wp.radioEquipped, true, 'a denied request keeps the radio out');
assert.equal(wp.radio.strikes, 0, 'a denied request spends nothing');
assert.equal(strikeCalls, 1, 'no strike without a charge');

// ---- requests 2/3 are top-secret: denied ---------------------------------
pressAction('radioDown');
pressAction('radioSend');
assert.equal(wp.radioEquipped, true, 'request 2 keeps the radio out');
pressAction('radioDown');
pressAction('radioSend');
assert.equal(wp.radioEquipped, true, 'request 3 keeps the radio out');
assert.equal(strikeCalls, 1, 'top-secret requests never call a strike');
assert.equal(wp.radio.strikes, 0, 'top-secret requests spend nothing');
pressAction('radioUp');
pressAction('radioUp');

// ---- market purchases cap at 3 --------------------------------------------
wp.radio.addStrikes(5);
assert.equal(wp.radio.strikes, 3, 'market purchases cap at 3 charges');
pressAction('radioSend');
launch('radioSend');
assert.equal(wp.radio.strikes, 2, 'a strike spends a purchased charge');
assert.equal(strikeCalls, 2);
// The strike stowed the radio; it is not out right now.
assert.equal(wp.radioEquipped, false, 'the strike stowed the radio');

// ---- a refused strike (no clear approach) keeps the charge ---------------
wp.radioSys = new RadioSystem();
wp.radioSys.callStrike = (): boolean => false;
pressX();
assert.equal(wp.radioEquipped, true, 'radio is out again');
pressAction('radioSend');
launch();
assert.equal(wp.radio.strikes, 2, 'a refused strike keeps the charge');
assert.equal(wp.radio.markingTarget, true, 'the laser stays on for a retry');
assert.equal(strikeCalls, 2, 'no strike was attempted twice');

// ---- marking an arm that reaches past a balcony strikes the balcony, not the street ----
{
  const soldier = { position: new THREE.Vector3(0, 4, -0.1) };
  const point = new THREE.Vector3(0, 5.3, 0.4);
  const { physics, viewmodel } = wp;
  wp.physics = new PhysicsSystem();
  wp.physics.groundHeight = (_x, z): number => (z < 0 ? 4 : 0);
  wp.viewmodel = fixture<typeof viewmodel>({
    heldRadio: fixture<WeaponSystem['viewmodel']['heldRadio']>({
      group: new THREE.Group(),
      designator: new THREE.Object3D(),
    }),
  });
  wp.radio.updateDesignator(
    fixture<WeaponLaser>({
      update: fixture<WeaponLaser['update']>((): object => ({ point, actor: soldier })),
    }),
    createTestContext({
      providers: { render: fixture<RenderSystem>({ screenSize: new THREE.Vector2(16, 9) }) },
    })
  );
  assert(
    wp.radio.mark.y > 4 && wp.radio.mark.z === soldier.position.z,
    "the mark is at the soldier's feet"
  );
  Object.assign(wp, { physics, viewmodel });
}

// ---- restart stows either accessory and never launches a pending throw -----
wp.resetForNewGame();
wp.owned = new Set(['rifle', 'pistol']);
wp.activeId = 'rifle';
assert(!wp.radioEquipped, 'reset stows the radio');
assert.equal(wp.radio.strikes, 0, 'reset restores 0 strike charges');

pressG();
input.firePressed = true;
step();
input.firePressed = false;
step();
assert.equal(calls.at(-1), 'throw:long');
wp.grenade.spawn(releaseOrigin, still, 0.05);
const nBodies = bodies.length;
wp.resetForNewGame();
wp.owned = new Set(['rifle', 'pistol']);
wp.activeId = 'rifle';
wp._onClipEvent('grenade:release', 'grenadeThrow');
assert(!wp.grenadeEquipped && wp.trigger.tryFire(), 'restart restores the weapon hand');
assert.equal(bodies.length, nBodies, 'restart discards the throw without spawning it');
assert.equal(physics.bodies.bodies.length, 0, 'restart removes live grenade bodies');
assert.equal(bodies.at(-1)?.object3D?.parent, null, 'restart detaches the live grenade mesh');
step(0.05);
assert.equal(events.length, 0, 'restart does not detonate the removed grenade');

// ==========================================================================
//  THE STRIKE (RadioSystem) — one missile onto a fixed mark
// ==========================================================================
const blasts: EngineEventMap['explosion'][] = [];
const announced: EngineEventMap['radio:strike'][] = [];
/** Whether cover blocks an approach, by its direction out of the mark. */
let blocked = (_up: THREE.Vector3): boolean => false;
const radioPhysics = new PhysicsSystem();
radioPhysics.raycastAny = fixture<PhysicsSystem['raycastAny']>(
  (_mark: THREE.Vector3, up: THREE.Vector3): boolean => blocked(up)
);
const missileMesh = new THREE.Mesh(new THREE.BoxGeometry());
wp.createMissile = (): THREE.Mesh => missileMesh;
const radioCtx = createTestContext({
  providers: {
    weapons: wp,
    physics: radioPhysics,
    player,
    audio: new AudioSystem(),
    fx: fixture<FxSystem>({ missileExhaust(): void {} }),
  },
});
radioCtx.events.on('explosion', (payload): number => blasts.push(payload));
radioCtx.events.on('radio:strike', (payload): number => announced.push(payload));
const radio = new RadioSystem();
await radio.init(radioCtx);
const mark = new THREE.Vector3(10, 0.1, -20);
const caller = new THREE.Vector3(10, 1.7, 20);
assert(!radio.airborne && !radio.missile.visible, 'nothing flies before a call');

assert.equal(radio.callStrike(mark, caller), true, 'a strike starts');
assert(radio.airborne && radio.missile.visible && announced.length === 1);
assert.equal(radio.callStrike(mark, caller), false, 'one missile at a time');
const launchPoint = radio.missile.position.clone();
assert(launchPoint.y > 100 && launchPoint.z > caller.z, 'it comes in high, from behind the caller');
const nose = new THREE.Vector3(0, 0, 1).applyQuaternion(radio.missile.quaternion);
assert(
  nose.distanceTo(mark.clone().sub(launchPoint).normalize()) < 1e-6,
  'the nose leads towards the mark'
);
radio.update(0);
assert.deepEqual(radio.missile.position, launchPoint, 'a paused frame does not move it');

// Mark and forget: moving the caller's vectors after the call changes nothing.
const aimed = mark.clone();
mark.set(0, 0, 0);
let flight = 0;
while (radio.airborne && flight < 10) {
  radio.update(1 / 60);
  flight += 1 / 60;
}
assert(flight > 2 && flight < 4, `impact follows the call by a few seconds (${flight})`);
assert.equal(blasts.length, 1, 'exactly one explosion');
assert(blasts[0].position.distanceTo(aimed) < 1e-6, 'it lands on the mark');
assert.equal(blasts[0].kind, 'bomb');
assert.equal(blasts[0].source, player);
assert(blasts[0].radius > GRENADE_RADIUS && blasts[0].damage > GRENADE_DAMAGE);
assert(!radio.missile.visible, 'the missile is gone after impact');

// Cover: a blocked line turns or steepens the approach; a full roof refuses the strike.
blocked = (up): boolean => up.y < 0.9;
assert(radio.callStrike(aimed, caller));
assert(radio._approach.y >= 0.9, 'a steeper approach clears nearby walls');
radioCtx.events.emit('game:restart', {});
assert(!radio.airborne && !radio.missile.visible, 'restart removes the missile');
radio.update(1);
assert.equal(blasts.length, 1, 'a cleared missile never detonates');
blocked = (): boolean => true;
assert.equal(radio.callStrike(aimed, caller), false, 'no approach under solid cover');
assert(!radio.airborne);
radio.dispose();
assert.equal(radio.missile.parent, null);

// ---- up against a wall the hand reaches through it; the grenade must not ---
const wallZ = -0.33;
addTriangles(physics.staticWorld, [-9, -9, wallZ, 9, -9, wallZ, 0, 9, wallZ], 'concrete');
physics.staticWorld.build();
vm.heldGrenade.releasePoint = (out): THREE.Vector3 => out.set(0.1, 1.6, -0.45);
resetLive();
wp.grenade.count = 2;
pressG();
input._rmbPressed = true;
step();
input._rmbPressed = false;
step();
wp._onClipEvent('grenade:release', 'grenadeThrow');
wp._onClipEvent('grenade:done', 'grenadeThrow');
for (let i = 0; i < 30; i++) physics.fixedUpdate(1 / 120);
assert(bodies[0].position.z > wallZ, 'grenade stays on the near side');
assert(bodies[0].linearVelocity.z > 0, 'and bounces back');
resetLive();
overcook();
assert(events[0].payload.position.z > wallZ, 'an overcooked grenade blasts the near side');

console.log('Grenade + radio smoke checks passed');
