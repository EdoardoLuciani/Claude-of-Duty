import { test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import type { Agent } from '../../src/ai/agent.ts';
import { COMBAT } from '../../src/ai/tuning.ts';
import type { EngineEventMap } from '../../src/core/events.ts';
import { EventBus } from '../../src/core/registry.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import { makeAgent, makeAi } from '../lib/agent-fixture.ts';
import { brainAnimator, brainPhysics } from '../lib/ai-brain-fixture.ts';
import { createTestContext } from '../lib/context.ts';
import { addBox } from '../lib/static-world.ts';

function fighter(): Agent {
  const ai = makeAi();
  const a = makeAgent({
    ai,
    state: 'combat',
    stateTime: 2,
    hasTarget: true,
    targetVisible: true,
    lastKnownKind: 'visual',
    lastKnownAge: 0,
    visualAge: 0,
    lastKnown: new THREE.Vector3(0, 1.2, 8),
    phys: brainPhysics(),
    animator: brainAnimator(),
    grenade: { held: false },
  });
  ai.agents.push(a);
  return a;
}

test('hearing keeps evidence fresh without prolonging visual acquisition', (): void => {
  const a = fighter();
  a.ai.playerPosition = (out): THREE.Vector3 => out.set(0, 1.2, 8);
  a.phys.lineOfSight = (): boolean => false;
  for (let i = 0; i < 50; i++) {
    a.lastKnownAge += 0.1;
    a.sense(0.1);
    a.hear(new THREE.Vector3(0, 0, 8), 40);
  }
  assert.equal(a.hasTarget, false);
  assert.equal(a.targetVisible, false);
  assert.ok(a.visualAge > COMBAT.visualMemory);
  assert.ok(a.lastKnownAge < 0.2, 'sound still tells where to look');
  assert.equal(a.canFireAtLastKnown(), false);
  a.phys.lineOfSight = (): boolean => true;
  for (let i = 0; i < 30; i++) a.sense(0.05);
  assert.equal(a.hasTarget, true, 'real reacquisition restores combat');
  assert.equal(a.visualAge, 0);
});

// An aligned ally behind impenetrable cover must not prevent a safe shot.
// Check both a visible player in front of the wall and the blind-fire margin.
test('an ally behind impenetrable cover does not prevent a safe shot', (): void => {
  const phys = new PhysicsSystem();
  addBox(phys, [7, 1, 0, 1, 4, 4]);
  phys.ctx = createTestContext();
  const a = fighter();
  a.phys = phys;
  a.lastKnown.set(5, 1, 0);
  const friend = makeAgent({ alive: true, position: new THREE.Vector3(10, 0, 0) });
  const player = { isPlayer: true };
  a.ai.agents.push(friend);
  for (const [owner, x, layer] of [
    [player, 5, phys.LAYER.PLAYER],
    [friend, 10, phys.LAYER.ACTOR],
  ] as const) {
    phys
      .addCollider({ owner, layer, surface: 'flesh', radius: 0.1 })
      .setSegment(x, 0.3, 0, x, 1.5, 0);
  }
  const origin = new THREE.Vector3(0, 1, 0),
    dir = new THREE.Vector3(1, 0, 0);
  assert.equal(
    a.rifle.blockedByFriend(origin, dir),
    false,
    'ally beyond player and concrete is safe'
  );
  a.targetVisible = false;
  assert.equal(
    a.rifle.blockedByFriend(origin, dir),
    false,
    'world occlusion also clears the conservative margin'
  );
  const shot = phys.fireBullet({
    origin,
    dir,
    shooter: a,
    damage: 40,
    penetration: 0.9,
    speed: 800,
    dragK: 0,
    maxDist: 200,
  });
  assert.equal(shot.stopReason, 'blocked');
  assert.equal(shot.impacts.find((i): unknown => !i.exit && i.actor)?.actor, player);
  assert(!shot.impacts.some((i): boolean => i.actor === friend), 'the ally cannot be reached');
  friend.position.set(3, 0, 0.3);
  assert.equal(a.rifle.blockedByFriend(origin, dir), true, 'keep the near-teammate safety margin');
});

// Negative control for the browser safety oracle: bypass AI authorization via
// physics and penetrate wood into an ally. Normal AI publication must refuse it;
// the damage observer must still reject an intentionally unsafe physics shot.
test('the firing guard refuses a shot that would penetrate into an ally', (): void => {
  const phys = new PhysicsSystem();
  addBox(phys, [0, 1.5, 2, 2, 3, 0.05], 'wood');
  const events = new EventBus();
  phys.ctx = createTestContext({ events });
  const ai = makeAi();
  ai.phys = phys;
  ai.ctx = createTestContext({ events });
  ai.ctx.time.frame = 1;
  const a = makeAgent({
    ai,
    phys,
    animator: brainAnimator(),
    rifle: { damage: 25 },
  });
  // The muzzle can start inside the shooter's own animated capsule. It must
  // not hide an ally's head from the safety query.
  phys
    .addCollider({
      owner: a,
      layer: phys.LAYER.ACTOR,
      surface: 'flesh',
      radius: 0.3,
    })
    .setSegment(0, 1.65, 0, 0, 1.75, 0);
  const friend = makeAgent({
    id: 2,
    alive: true,
    position: new THREE.Vector3(0, 0, 4),
  });
  ai.agents.push(a, friend);
  phys
    .addCollider({
      owner: friend,
      layer: phys.LAYER.ACTOR,
      part: 'head',
      surface: 'flesh',
      radius: 0.098,
    })
    .setSegment(0, 1.65, 4, 0, 1.75, 4);
  const damage: number[] = [];
  events.on('damage:dealt', ({ target, amount }): void => {
    if (target === friend || target === a) damage.push(amount);
  });
  let summary: EngineEventMap['shot:resolved'] | undefined;
  events.on('shot:resolved', (e): void => {
    summary = e;
  });
  const origin = new THREE.Vector3(0, 1.7, 0),
    dir = new THREE.Vector3(0, 0, 1);
  assert.equal(
    a.rifle.blockedByFriend(origin, dir),
    false,
    'head lies outside the conservative torso margin'
  );
  assert.equal(ai.onAgentFire(a, origin, dir), false, 'resolved firing guard rejects the ally too');
  assert.deepEqual(damage, []);
  assert.equal(summary, undefined, 'rejected fire publishes no shot summary');
  const shot = phys.fireBullet({
    origin,
    dir,
    shooter: a,
    damage: a.rifle.damage,
    penetration: 0.9,
    speed: 800,
    dragK: 0,
    maxDist: 200,
  }); // Intentional unsafe shot tests the observer.
  phys.publishBullet(shot);
  assert.equal(
    shot.impacts.find((i): unknown => !i.exit && i.actor)?.actor,
    friend,
    'physical result includes the ally beyond wood'
  );
  assert.equal(damage.length, 1, 'control shot registers friendly damage');
  assert.ok(damage[0] > 0 && damage[0] < a.rifle.damage);
});
