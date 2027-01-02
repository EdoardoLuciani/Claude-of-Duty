/** Soldiers never shoot each other. */
import { test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import { RIFLE } from '../../src/ai/tuning.ts';
import type { EngineEventMap } from '../../src/core/events.ts';
import { EventBus } from '../../src/core/registry.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import { makeAgent, makeAi } from '../lib/agent-fixture.ts';
import { brainAnimator } from '../lib/ai-brain-fixture.ts';
import { createTestContext } from '../lib/context.ts';
import { addBox } from '../lib/static-world.ts';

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
  assert.equal(ai.onAgentFire(a, origin, dir), 0, 'the round is never fired');
  assert.deepEqual(damage, []);
  assert.equal(summary, undefined, 'rejected fire publishes no shot summary');
  const shot = phys.fireBullet({
    origin,
    dir,
    shooter: a,
    damage: RIFLE.damage,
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
  assert.ok(damage[0] > 0 && damage[0] < RIFLE.damage);
});
