import assert from 'node:assert/strict';

import * as THREE from 'three';

/** Player consumers of canonical controls, exercised in fixed/update input phase order. */
import type { EngineContext } from '../../src/core/context.ts';
import type { EngineEventMap } from '../../src/core/events.ts';
import { Input } from '../../src/core/input.ts';
import { StaticWorld } from '../../src/physics/bvh.ts';
import { CharacterController } from '../../src/physics/character.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import { CameraRig } from '../../src/player/camera.ts';
import { HealController } from '../../src/player/heal.ts';
import { Health } from '../../src/player/health.ts';
import { PlayerSystem } from '../../src/player/index.ts';
import { LedgeProbe } from '../../src/player/mantle.ts';
import { LEDGE_NONE } from '../../src/player/mantle.ts';
import { Movement } from '../../src/player/movement.ts';
import { FLASHLIGHT, HEALING, MOVE } from '../../src/player/tuning.ts';
import { WeaponSystem } from '../../src/weapons/index.ts';
import type { WeaponEntry } from '../../src/weapons/runtime-types.ts';
import type { Viewmodel } from '../../src/weapons/viewmodel.ts';
import { createTestContext } from '../lib/context.ts';
import { fixture as partialFixture } from '../lib/fixture.ts';

// Real player, movement, health and input; only collision and weapon presentation are inert.
interface FrameOptions {
  down?: string[];
  up?: string[];
  steps?: number;
  dt?: number;
}
type HealEvent = EngineEventMap['player:heal'] & { name: 'player:heal' };
interface PlayerFixture {
  input: Input;
  player: PlayerSystem;
  ctx: EngineContext;
  events: HealEvent[];
  frame: (options?: FrameOptions) => void;
}
function fixture(): PlayerFixture {
  const input = new Input(partialFixture<HTMLCanvasElement>({}), {
    sensitivity: 0.002,
    invertY: false,
  });
  input.pointerLocked = true;
  const player = new PlayerSystem();
  const events: HealEvent[] = [];
  const weapons = new WeaponSystem();
  weapons.setHealProgress = (): void => {};
  const ctx = createTestContext({
    input,
    engine: partialFixture<EngineContext['engine']>({ gameplaySuspended: false }),
    providers: { weapons, player },
  });
  weapons.ctx = ctx;
  weapons.player = player;
  weapons.states.set('rifle', weapons._makeState('rifle'));
  weapons.viewmodel = partialFixture<Viewmodel>({
    active: partialFixture<WeaponEntry>({ id: 'rifle', flashlightEmitter: new THREE.Object3D() }),
    clipName: null,
    stopClip(): void {},
    holdBandage(): void {},
    endBandage(): void {},
  });
  ctx.config.fov = 75;
  ctx.config.adsFovScale = 0.62;
  ctx.config.adsSensScale = 0.7;
  ctx.time.dt = 1 / 60;
  ctx.time.alpha = 1;
  ctx.events.on('player:heal', (payload): void => {
    events.push({ name: 'player:heal', ...payload });
  });
  player.ctx = ctx;
  player.movement = new Movement(ctx, player);
  player.rig = new CameraRig(ctx);
  player.health = new Health(ctx, player.rig);
  player.healCtrl = new HealController(player);
  player.flashlight = new THREE.SpotLight(FLASHLIGHT.color, 0);
  player.physics = new PhysicsSystem();
  player.movement.probe = new LedgeProbe(null);
  player.movement.probe.probe = (): typeof LEDGE_NONE => LEDGE_NONE;
  const character = new CharacterController(new StaticWorld());
  character.grounded = true;
  character.canFit = (): boolean => true;
  character.move = (x, y, z): number => {
    character.position.x += x;
    character.position.y += y;
    character.position.z += z;
    character.grounded = character.position.y <= 0;
    if (character.grounded) {
      character.position.y = 0;
      character.velocity.y = 0;
    }
    return Math.hypot(x, y, z);
  };
  player.movement.character = character;
  function frame({ down = [], up = [], steps = 2, dt = 1 / 60 }: FrameOptions = {}): void {
    for (const code of down)
      input._onKeyDown(
        partialFixture<KeyboardEvent>({ code, repeat: false, preventDefault(): void {} })
      );
    for (const code of up)
      input._onKeyUp(
        partialFixture<KeyboardEvent>({ code, repeat: false, preventDefault(): void {} })
      );
    ctx.time.frame++;
    ctx.time.elapsed += dt;
    ctx.time.dt = dt;
    input.beginFrame();
    for (let i = 0; i < steps; i++) player.fixedUpdate(ctx.time.fixed, ctx);
    player.update(dt, ctx);
    player.updateMountedFlashlight(dt);
    input.endFrame();
  }
  return { input, player, ctx, events, frame };
}

