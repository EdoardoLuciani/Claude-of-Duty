import { afterAll, spyOn, test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import type { Agent } from '../../src/ai/agent.ts';
import type { AiSystem } from '../../src/ai/index.ts';
import { SurfaceNav } from '../../src/ai/nav.ts';
import { Belief } from '../../src/ai/squad-belief.ts';
import { EventBus } from '../../src/core/registry.ts';
import { STRIKE_DUST } from '../../src/core/strike-dust.ts';
import type { PhysicsSystem } from '../../src/physics/index.ts';
import { type PlayerStance, STANCE } from '../../src/player/tuning.ts';
import { BASE_ATTACHMENTS, buildDef } from '../../src/weapons/attachment-rules.ts';
import type { BuiltWeaponDef, MuzzleId } from '../../src/weapons/attachment-rules.ts';
import { physicsFor } from '../../tools/lib/world-collision.ts';
import { makeAgent, makeAi } from '../lib/agent-fixture.ts';
import { BrainPlayer } from '../lib/ai-brain-fixture.ts';
import { createTestContext } from '../lib/context.ts';
import { loadMap } from '../lib/nav240/fixtures.ts';
import { addBox, boxMesh } from '../lib/static-world.ts';

const v = (x = 0, y = 0, z = 0): THREE.Vector3 => new THREE.Vector3(x, y, z);
function fixture(
  stance: PlayerStance = 'stand',
  barrier = 0,
  width = 5
): {
  a: Agent;
  ai: AiSystem;
  phys: PhysicsSystem;
  player: BrainPlayer;
} {
  const scene = new THREE.Scene();
  if (barrier) {
    scene.add(boxMesh(0, barrier / 2, 9, width, barrier, 0.15));
  }
  const phys = physicsFor(scene),
    player = new BrainPlayer(phys, stance);
  player.position.set(0, 0, 10);
  player._syncHitbox();
  const ai = makeAi();
  ai.ctx = createTestContext({ providers: { player } });
  const a = makeAgent({ ai, phys, yaw: 0 });
  ai.agents.push(a);
  return {
    a,
    ai,
    phys,
    player,
  };
}

// Each stance can expose a damageable head without exposing the chest.
for (const stance of ['stand', 'crouch', 'prone'] as const)
  test(`an exposed head is seen while the ${stance} chest is hidden`, (): void => {
    const f = fixture(stance, STANCE[stance].height * 0.62 + 0.16),
      { a, ai, phys, player } = f;
    assert.equal(phys.lineOfSight(a.eye, ai.playerPosition(v())), false);
    const head = ai.playerPosition(v(), 1);
    a.sense(0.01);
    assert.ok(a.inView);
    assert.ok(a.lastKnown.distanceTo(head) < 1e-8, 'remember and aim at the exposed point');
    assert.equal(a.looked, 0.01, 'one look, not one per ray');
    assert.equal(a.hasTarget, false, 'no instant acquisition');
    for (let i = 0; i < 60; i++) a.sense(1 / 60);
    assert.equal(a.hasTarget, true);
    const dir = a.lastKnown.clone().sub(a.eye).normalize(),
      eye = a.eye;
    const hit = phys.raycast(eye, dir, 20, phys.LAYER.PLAYER);
    assert.equal(
      hit.actor,
      player,
      'exposed sample must be damageable, not a cosmetic camera point'
    );
    a.yaw = Math.PI;
    a.sense(0.1);
    assert.equal(a.inView, false, 'head fallback cannot bypass the view cone');
  });

test('an upper-body slit stays visible', (): void => {
  const f = fixture('stand', 1.25);
  addBox(f.phys, [0, 2.55, 9, 5, 2, 0.15]);
  f.a.sense(0.01);
  assert.ok(f.a.inView);
  assert.ok(
    f.a.lastKnown.distanceTo(f.ai.playerPosition(v(), 2)) < 1e-8,
    'the upper body is what is seen when both chest and head are blocked'
  );
});

// Strike dust hides the player like a wall, until it thins out.
test('strike dust hides the player until it thins out', (): void => {
  const f = fixture();
  f.ai.phys = f.phys;
  f.ai._wireEvents(f.ai.ctx);
  f.a.sense(0.01);
  assert.ok(f.a.inView);
  f.ai.ctx.events.emit('explosion', {
    kind: 'bomb',
    shot: 1,
    position: v(0, 0, 5),
    radius: 20,
    damage: 0,
  });
  f.a.sense(0.01);
  assert.equal(f.a.inView, false, 'dust between them blocks sight');
  f.ai.ctx.time.elapsed += STRIKE_DUST.seconds;
  f.a.sense(0.01);
  assert.ok(f.a.inView, 'and clears');
});

test('a fully concealed body is never acquired', (): void => {
  const f = fixture('stand', 4);
  for (let i = 0; i < 100; i++) f.a.sense(0.02);
  assert.equal(f.a.hasTarget, false, 'fully concealed body never acquires');
  assert.equal(f.a.looked, 0);
});

test('a short break in view costs its own length, a long one starts over', (): void => {
  const { a } = fixture(),
    reaction = (): number => {
      let t = 0;
      for (; t < 2 && !a.hasTarget; t += 0.01) a.sense(0.01);
      return t;
    },
    hide = (seconds: number): void => {
      a.yaw = Math.PI;
      for (let t = 0; t < seconds; t += 0.01) a.sense(0.01);
      assert.equal(a.hasTarget, false, 'nobody reacts to what they cannot see');
      a.yaw = 0;
    },
    first = reaction();
  for (let i = 0; i < 200; i++) a.sense(0.01);
  hide(0.1);
  assert.ok(Math.abs(reaction() - 0.1) < 0.03);
  hide(2);
  assert.ok(Math.abs(reaction() - first) < 0.03);
});

test('an open chest costs one ray and a dead player is no target', (): void => {
  const f = fixture();
  let rays = 0;
  const los = f.phys.lineOfSight.bind(f.phys);
  f.phys.lineOfSight = (...args): boolean => {
    rays++;
    return los(...args);
  };
  f.a.sense(0.01);
  assert.equal(rays, 1, 'open chest preserves the common one-ray cost');
  f.player.hitbox.enabled = false;
  assert.ok(
    f.ai.playerPosition(v()),
    'non-perception callers still need the last physical position after death'
  );
  f.a.sense(0.01);
  assert.equal(f.a.inView, false, 'disabled/dead hitbox is not a target');
});

// Gameplay lean, not camera bob/recoil, moves the damageable upper capsule.
test('leaning moves the visible upper body', (): void => {
  const f = fixture('stand', 3, 0.5),
    { player, a, phys } = f;
  player.movement.leanAmount = 1;
  player.movement.leanOffsetX = 0.36;
  player._syncHitbox();
  assert.equal(player.hitbox.ax, 0);
  assert.equal(player.hitbox.bx, 0.36);
  assert.equal(player.hitbox.radius, 0.3, 'do not inflate the player');
  a.sense(0.1);
  assert.ok(a.inView, 'a leaning exposed head can be seen');
  const eye = a.eye,
    dir = a.lastKnown.clone().sub(eye).normalize();
  assert.equal(phys.raycast(eye, dir, 20, phys.LAYER.PLAYER).actor, player);
});

test('the weapon build sets how far the report carries', (): void => {
  const ai = makeAi(),
    events = new EventBus();
  ai._wireEvents(createTestContext({ events }));
  ai.agents.push(makeAgent({ ai }));
  const hear = spyOn(Belief.prototype, 'hear');
  const heard = (weapon: BuiltWeaponDef, distance: number): boolean => {
    hear.mockClear();
    const origin = v(0, 0, distance);
    events.emit('weapon:fire', { actor: null, weapon, origin, dir: v(0, 0, -1) });
    return hear.mock.calls.length === 1;
  };
  const rifle = (muzzle: MuzzleId | null): BuiltWeaponDef =>
    buildDef('rifle', { ...BASE_ATTACHMENTS, muzzle });
  const bare = rifle(null),
    suppressed = rifle('suppressor'),
    brake = rifle('m4_72');
  const mid = (suppressed.reportRange + bare.reportRange) / 2;
  const far = (bare.reportRange + brake.reportRange) / 2;
  assert.ok(heard(bare, mid), 'a bare muzzle carries past the suppressed range');
  assert.ok(!heard(suppressed, mid), 'a suppressor shortens the report');
  assert.ok(!heard(bare, far));
  assert.ok(heard(brake, far), 'a brake carries farther');
  hear.mockRestore();
});

// Exact September 27 eye-height clues. Native v2 connects only the first roof;
// the second remains disconnected and must retain visible observation alternatives.
const map = await loadMap(),
  grid = await SurfaceNav.load(map.surfaceRaw, map.physics);

// E5's street-facing opaque curtain blocks the chest and head sightlines.
test('the E5 curtain blocks sight', (): void => {
  const levelToWorld = new THREE.Matrix4().fromArray(map.meta.transform);
  const eye = v(-1.5, 1.577, 27.78).applyMatrix4(levelToWorld);
  for (const y of [1.416, 1.746]) {
    const target = v(7.4, y, 27.4).applyMatrix4(levelToWorld);
    assert.equal(
      map.physics.lineOfSight(eye, target, map.physics.MASK.SIGHT),
      false,
      'E5 curtain occludes sight'
    );
  }
});

afterAll((): void => {
  grid.dispose();
});
