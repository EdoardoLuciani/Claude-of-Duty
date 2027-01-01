/** Player consumers of canonical controls, exercised in fixed/update input phase order. */
import { test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import { AudioSystem } from '../../src/audio/index.ts';
import type { EngineContext } from '../../src/core/context.ts';
import type { EngineEventMap } from '../../src/core/events.ts';
import type { Input } from '../../src/core/input.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import { PlayerSystem } from '../../src/player/index.ts';
import { HEALING, MOVE, STANCE } from '../../src/player/tuning.ts';
import { WeaponSystem } from '../../src/weapons/index.ts';
import type { Viewmodel } from '../../src/weapons/viewmodel.ts';
import {
  createTestContext,
  createTestInput,
  keyEvent,
  type TestProviders,
} from '../lib/context.ts';
import { fixture as partialFixture } from '../lib/fixture.ts';
import { flatWorld, initializePlayer } from '../lib/player-fixture.ts';
import { addBox } from '../lib/static-world.ts';

// Real player, movement, health and input; only weapon presentation is inert.
interface FrameOptions {
  down?: string[];
  up?: string[];
  steps?: number;
  dt?: number;
}
type HealEvent = EngineEventMap['player:heal'];
interface PlayerFixture {
  input: Input;
  player: PlayerSystem;
  ctx: EngineContext;
  events: HealEvent[];
  frame: (options?: FrameOptions) => void;
}
function fixture(): PlayerFixture {
  const input = createTestInput({ pointerLocked: true });
  const events: HealEvent[] = [];
  const weapons = new WeaponSystem();
  weapons.setHealProgress = (): void => {};
  weapons._hideModuleEffects = (): void => {};
  const physics = new PhysicsSystem();
  addBox(physics, [0, -0.5, 0, 200, 1, 200]);
  const providers: TestProviders = {
    weapons,
    physics,
    world: flatWorld(),
    audio: new AudioSystem(),
  };
  const ctx = createTestContext({
    input,
    providers,
  });
  weapons.states.set('rifle', weapons._makeState('rifle'));
  weapons.viewmodel = partialFixture<Viewmodel>({
    clipName: null,
    stopClip(): void {},
    heldBandage: partialFixture<Viewmodel['heldBandage']>({
      hold(): void {},
      end(): void {},
      hurry(): void {},
    }),
  });
  ctx.events.on('player:heal', (payload): number => events.push({ ...payload }));
  const player = initializePlayer(ctx);
  providers.player = weapons.player = player;
  function frame({ down = [], up = [], steps = 2, dt = 1 / 60 }: FrameOptions = {}): void {
    for (const code of down) input._onKeyDown(keyEvent(code));
    for (const code of up) input._onKeyUp(keyEvent(code));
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

for (const steps of [1, 3])
  test(`one press toggles once across ${steps} fixed steps`, (): void => {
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
  });

for (const [code, stance] of [
  ['KeyC', 'crouch'],
  ['KeyZ', 'prone'],
] as const)
  test(`a ${stance} tap survives until physics runs`, (): void => {
    const { player, frame } = fixture();
    frame({ steps: 0, down: [code], up: [code] });
    frame({ steps: 0 });
    assert.equal(player.stance, 'stand', 'stance waits for physics');
    frame({ steps: 3 });
    assert.equal(player.stance, stance, 'zero-step tap survives until physics');
    frame({ steps: 3 });
    assert.equal(player.stance, stance, 'request is consumed exactly once');
  });

test('a buffered jump leaves the ladder once', (): void => {
  const { player, frame } = fixture();
  Object.assign(player.movement.climbMotion, { active: true, y: 2, y0: 0, y1: 10 });
  frame({ steps: 0, down: ['Space'], up: ['Space'] });
  frame({ steps: 0 });
  frame({ steps: 1 });
  assert.equal(player.movement.climbMotion.active, false, 'buffered ladder jump leaves the ladder');
  assert.equal(player.movement.cmd.jump, false, 'ladder early return consumes the request');
  frame({ steps: 2 });
  assert(player.movement.velocity.y > 0, 'jump-off rise survives subsequent substeps');
});

test('a control handoff discards pending commands', (): void => {
  const { player, input, frame } = fixture();
  frame({ down: ['KeyC'] });
  input._onKeyUp(keyEvent('KeyC'));
  frame({ down: ['KeyC'] });
  assert.equal(player.stance, 'stand', 'release/repress starts a fresh stance union');
  frame({ steps: 0, down: ['KeyZ', 'Space'] });
  player.setControlEnabled(false);
  input.clear();
  player.setControlEnabled(true);
  frame();
  assert.equal(player.stance, 'stand', 'handoff discards pending stance commands');
  assert.equal(player.airborne, false, 'handoff discards pending jump buffer');
});

test('sprint follows its binding and delay', (): void => {
  const { player, frame } = fixture();
  frame({ down: ['KeyW', 'ShiftRight'] });
  for (let i = 0; i < 12; i++) frame();
  assert.equal(player.sprinting, false, 'Right Shift remains unbound');
  frame({ down: ['ShiftLeft'], up: ['ShiftRight'] });
  for (let i = 0; i < Math.ceil(MOVE.sprintStartDelay * 60); i++) frame();
  assert.equal(player.sprinting, true, 'Left Shift plus forward retains sprint delay');
  frame({ up: ['ShiftLeft'] });
  assert.equal(player.sprinting, false, 'release ends sprint');
});

// Momentum, not the sprint key, decides whether crouch slides.
test('crouching from a walk never slides', (): void => {
  const { player, frame } = fixture();
  frame({ down: ['KeyW'] });
  for (let i = 0; i < 30; i++) frame();
  frame({ down: ['KeyC'] });
  assert.equal(player.sliding, false, 'crouching from a walk never slides');
  assert.equal(player.stance, 'crouch');
});
function sprintThenCoast(frames: number): PlayerFixture {
  const f = fixture();
  f.frame({ down: ['KeyW', 'ShiftLeft'] });
  for (let i = 0; i < 30; i++) f.frame();
  f.frame({ up: ['ShiftLeft'] });
  for (let i = 0; i < frames; i++) f.frame();
  return f;
}

test('crouching just after a sprint still slides', (): void => {
  const { player, frame } = sprintThenCoast(6);
  const carried = player.horizontalSpeed;
  frame({ down: ['KeyC'] });
  assert.equal(player.sprinting, false);
  assert.equal(player.sliding, true, 'crouch just after releasing sprint still slides');
  assert(player.horizontalSpeed < carried, 'a slide adds no speed');
});

test('spent momentum only crouches', (): void => {
  const { player, frame } = sprintThenCoast(30);
  assert.equal(player.horizontalSpeed, STANCE.stand.speed, 'coasting settles at walking speed');
  frame({ down: ['KeyC'] });
  assert.equal(player.sliding, false, 'spent momentum only crouches');
});

test('walking permits healing', (): void => {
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
  assert.equal(events.filter((e): boolean => e.phase === 'complete').length, 1);
  assert.deepEqual(
    [player.health.value, player.bandages],
    [90, 1],
    'held H after completion does not restart'
  );
});

for (const motion of ['sprint', 'jump'])
  test(`${motion} interrupts a heal before it completes`, (): void => {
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
    assert.equal(events.at(-1)?.reason, 'move');
    if (motion === 'jump') {
      assert.equal(player.movement.jumped, false, 'update drains the jump event before heal');
      assert.equal(player.airborne, true, 'airborne guard still prevents final-frame healing');
    }
  });

// A missile shakes the view far outside its damage radius, with its sound, and gives the aim back.
test('a missile shakes the view and gives the aim back', (): void => {
  const { player, ctx, frame } = fixture();
  frame();
  const { rig, movement } = player;
  const aim = [movement.yaw, movement.pitch];
  const position = new THREE.Vector3(40, 0, 0).add(ctx.camera.position);
  player._onExplosion({ kind: 'bomb', shot: 1, position, radius: 20, damage: 500 });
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
});

// The feet snap onto a kerb at once; the view eases up after them and ends at full eye height.
test('the view eases over a kerb, but follows a jump exactly', (): void => {
  const { player, ctx, frame } = fixture();
  const { rig, movement } = player;
  addBox(ctx.get('physics'), [0, 0.075, -12, 4, 0.15, 20]);
  player.teleport(new THREE.Vector3(0, STANCE.stand.eye, 0), 0);
  frame({ down: ['KeyW'] });
  let feet = 0;
  let eye = 0;
  for (let i = 0; i < 90; i++) {
    const from = [movement.renderPosition.y, rig.eyePosition.y];
    frame();
    feet = Math.max(feet, movement.renderPosition.y - from[0]);
    eye = Math.max(eye, rig.eyePosition.y - from[1]);
  }
  assert(movement.position.y > 0.14, 'walked onto the kerb');
  assert(feet > 0.04, `the feet snap: ${feet}`);
  assert(eye < feet * 0.6, `the eye eases: ${eye} against ${feet}`);
  assert(Math.abs(rig.stepLag.value - rig.stepLag.target) < 0.001, 'and catches up');

  frame({ down: ['Space'] });
  for (let i = 0; i < 10; i++) frame();
  assert.equal(player.airborne, true);
  assert(Math.abs(rig.stepLag.value - rig.stepLag.target) < 0.001, 'a jump is not smoothed');
});

test('the view keeps up with a flight of stairs', (): void => {
  const { player, ctx, frame } = fixture();
  for (let i = 1; i <= 20; i++)
    addBox(ctx.get('physics'), [0, (0.19 * i) / 2, -2 - 0.275 * i, 4, 0.19 * i, 0.275]);
  player.teleport(new THREE.Vector3(0, STANCE.stand.eye, 0), 0);
  frame({ down: ['KeyW'] });
  let sag = 0;
  for (let i = 0; i < 95; i++) {
    frame();
    const { stepLag } = player.rig;
    sag = Math.max(sag, stepLag.target - stepLag.value);
  }
  assert(player.movement.position.y > 3, `climbed the flight: ${player.movement.position.y}`);
  assert(sag < 0.2, `the view sinks ${sag} m`);
});