for (const steps of [0, 1, 3]) {
  const { input, player, ctx, frame } = fixture();
  input._onKeyDown(
    partialFixture<KeyboardEvent>({ code: 'KeyF', repeat: false, preventDefault(): void {} })
  );
  assert.equal(
    input.actionPressed('flashlight'),
    false,
    'pending DOM input is not a frame snapshot'
  );
  ctx.time.frame++;
  input.beginFrame();
  for (let i = 0; i < steps; i++) {
    player.fixedUpdate(ctx.time.fixed, ctx);
    assert.equal(player.flashlightOn, false, 'fixed steps do not consume flashlight presses');
  }
  player.update(1 / 60, ctx);
  input.endFrame();
  assert.equal(player.flashlightOn, true, `${steps} fixed steps: F toggles in update`);
  assert.equal(player.flashlight.intensity, 0, 'switch waits for the final weapon pose');
  player.updateMountedFlashlight(1 / 60);
  assert.equal(player.flashlight.intensity, FLASHLIGHT.intensity);
  assert.equal(input.action('use'), false, 'F never activates interact');
  assert.equal(
    input.actionPressed('flashlight'),
    true,
    'consumer reads do not drain snapshot edges'
  );
  frame({ steps });
  assert.equal(input.actionPressed('flashlight'), false, 'next beginFrame clears the old edge');
  assert.equal(player.flashlightOn, true, 'holding F does not retoggle');
  frame({ steps, down: ['KeyT'], up: ['KeyF'] });
  assert.equal(input.action('use'), true, 'T holds interact');
  assert.equal(input.action('flashlight'), false, 'T never holds flashlight');
  assert.equal(player.flashlightOn, true, 'T does not toggle flashlight');
  frame({ steps });
  assert.equal(input.action('use'), true, 'interact remains held without a fresh edge');
  assert.equal(input.actionPressed('use'), false);
  frame({ steps, down: ['KeyF'], up: ['KeyT'] });
  assert.equal(player.flashlightOn, false, 'fresh F toggles off');
  assert.equal(player.flashlight.intensity, 0);
}

for (const guard of ['zero-dt', 'control-disabled', 'input-disabled', 'frozen', 'dead']) {
  const { player, input, frame } = fixture();
  player.setFlashlightEnabled(true);
  player.updateMountedFlashlight(1 / 60);
  if (guard === 'control-disabled') player.setControlEnabled(false);
  if (guard === 'input-disabled') input.enabled = false;
  if (guard === 'frozen') input.frozen = true;
  if (guard === 'dead') {
    player.health.dead = true;
    player._death.active = true;
  }
  frame({ down: ['KeyF'], dt: guard === 'zero-dt' ? 0 : 1 / 60, steps: 0 });
  assert(player.flashlightOn, `${guard} blocks F without resetting the switch`);
  assert.equal(player.flashlight.shadow.needsUpdate, guard !== 'dead');
}
{
  const { player, ctx, frame } = fixture();
  const active = ctx.get('weapons').viewmodel.active;
  assert(active?.flashlightEmitter);
  const emitter = active.flashlightEmitter;
  active.flashlightEmitter = null;
  player.setFlashlightEnabled(true);
  frame({ down: ['KeyF'] });
  assert.equal(
    player.flashlight.intensity,
    0,
    'neither the setter nor F can light an unequipped gun'
  );
  assert(!player.flashlightOn);
  active.flashlightEmitter = emitter;
  emitter.position.set(0.2, -0.1, -0.5);
  emitter.rotation.y = Math.PI / 2;
  ctx.camera.position.set(3, 2, 1);
  ctx.camera.quaternion.identity();
  ctx.camera.fov = 90;
  ctx.viewCamera.fov = (Math.atan(0.5) * 360) / Math.PI;
  player.setFlashlightEnabled(true);
  player.updateMountedFlashlight(1 / 60);
  const light = player.flashlight;
  assert(light.position.distanceTo(new THREE.Vector3(3.4, 1.8, 0.5)) < 1e-8);
  assert(light.target.position.distanceTo(new THREE.Vector3(2.4, 1.8, 0.5)) < 1e-8);
  player.physics.raycastAny = (): boolean => true;
  player.updateMountedFlashlight(1 / 60);
  assert(
    player.flashlightOn && light.intensity === 0 && !light.shadow.needsUpdate,
    'a clipped lens does not light past the wall'
  );
  player.physics.raycastAny = (): boolean => false;
  player.movement.mantleMotion.active = true;
  player.updateMountedFlashlight(1 / 60);
  player.setFlashlightEnabled(false);
  assert(
    player.flashlightOn && light.intensity === 0,
    'a mantle suspends the beam and blocks switching'
  );
  player.movement.mantleMotion.active = false;
  player.updateMountedFlashlight(1 / 60);
  assert.equal(
    light.intensity,
    FLASHLIGHT.intensity,
    'the same weapon resumes its light after the mantle'
  );
  player.respawn();
  assert(
    player.flashlightOn && light.intensity === 0,
    'respawn suppresses output, not the retained build switch'
  );
  assert.equal(player.flashlight, light, 'the spotlight is retained');
}

