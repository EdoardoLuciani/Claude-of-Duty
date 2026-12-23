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
import { GRENADE_RADIUS, GRENADE_DAMAGE, GRENADE_FUSE } from '../../src/core/grenades.ts';
import { Input } from '../../src/core/input.ts';
import { Rng } from '../../src/core/rng.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import type { RigidBody } from '../../src/physics/rigidbody.ts';
import { RadioSystem } from '../../src/radio/index.ts';
import { BASE_ATTACHMENTS } from '../../src/weapons/attachment-rules.ts';
import { WeaponSystem } from '../../src/weapons/index.ts';
import { WorldSystem } from '../../src/world/index.ts';
import { createTestContext } from '../lib/context.ts';
import { fixture } from '../lib/fixture.ts';
import {
  initializePlayer,
  presentationViewmodel,
  initializeWeaponStates,
  inertProjectileSim,
} from '../lib/player-fixture.ts';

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
  activeDevice: 'kbm' as const,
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
  assert.equal(body.boundRadius, 0.05, 'player grenades use their sphere bounds');
  assert.equal(body.minExtent, 0.05, 'player grenades do not inherit box-sized CCD');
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
wp.stats = { tris: 0, drawCalls: 0, live: 0, fired: 0 };
const vm = presentationViewmodel(wp.ctx, calls);
wp.viewmodel = vm;
wp.physics = physics;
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
  wp._clearGrenades();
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
assert.equal(wp.grenades, 2, 'equipping spends nothing');
assert(calls.includes('hold'), 'viewmodel holds the grenade');
assert(!calls.some((call): boolean => call.startsWith('throw:')), 'G does not throw');

pressG();
assert.equal(wp.grenadeEquipped, true, 'G again keeps the grenade out');
pressDigit(1);
assert.equal(wp.grenadeEquipped, false, 'the active weapon slot stows the grenade');
assert.equal(wp.grenades, 2, 'stowing spends nothing');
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
assert.equal(wp.tryFire(), false, 'tryFire is blocked while the grenade is equipped');
assert.equal(wp.reload(), false, 'reload is blocked while the grenade is equipped');

input.firePressed = true;
step(); // cook starts
assert.equal(wp.cooking, true, 'LMB starts the cook');
assert.equal(wp.grenades, 1, 'the pin is pulled — the grenade is spent');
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
assert.equal(wp._grenades.length, 1, 'one live grenade in the world');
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
assert.equal(wp.grenades, 0, 'second grenade spent');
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
wp.audio.playUi = (kind): boolean => {
  cookAudio.push(kind);
  return true;
};
wp.grenades = 2; // a market pack — the harness skipped init()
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
assert.equal(wp.grenades, 1, 'the overcooked grenade stays spent');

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
wp._spawnGrenade(releaseOrigin, still, 0.001);
wp._spawnGrenade(secondOrigin, still, 0.001);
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
wp.grenades = 2; // market pack — the harness skipped init()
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
assert.equal(wp.grenades, 1, 'one grenade spent');
const spent = wp.grenades;
// The throw is in flight (release beat not reached yet): a follow-through
// click must not start a second cook — no softlock, no extra grenade spent.
input.firePressed = true;
step();
assert.equal(wp.cooking, false, 'follow-through click does not recook before the release beat');
assert.equal(wp.grenades, spent, 'follow-through spends nothing');
assert(!wp.tryFire(), 'the throw stays committed');
input.firePressed = false;
wp._onClipEvent('grenade:release', 'grenadeThrow');
input.firePressed = true;
step(); // same check after the release beat, before grenade:done
assert.equal(wp.cooking, false, 'follow-through click does not recook after the release beat');
assert.equal(wp.grenades, spent, 'still no second grenade spent');
assert(!wp.tryFire(), 'still committed until grenade:done');
input.firePressed = false;
wp._onClipEvent('grenade:done', 'grenadeThrow');
assert.equal(wp.cooking, false, 'grenade:done leaves cooking unset');
assert.equal(wp.grenadeEquipped, false, 'grenade:done stows the hand');
assert.equal(wp.tryFire(), true, 'the rifle fires again after the throw');
resetLive();

// ---- a weapon switch cannot cancel a committed throw -----------------------
wp.grenades = 2; // market pack — the harness skipped init()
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
assert.equal(wp.grenades, 1, 'the spent grenade is not restored');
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
assert.equal(wp.tryFire(), true, 'the bought gun fires right away');
resetLive();

// ---- a market primary swap mid-throw force-releases exactly one grenade -----
wp.grenades = 2; // market pack — the harness skipped init()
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
assert.equal(wp._grenades.length, 1, 'exactly one grenade in the world');
assert.equal(bodies.length, 1, 'one rigid body — no double spawn');
assert.equal(wp.grenadeEquipped, false, 'the grenade hand is cleared');
assert(calls.includes('end'), 'the viewmodel throw timeline is stopped');
assert.equal(wp.tryFire(), true, 'the bought gun fires right away');
// The pre-fix bug: the viewmodel throw timeline kept running after the swap,
// so grenade:release fired again when time resumed — a second live grenade
// from the same spent throw. The release beat must be a no-op now.
wp._onClipEvent('grenade:release', 'grenadeThrow');
assert.equal(wp._grenades.length, 1, 'a late grenade:release does not respawn');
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
assert.equal(wp.grenades, 0);
wp._onClipEvent('grenade:done', 'grenadeThrow');
assert.equal(wp.grenadeEquipped, false, 'no phantom grenade left behind');
resetLive();

