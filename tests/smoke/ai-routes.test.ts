/** Walking a route: shared solve budget, recovery after failure, and where waves appear. */
import { afterAll, test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import type { Agent } from '../../src/ai/agent.ts';
import { Rng } from '../../src/core/rng.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import { WeaponSystem } from '../../src/weapons/index.ts';
import { WorldSystem } from '../../src/world/index.ts';
import { giveBrain, makeAgent, makeAi } from '../lib/agent-fixture.ts';
import { brainPhysics, trackingAgent } from '../lib/ai-brain-fixture.ts';
import { createTestContext } from '../lib/context.ts';
import { makeWalker } from '../lib/nav240/harness.ts';
import { openField } from '../lib/squad-map-fixture.ts';
import { testNav } from '../lib/test-nav.ts';

const connected = await testNav([[0, 0, 0, 32, 32]]);
const disconnected = await testNav([
  [0, 0, 0, 1.2, 1.2],
  [10, 0, 10, 1.2, 1.2],
]);
/** The option input that asks for a run, in the order of `Options.describe`. */
const DIRECT = 2;

test('only real progress forgives a soldier who got stuck', (): void => {
  const { physics } = connected;
  assert.ok(physics instanceof PhysicsSystem);
  const start = new THREE.Vector3(1, 0.008, 1),
    goal = new THREE.Vector3(8, 0.008, 8);
  const a = makeWalker({ grid: connected, physics }, start);
  a.travel.goTo(goal);
  a.recovery.count = 3;
  a.recovery.origin.copy(a.position);
  a.recovery.start();
  assert.equal(a.travel.completion.reason, 'execution-blocked');
  assert.equal(a.travel.hasMoveTarget, false);

  a.ai._pathBudget = 0;
  a.travel.goTo(goal);
  assert.equal(a.travel.pathPending, true);
  a.ai._pathBudget = 2;
  a.travel.goTo(a.travel.pendingDest);
  assert.equal(a.travel.pathOutcome, 'success');
  assert.ok(a.recovery.count, 'a successful solve alone does not');
  for (let i = 0; i < 240 && a.recovery.count; i++) {
    a.locomotion.update(1 / 60);
    a.recovery.update(1 / 60);
  }
  assert.ok(a.position.distanceTo(start) >= 3.6, 'sustained progress does');
  assert.equal(a.recovery.count, 0);
});

test('a soldier who cannot move stops trying to get unstuck', (): void => {
  const { physics } = connected;
  assert.ok(physics instanceof PhysicsSystem);
  const start = new THREE.Vector3(1, 0.008, 1);
  const a = makeWalker({ grid: connected, physics }, start);
  const player = a.ctx.get('player');
  a.ctx = a.ai.ctx = createTestContext({ providers: { player, weapons: new WeaponSystem() } });
  giveBrain(a.ai, openField({ [DIRECT]: 50 }));
  const { controller } = a;
  controller.move = (): void => {
    controller.lastMoveBlocked = true;
  };
  const sidestep = a.recovery.sidestep.bind(a.recovery);
  let probes = 0;
  a.recovery.sidestep = (out): THREE.Vector3 | null => {
    probes++;
    return sidestep(out);
  };
  for (let i = 0; i < 3600; i++) {
    const before = connected.stats.queries;
    a.ai._pathBudget = 2;
    a.ai.brain.update(1 / 60);
    a.update(1 / 60);
    assert.ok(connected.stats.queries - before <= 2, 'recovery cannot bypass the solve budget');
  }
  assert.equal(probes, 3);
  assert.ok(a.position.equals(start));
  assert.equal(a.recoveries.length, 0, 'no relocation credited as progress');
});

test('soldiers share the solve budget, and waiting for it is not failure', (): void => {
  const ai = makeAi(connected);
  const agents = [0, 1, 2].map((id): Agent =>
    trackingAgent({ ai, id: id + 1, position: new THREE.Vector3(1 + id, 0, 1), desiredSpeed: 1.5 })
  );
  const starts = agents.map((a): THREE.Vector3 => a.position.clone());
  for (const a of agents) a.travel.goTo(new THREE.Vector3(8, 0, 8));
  assert.equal(agents.filter((a): boolean => a.travel.pathPending).length, 1);
  for (let i = 0; i < 40; i++) {
    const before = connected.stats.queries;
    ai._pathBudget = ai.pathsPerFrame;
    for (const a of agents) a.update(1 / 20);
    assert.ok(connected.stats.queries - before <= ai.pathsPerFrame);
  }
  for (const [i, a] of agents.entries()) {
    assert.equal(a.travel.pathOutcome, 'success');
    assert.ok(a.position.distanceTo(starts[i]) > 1, `soldier ${a.id} did not move`);
  }
});

test('waves appear on connected ground, out of sight', (): void => {
  const ai = makeAi(disconnected);
  const world = new WorldSystem();
  world.spawnPoints = [
    { position: new THREE.Vector3(0, 0, 0), yaw: 0 },
    { position: new THREE.Vector3(10, 0, 10), yaw: 0 },
  ];
  ai.ctx = createTestContext({ providers: { world } });
  ai.phys = brainPhysics(false);
  ai.phys.groundHeight = (): number => 0;
  ai.spawn = (_variant, p): Agent => {
    const a = makeAgent({ position: p.clone() });
    ai.agents.push(a);
    return a;
  };
  ai.playerPosition = (out): THREE.Vector3 => out.set(80, 0, 80);
  assert.equal(ai.populate(2), 0, 'too far away');

  ai.grid = connected;
  ai.playerPosition = (out): THREE.Vector3 => out.set(5, 1, -30);
  ai.phys.lineOfSight = (_from, to): boolean => to.x > 5;
  ai.rng = new Rng(4);
  assert.equal(ai.populate(2), 2);
  for (const { position } of ai.agents)
    assert.ok(position.x <= 5, `spawned in the player's sight at x ${position.x.toFixed(1)}`);
});

test('a missing start floor is invalid, not a roof path', async (): Promise<void> => {
  const grid = await testNav([
    [5, 3, 5, 16, 16],
    [19, 0, 19, 4, 4],
  ]);
  const a = trackingAgent({ ai: makeAi(grid), position: new THREE.Vector3(1, 0, 1) });
  grid.query.findPath = (): never =>
    assert.fail('an invalid start must never enter the path search');
  assert.equal(a.travel.goTo(new THREE.Vector3(19, 0, 19)), false);
  assert.equal(a.travel.pathOutcome, 'invalid');
  assert.equal(a.travel.hasMoveTarget, false);
  grid.dispose();
});

afterAll((): void => {
  connected.dispose();
  disconnected.dispose();
});