for (const steps of [1, 3]) {
  const { player, input, frame } = fixture();
  frame({ steps, down: ['ControlLeft'] });
  assert.equal(player.stance, 'crouch', 'one rendered press toggles once across fixed substeps');
  frame({ steps, down: ['KeyC', 'ControlRight'] });
  assert.equal(input.actionPressed('crouch'), true, 'physical alias edges remain visible');
  assert.equal(player.stance, 'crouch', 'alias press cannot retoggle a held stance union');
  frame({ steps, up: ['ControlLeft', 'KeyC'] });
  assert.equal(input.actionReleased('crouch'), true);
  assert.equal(player.stance, 'crouch', 'partial alias release retains the union latch');
  frame({ steps, up: ['ControlRight'] });
  frame({ steps, down: ['KeyC'] });
  assert.equal(player.stance, 'stand', 'fresh union press toggles again');
  frame({ steps, down: ['KeyZ'], up: ['KeyC'] });
  assert.equal(player.stance, 'prone', 'Z prone toggles once');
  frame({ steps });
  assert.equal(player.stance, 'prone', 'held prone does not retoggle');
}
for (const [code, stance] of [
  ['KeyC', 'crouch'],
  ['KeyZ', 'prone'],
] as const) {
  const { player, frame } = fixture();
  frame({ steps: 0, down: [code], up: [code] });
  frame({ steps: 0 });
  assert.equal(player.stance, 'stand', 'stance waits for physics');
  frame({ steps: 3 });
  assert.equal(player.stance, stance, 'zero-step tap survives until physics');
  frame({ steps: 3 });
  assert.equal(player.stance, stance, 'request is consumed exactly once');
}
{
  const { player, frame } = fixture();
  Object.assign(player.movement.climbMotion, { active: true, y: 2, y0: 0, y1: 10 });
  frame({ steps: 0, down: ['Space'], up: ['Space'] });
  frame({ steps: 0 });
  frame({ steps: 1 });
  assert.equal(player.movement.climbMotion.active, false, 'buffered ladder jump leaves the ladder');
  assert.equal(player.movement.cmd.jump, false, 'ladder early return consumes the request');
  frame({ steps: 2 });
  assert(player.movement.velocity.y > 0, 'jump-off rise survives subsequent substeps');
}
{
  const { player, input, frame } = fixture();
  frame({ down: ['KeyC'] });
  input._onKeyUp(
    partialFixture<KeyboardEvent>({ code: 'KeyC', repeat: false, preventDefault(): void {} })
  );
  frame({ down: ['KeyC'] });
  assert.equal(player.stance, 'stand', 'release/repress starts a fresh stance union');
  frame({ steps: 0, down: ['KeyZ', 'Space'] });
  player.setControlEnabled(false);
  input.clear();
  player.setControlEnabled(true);
  frame();
  assert.equal(player.stance, 'stand', 'handoff discards pending stance commands');
  assert.equal(player.airborne, false, 'handoff discards pending jump buffer');
}

