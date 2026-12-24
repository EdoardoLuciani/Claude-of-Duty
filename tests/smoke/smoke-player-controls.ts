import assert from 'node:assert/strict';

import * as THREE from 'three';

/** Player consumers of canonical controls, exercised in fixed/update input phase order. */
import { AudioSystem } from '../../src/audio/index.ts';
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
import { LEDGE_NONE, LedgeProbe } from '../../src/player/mantle.ts';
import { Movement } from '../../src/player/movement.ts';
import { HEALING, MOVE, STANCE } from '../../src/player/tuning.ts';
import { WeaponSystem } from '../../src/weapons/index.ts';
import type { WeaponEntry } from '../../src/weapons/runtime-types.ts';
import type { Viewmodel } from '../../src/weapons/viewmodel.ts';
import { WorldSystem } from '../../src/world/index.ts';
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
  const world = new WorldSystem();
  world.ladderAt = (): null => null;
  const ctx = createTestContext({
    input,
    engine: partialFixture<EngineContext['engine']>({ gameplaySuspended: false }),
    providers: { weapons, player, world, audio: new AudioSystem() },
  });
  weapons.ctx = ctx;
  weapons.player = player;
  weapons.states.set('rifle', weapons._makeState('rifle'));
  weapons.viewmodel = partialFixture<Viewmodel>({
    active: partialFixture<WeaponEntry>({ id: 'rifle' }),
    clipName: null,
    stopClip(): void {},
    heldBandage: partialFixture<Viewmodel['heldBandage']>({ hold(): void {}, end(): void {} }),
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
    input.endFrame();
  }
  return { input, player, ctx, events, frame };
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
  frame({ up: ['ShiftLeft'] });
  assert.equal(player.sprinting, false, 'release ends sprint');
}

// Momentum, not the sprint key, decides whether crouch slides.
{
  const { player, frame } = fixture();
  frame({ down: ['KeyW'] });
  for (let i = 0; i < 30; i++) frame();
  frame({ down: ['KeyC'] });
  assert.equal(player.sliding, false, 'crouching from a walk never slides');
  assert.equal(player.stance, 'crouch');
}
function sprintThenCoast(frames: number): PlayerFixture {
  const f = fixture();
  f.frame({ down: ['KeyW', 'ShiftLeft'] });
  for (let i = 0; i < 30; i++) f.frame();
  f.frame({ up: ['ShiftLeft'] });
  for (let i = 0; i < frames; i++) f.frame();
  return f;
}
{
  const { player, frame } = sprintThenCoast(6);
  const carried = player.horizontalSpeed;
  frame({ down: ['KeyC'] });
  assert.equal(player.sprinting, false);
  assert.equal(player.sliding, true, 'crouch just after releasing sprint still slides');
  assert(player.horizontalSpeed < carried, 'a slide adds no speed');
}
{
  const { player, frame } = sprintThenCoast(30);
  assert.equal(player.horizontalSpeed, STANCE.stand.speed, 'coasting settles at walking speed');
  frame({ down: ['KeyC'] });
  assert.equal(player.sliding, false, 'spent momentum only crouches');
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
  assert.ok(input.action('use') && player.healCtrl.active, 'F/T do not interrupt the heal hold');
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
for (const request of ['KeyI', 'Digit1', 'Digit2', 'wheel-up', 'wheel-down']) {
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
// A missile shakes the view far outside its damage radius, with its sound, and gives the aim back.
{
  const { player, ctx, frame } = fixture();
  frame();
  const { rig, movement } = player;
  const aim = [movement.yaw, movement.pitch];
  const position = new THREE.Vector3(40, 0, 0).add(ctx.camera.position);
  player._onExplosion({ kind: 'bomb', position, radius: 20, damage: 500 });
  for (let i = 0; i < 6; i++) frame();
  assert.equal(rig.blast, 0, 'the shock is still travelling');
  let peak = 0;
  for (let i = 0; i < 300; i++) {
    frame();
    peak = Math.max(peak, Math.abs(rig.rotation.x - movement.pitch));
  }
  assert(peak > THREE.MathUtils.degToRad(0.5), `shake at 40 m: ${peak}`);
  assert.equal(rig.blast, 0);
  assert.deepEqual([movement.yaw, movement.pitch], aim, 'never moves the aim itself');
  assert.equal(player.health.value, player.health.max, 'shock alone is harmless');
}
console.log(
  'ALL PASS: player F/T isolation and guards, input phases, stance union latch, sprint and slide momentum, and walking/sprint/jump healing'
);