// ---- death drops a cook, releases a commitment, or leaves a launched grenade ----
for (const phase of ['cooking', 'committed', 'released']) {
  wp.grenades = 2;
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

// ---- X equips the radio; the weapon key stows it for free -----------------
pressX();
assert.equal(wp.radioEquipped, true, 'X equips the radio');
assert.equal(wp.carpetBombs, 0, 'player spawns with 0 carpet-bomb charges');
wp.addCarpetBombs(1);
assert(calls.includes('holdRadio'), 'viewmodel holds the radio');
assert.equal(wp.tryFire(), false, 'tryFire is blocked while the radio is out');
assert.equal(wp.reload(), false, 'reload is blocked while the radio is out');
assert.equal(wp.inspect(), false, 'inspect is blocked while the radio is out');

pressX();
assert.equal(wp.radioEquipped, true, 'X again keeps the radio out');
pressDigit(1);
assert.equal(wp.radioEquipped, false, 'the active weapon slot stows the radio');
assert(calls.at(-1) === 'endRadio', 'viewmodel stows the radio');
assert.equal(wp.tryFire(), true, 'the rifle fires again after stowing');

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
assert.equal(wp.radioEquipped, false, 'calling a strike stows the radio');
assert.equal(wp.carpetBombs, 0, 'the charge is spent');
assert.equal(strikeCalls, 1, 'the strike system was invoked exactly once');

// ---- out of charges: the carpet bomb is denied and spends nothing ---------
pressX();
pressAction('radioSend');
assert.equal(wp.radioEquipped, true, 'a denied request keeps the radio out');
assert.equal(wp.carpetBombs, 0, 'a denied request spends nothing');
assert.equal(strikeCalls, 1, 'no strike without a charge');

// ---- requests 2/3 are top-secret: denied ---------------------------------
pressAction('radioDown');
pressAction('radioSend');
assert.equal(wp.radioEquipped, true, 'request 2 keeps the radio out');
pressAction('radioDown');
pressAction('radioSend');
assert.equal(wp.radioEquipped, true, 'request 3 keeps the radio out');
assert.equal(strikeCalls, 1, 'top-secret requests never call a strike');
assert.equal(wp.carpetBombs, 0, 'top-secret requests spend nothing');
pressAction('radioUp');
pressAction('radioUp');

// ---- market purchases cap at 3 --------------------------------------------
wp.addCarpetBombs(5);
assert.equal(wp.carpetBombs, 3, 'market purchases cap at 3 charges');
pressAction('radioSend');
assert.equal(wp.carpetBombs, 2, 'a strike spends a purchased charge');
assert.equal(strikeCalls, 2);
// The strike stowed the radio; it is not out right now.
assert.equal(wp.radioEquipped, false, 'the strike stowed the radio');

// ---- a refused strike (one already airborne) keeps the charge ---------------
wp.radioSys = new RadioSystem();
wp.radioSys.callStrike = (): boolean => false;
pressX();
assert.equal(wp.radioEquipped, true, 'radio is out again');
pressAction('radioSend');
assert.equal(wp.carpetBombs, 2, 'a refused strike keeps the charge');
assert.equal(wp.radioEquipped, true, 'the radio stays out for a retry');
assert.equal(strikeCalls, 2, 'no strike was attempted twice');

// ---- restart stows either accessory and never launches a pending throw -----
wp.resetForNewGame();
wp.owned = new Set(['rifle', 'pistol']);
wp.activeId = 'rifle';
assert(!wp.radioEquipped, 'reset stows the radio');
assert.equal(wp.carpetBombs, 0, 'reset restores 0 carpet-bomb charges');

pressG();
input.firePressed = true;
step();
input.firePressed = false;
step();
assert.equal(calls.at(-1), 'throw:long');
wp._spawnGrenade(releaseOrigin, still, 0.05);
const nBodies = bodies.length;
wp.resetForNewGame();
wp.owned = new Set(['rifle', 'pistol']);
wp.activeId = 'rifle';
wp._onClipEvent('grenade:release', 'grenadeThrow');
assert(!wp.grenadeEquipped && wp.tryFire(), 'restart restores the weapon hand');
assert.equal(bodies.length, nBodies, 'restart discards the throw without spawning it');
assert.equal(physics.bodies.bodies.length, 0, 'restart removes live grenade bodies');
assert.equal(bodies.at(-1)?.object3D?.parent, null, 'restart detaches the live grenade mesh');
step(0.05);
assert.equal(events.length, 0, 'restart does not detonate the removed grenade');

// ==========================================================================
//  THE STRIKE (RadioSystem) — the bomber carpets the whole map
// ==========================================================================
type StrikeEvent =
  | ExplosionEvent
  | { type: 'radio:strike'; payload: EngineEventMap['radio:strike'] };
const strikeEvents: StrikeEvent[] = [];
const world = new WorldSystem();
world.bounds = new THREE.Box3(new THREE.Vector3(-85, -2, -85), new THREE.Vector3(87, 26, 87));
// The real spawn shape: { position, yaw, tag }. The street forward encodes to yaw.
world.spawnPoints = [
  { position: new THREE.Vector3(), yaw: Math.atan2(-0.554, -0.832), tag: 'street' },
];
const radioPhysics = new PhysicsSystem();
radioPhysics.groundHeight = (): number => 0;
const radioCtx = createTestContext({ providers: { world, physics: radioPhysics, player } });
radioCtx.events.on('explosion', (payload): void => {
  strikeEvents.push({ type: 'explosion', payload });
});
radioCtx.events.on('radio:strike', (payload): void => {
  strikeEvents.push({ type: 'radio:strike', payload });
});
const added = radioCtx.scene.children;
const radio = new RadioSystem();
radio.ctx = radioCtx;
radio._world = world;
radio.active = [];
radio._off = [];

assert.equal(radio.callStrike(), true, 'a strike starts');
assert.equal(radio.active.length, 1, 'one bomber in the air');
assert.equal(radio.callStrike(), false, 'no second bomber while one is airborne');
assert.equal(added.length, 2, 'the bomber and its bomb batch entered the scene');
const bombBatch = radio.active[0].batch;
assert(
  strikeEvents.some((e): boolean => e.type === 'radio:strike'),
  'a radio:strike event announces the strike'
);
// The bomber flies the street axis derived from the spawn yaw — the map's
// north street (0.554, 0, 0.832), not the diagonal fallback.
const flightDir = radio.active[0].dir;
const firstStart = radio.active[0].start.clone();
assert(
  Math.abs(flightDir.x - 0.554) < 1e-3 && Math.abs(flightDir.z - 0.832) < 1e-3,
  `the bomber flies the street axis from spawn yaw (got ${flightDir.x.toFixed(3)}, ${flightDir.z.toFixed(3)})`
);

// Between drops, the next (undrawn) line rides the plane for its motion history.
radio.update(1 / 60);
radio.update(1 / 60);
const strike = radio.active[0];
assert.equal(bombBatch.count, strike.bombs.length);
const pose = new THREE.Matrix4();
for (const bomb of strike.bombs) {
  bombBatch.getMatrixAt(bombBatch.count + bomb.slot, pose);
  assert.deepEqual(pose.elements.slice(12, 15), [
    Math.fround(bomb.position.x),
    Math.fround(strike.plane.position.y),
    Math.fround(bomb.position.z),
  ]);
}

// Fly the whole run at 60 Hz until the strike clears.
let guard = 0;
while (radio.active.length && guard++ < 60 * 60) radio.update(1 / 60);
assert(guard < 60 * 60, 'strike clears within 60 s of sim time');
const strikeBooms = strikeEvents.filter((e): e is ExplosionEvent => e.type === 'explosion');
assert(
  strikeBooms.every((e): boolean => e.payload.kind === 'bomb'),
  'all strike bombs select bomb audio'
);
assert(strikeBooms.length >= 40, `a carpet bomb drops a lot of bombs (got ${strikeBooms.length})`);
assert.equal(bombBatch.count, bombBatch.instanceMatrix.count, 'the batch fits the whole strike');
assert(
  strikeBooms.every((e): boolean => e.payload.radius > GRENADE_RADIUS),
  'bombs cover a wider area than grenades'
);
assert(
  strikeBooms.every((e): boolean => e.payload.damage > GRENADE_DAMAGE),
  'bombs deal more damage than grenades'
);
assert(
  strikeBooms.every((e): boolean => e.payload.position.y > 0 && e.payload.position.y < 1),
  'bomb blast origins sit above the ground collision surface'
);
// The blast line spans the whole town along the street axis (the map is a
// rotated square; the town sits in a band along the street).
const xs = strikeBooms.map((e): number => e.payload.position.x);
const zs = strikeBooms.map((e): number => e.payload.position.z);
assert(
  Math.min(...xs) < -55 && Math.max(...xs) > 50,
  `blasts cover the street extent in x (${Math.min(...xs).toFixed(0)}..${Math.max(...xs).toFixed(0)})`
);
assert(
  Math.min(...zs) < -85 && Math.max(...zs) > 75,
  `blasts cover the street extent in z (${Math.min(...zs).toFixed(0)}..${Math.max(...zs).toFixed(0)})`
);
assert.equal(radio.active.length, 0, 'the strike clears when the run is over');
assert.equal(added.length, 0, 'the bomber and bombs leave the scene');

// Translating the playable bounds must translate the flight line by the same amount.
const offset = new THREE.Vector3(40, 0, -30);
world.bounds.translate(offset);
assert(radio.callStrike());
assert(radio.active[0].start.distanceTo(firstStart.add(offset)) < 1e-8);
radio.clearStrike();

console.log('Grenade + radio smoke checks passed');