{
  const { player, frame } = fixture();
  frame({ down: ['KeyW', 'ShiftRight'] });
  for (let i = 0; i < 12; i++) frame();
  assert.equal(player.sprinting, false, 'Right Shift remains unbound');
  frame({ down: ['ShiftLeft'], up: ['ShiftRight'] });
  for (let i = 0; i < Math.ceil(MOVE.sprintStartDelay * 60); i++) frame();
  assert.equal(player.sprinting, true, 'Left Shift plus forward retains sprint delay');
  assert.equal(player.tacticalSprint, false, 'first Shift hold is not a tactical double tap');
  frame({ up: ['ShiftLeft'] });
  frame({ down: ['ShiftLeft'] });
  for (let i = 0; i < Math.ceil(MOVE.sprintStartDelay * 60); i++) frame();
  assert.equal(player.tacticalSprint, true, 'second tap within the window retains tactical sprint');
  frame({ up: ['ShiftLeft'] });
  assert.equal(player.tacticalSprint, false, 'release ends tactical sprint');
}

{
  const { player, input, events, frame } = fixture();
  player.health.value = 40;
  frame({ down: ['KeyW', 'KeyH'] });
  for (let i = 0; i < 30; i++) frame();
  assert.ok(
    player.horizontalSpeed > 0 && player.healCtrl.active,
    'walking permits continued healing'
  );
  assert.deepEqual(
    [player.health.value, player.bandages],
    [40, 2],
    'partial walking hold grants nothing'
  );
  frame({ down: ['KeyF', 'KeyT'] });
  assert.ok(
    !player.flashlightOn && input.action('use') && player.healCtrl.active,
    'F cannot switch a stowed light, and F/T do not interrupt the heal hold'
  );
  for (let i = 0; i < 180 && player.healCtrl.active; i++) frame();
  assert.deepEqual(
    [player.health.value, player.bandages],
    [90, 1],
    'walking hold completes exactly once'
  );
  for (let i = 0; i < 10; i++) frame();
  assert.equal(
    events.filter((e): boolean => e.name === 'player:heal' && e.phase === 'complete').length,
    1
  );
  assert.deepEqual(
    [player.health.value, player.bandages],
    [90, 1],
    'held H after completion does not restart'
  );
}
for (const request of ['KeyI', 'Digit1', 'Digit2', 'Tab', 'wheel-up', 'wheel-down']) {
  const { player, input, events, frame } = fixture();
  player.health.value = 40;
  frame({ down: ['KeyH'] });
  player.healCtrl.elapsed = HEALING.duration - 0.01;
  if (request.startsWith('wheel')) input._pendingWheel = request === 'wheel-up' ? 1 : -1;
  frame({ down: request.startsWith('wheel') ? [] : [request], steps: 0 });
  assert.equal(
    player.healCtrl.active,
    false,
    `${request} interrupts completion from the real snapshot`
  );
  assert.deepEqual([player.health.value, player.bandages], [40, 2]);
  assert.equal(events.findLast((e): boolean => e.name === 'player:heal')?.reason, 'interrupt');
}
for (const motion of ['sprint', 'jump']) {
  const { player, events, frame } = fixture();
  player.health.value = 40;
  frame({ down: ['KeyW', 'KeyH'] });
  player.healCtrl.elapsed = motion === 'jump' ? HEALING.duration - 0.01 : 1;
  frame({ down: [motion === 'sprint' ? 'ShiftLeft' : 'Space'] });
  if (motion === 'sprint') for (let i = 0; i < 12 && player.healCtrl.active; i++) frame();
  assert.equal(
    player.healCtrl.active,
    false,
    `${motion} interrupts after fixed movement, before completion`
  );
  assert.deepEqual([player.health.value, player.bandages], [40, 2]);
  assert.equal(events.findLast((e): boolean => e.name === 'player:heal')?.reason, 'move');
  if (motion === 'jump') {
    assert.equal(player.movement.jumped, false, 'update drains the jump event before heal');
    assert.equal(player.airborne, true, 'airborne guard still prevents final-frame healing');
  }
}
console.log(
  'ALL PASS: player F/T isolation and guards, input phases, stance union latch, tactical sprint and walking/sprint/jump healing'
);
