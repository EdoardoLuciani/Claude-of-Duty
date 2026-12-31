import { test } from 'bun:test';
import assert from 'node:assert/strict';

import { PerspectiveCamera, Vector3 } from 'three';

import type { EngineSystems } from '../../src/core/context.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import { makeAgent } from '../lib/agent-fixture.ts';
import { createTestContext } from '../lib/context.ts';
import { fixture } from '../lib/fixture.ts';
import { makeWalker } from '../lib/nav240/harness.ts';
import { testNav } from '../lib/test-nav.ts';

test('rollback is bounded, revalidated and invisible to the player', async (): Promise<void> => {
  const grid = await testNav([
    [0, 0, 0, 24, 24],
    [0, 0.9, 0, 1.2, 1.2],
  ]);
  const phys = grid.physics;
  assert(phys instanceof PhysicsSystem);
  const a = makeWalker({ grid, physics: phys }, new Vector3(-6, 0.008, 0), 1);
  const camera = new PerspectiveCamera(60, 1, 0.1, 100);
  const sky = { keyDirection: new Vector3(0, 1, 0) };
  a.ai.ctx = createTestContext({
    camera,
    providers: { sky: fixture<EngineSystems['sky']>(sky), physics: phys },
  });
  a.ai.phys = phys;
  a.ctx = a.ai.ctx;
  function look(x: number, y: number, z: number, tx: number, ty: number, tz: number): void {
    // The guard must refresh camera matrices after a turn, not use last frame's view.
    camera.position.set(x, y, z);
    camera.lookAt(tx, ty, tz);
  }
  function tick(): void {
    a.ctx.time.elapsed += 3.1;
    a.recovery.update(3.1);
  }
  look(0, 2, 20, 0, 2, 21);
  a.recovery.rememberSafePosition();
  assert.ok(a.recovery.safeSurface, 'checkpoint is an actual standing, attached pose');
  const checkpoint = a.recovery.safePosition.clone();
  // Fixture placement simulates a stranded island, not a credited walking route.
  a.position.set(0, 0.908, 0);
  a.controller.setPosition(0, 0.908, 0);
  a.controller.probeGround();
  a.travel.goTo(new Vector3(-9, 0.008, 0));
  assert.equal(a.travel.completion.reason, 'disconnected');
  a.recovery.rememberSafePosition();
  assert.ok(
    a.recovery.safePosition.equals(checkpoint),
    'a different component must not replace the safe checkpoint'
  );
  for (let i = 0; i < 3; i++) tick();
  assert.equal(a.recovery.attempts, 3);
  assert.equal(a.recovery.outcome, 'blocked');
  assert.equal(a.recovery.relocations, 0, 'exhaust bounded walking attempts first');

  look(0, 2, 20, 0, 1, 0);
  tick();
  assert.equal(a.recovery.relocations, 0, 'visible source forbids rollback');
  assert.equal(a.recovery.outcome, 'failed', 'exhausted walking recovery cannot loop forever');
  assert.equal(a.travel.completion.reason, 'execution-blocked');
  assert.equal(a.travel.hasMoveTarget, false);
  const old = a.position.clone();
  a.position.set(20, 0.9, 0);
  look(-6, 2, 8, -6, 1, 0);
  assert.equal(a.ai.canRollback(a, checkpoint), false, 'visible destination also forbids rollback');
  a.position.copy(old);
  look(0, 2, 20, 0, 2, 21);
  const neighbor = makeAgent({
    alive: true,
    radius: a.radius,
    height: a.height,
    position: checkpoint.clone(),
  });
  a.ai.agents.push(neighbor);
  tick();
  assert.equal(a.recovery.relocations, 0, 'occupied destination forbids rollback');
  const shorter = makeAgent({ position: a.position, radius: 0.34 * 0.985, height: 1.78 * 0.985 });
  neighbor.position.y = checkpoint.y - shorter.height - 0.01;
  assert.equal(
    a.ai.canRollback(shorter, checkpoint),
    false,
    'vertical overlap uses both actor heights'
  );
  a.ai.agents.pop();
  a.position.copy(old);
  a.controller.setPosition(old.x, old.y, old.z);
  a.recovery.count = 3;
  a.recovery.origin.copy(old);
  a.ai._pathBudget = 0;
  tick();
  assert.equal(a.recovery.relocations, 1);
  assert.equal(
    a.recoveries.length,
    1,
    'exceptional repositioning remains observable to traversal gates'
  );
  assert.equal(a.recovery.outcome, 'relocated', 'never label rollback as walking arrival');
  assert.ok(a.position.distanceTo(checkpoint) < 0.02);
  assert(a.recovery.lastRollback);
  assert.ok(a.recovery.lastRollback.from[1] > 0.8);
  assert.ok(a.travel.pathPending, 'resume through the ordinary deferred solve queue');
  assert.equal(a.ai._pathBudget, 0, 'no emergency budget bypass');
  assert.ok(
    a.position.distanceTo(new Vector3(-9, 0.008, 0)) > 2,
    'rollback is not objective arrival'
  );
  grid.dispose();
});
