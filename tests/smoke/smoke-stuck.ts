/** Recovery must execute local movement, including failed-start/no-target cases. */
import assert from 'node:assert/strict';

import { Vector3 } from 'three';

import type { SurfaceNav } from '../../src/ai/nav.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import { fixture } from '../lib/fixture.ts';
import { makeWalker } from '../lib/nav240/harness.ts';
import { testNav } from '../lib/test-nav.ts';

const grid = await testNav();
assert(grid.physics instanceof PhysicsSystem);
const walkerFixture = { grid, physics: grid.physics };
const candidate = {
  query(
    from: Vector3,
    to: Vector3
  ): { points: Vector3[]; outcome: SurfaceNav['lastOutcome']; reason?: string | null } {
    const points: Vector3[] = [],
      n = grid.findPath(from, to, points);
    return { outcome: grid.lastOutcome, points: points.slice(0, n) };
  },
};
const a = makeWalker(walkerFixture, candidate, new Vector3(1, 0, 1), 7);
const dest = new Vector3(6, 0, 1),
  origin = a.position.clone();
const requested: Vector3[] = [],
  go = a.travel.goTo.bind(a.travel),
  move = a.controller.move.bind(a.controller);
a.travel.goTo = (p): boolean => {
  requested.push(p.clone());
  const ok = go(p);
  a.travel.pathIndex = a.travel.pathLen - 1;
  return ok;
};
a.travel.goTo(dest);
a.controller.move = (): number => {
  a.controller.lastMoveBlocked = true;
  return 0;
};
a.ai._pathBudget = 2;
a.locomotion.update(1.2);
assert.equal(a.recovery.stuckHits, 1, 'first blocked trip repaths');
assert.equal(requested.length, 2);
assert.ok(requested[1].distanceTo(dest) < 1e-6, 'first trip keeps the original objective');
a.locomotion.update(1.2);
assert.equal(a.recovery.attempts, 1);
assert.equal(a.recovery.outcome, 'moving');
assert.equal(requested.length, 2, 'local physical recovery is not a hidden path solve');
assert.ok(a.position.distanceTo(origin) < 1e-6, 'starting recovery must not reposition the actor');
assert.ok(Math.abs(a.travel.moveTarget.distanceTo(origin) - 1.2) < 0.05);
assert.equal(a.recoveries.length, 0);

const sidestep = a.travel.moveTarget.clone();
a.controller.move = move;
for (let i = 0; i < 180 && a.recovery.active; i++) {
  a.locomotion.update(1 / 60);
  a.recovery.update(1 / 60);
}
assert.equal(a.recovery.outcome, 'arrived', 'real controller must walk the sidestep');
assert.ok(a.position.distanceTo(origin) > 1);
assert.ok(a.position.distanceTo(sidestep) < 0.25);
assert.ok(
  a.travel.moveTarget.distanceTo(dest) < 1e-6,
  'a completed sidestep resumes the original route'
);
assert.ok(a.travel.hasMoveTarget || a.travel.pathPending);
assert.equal(a.recovery.stuckHits, 0, 'free movement resets blocked trips');
assert.equal(a.recoveries.length, 0, 'no recovery teleport');

// Depenetration stalls need not set lastMoveBlocked.
a.recovery.wait = 0;
a.travel.hasMoveTarget = true;
a.speed = 1.5;
a.locomotion.steer.set(1, 0, 0);
a.recovery.progressPos.copy(a.position);
const stalledAt = a.position.clone();
a.recovery.update(3.1);
assert.equal(a.recovery.attempts, 2);
assert.equal(a.recovery.outcome, 'moving');
assert.ok(a.position.distanceTo(stalledAt) < 1e-6);
a.recovery.update(3.1);
assert.equal(a.recovery.outcome, 'blocked', 'a timed-out step is not arrival');
assert.equal(a.travel.hasMoveTarget, false);

// A rejected start used to evade the watchdog because _goTo cleared the target.
a.recovery.wait = 0;
a.speed = 0;
a.travel.pathReason = 'disconnected';
a.travel.pathObjective = 'patrol';
a.recovery.update(3.1);
assert.equal(a.recovery.attempts, 3, 'stationary failed routes get a bounded physical retry');
assert.equal(a.recovery.outcome, 'moving');
assert.equal(a.recoveries.length, 0);
a.recovery.update(3.1);
a.ai.grid = fixture<SurfaceNav>({
  project(): number {
    return 0;
  },
  sampleGround(): number {
    return 0;
  },
  canAttach(): boolean {
    return false;
  },
});
a.travel.pathObjective = 'patrol';
a.recovery.wait = 0;
a.recovery.update(3.1);
assert.equal(a.recovery.outcome, 'failed', 'exhausted recovery fails closed instead of looping');
assert.equal(a.travel.pathReason, 'execution-blocked');
assert.equal(a.travel.hasMoveTarget, false);
assert.ok(a.position.distanceTo(stalledAt) < 1e-6);
a.ai.grid = null;
assert.equal(
  a.recovery.sidestep(new Vector3()),
  null,
  'missing navigation cannot authorize a step'
);

a.travel.hasMoveTarget = true;
a.speed = 1.5;
a.locomotion.steer.set(1, 0, 0);
a.recovery.progressPos.copy(a.position);
a.recovery.noProgressTime = 2.5;
a.position.x += 0.6;
a.recovery.update(0.6);
assert.equal(a.recovery.noProgressTime, 0, 'real displacement resets progress');
// Corner consumption and deferred replans preserve a sustained stall clock.
a.recovery.progressPos.copy(a.position);
a.recovery.noProgressTime = 2;
a.travel.hasMoveTarget = true;
a.desiredSpeed = 1.5;
a.speed = 0;
a.locomotion.steer.set(0, 0, 0);
a.recovery.update(0.2);
assert.equal(a.recovery.noProgressTime, 2.2);
a.travel.hasMoveTarget = false;
a.travel.pathPending = true;
a.recovery.update(0.2);
assert.equal(
  a.recovery.noProgressTime,
  2.2,
  'budget wait neither erases nor charges movement progress'
);
a.travel.pathPending = false;
a.desiredSpeed = 0;
a.recovery.update(0.2);
assert.equal(a.recovery.noProgressTime, 0, 'deliberate dwell is not a movement stall');
a.recovery.noRouteTime = 2;
a.travel.pathReason = 'start-attachment';
a.travel.pathObjective = 'patrol';
a.travel.pathPending = true;
a.recovery.update(0.2);
assert.equal(
  a.recovery.noRouteTime,
  2,
  'deferred failed-start retries preserve the stranded clock too'
);
a.travel.pathPending = false;
a.recovery.update(0.2);
assert.equal(a.recovery.noRouteTime, 2.2);
a.travel.hasMoveTarget = true;
a.travel.pathIndex = 0;
a.travel.pathLen = 1;
a.travel.path[0].copy(a.position);
a.travel.pathObjective = 'patrol';
a.recovery.count = 3;
a.patrol.failStreak = 2;
a.locomotion.update(0);
assert.equal(a.recovery.count, 0, 'real objective arrival restores the local recovery allowance');
assert.equal(a.patrol.failStreak, 0, 'real objective arrival clears patrol failure history');
a.travel.stepTo(a.position.clone().add(new Vector3(0.2, 0, 0)), 'patrol');
a.recovery.active = true;
a.recovery.count = 3;
a.patrol.failStreak = 2;
a.locomotion.update(0);
assert.equal(
  a.travel.hasMoveTarget,
  true,
  'a patrol recovery sidestep retains the tighter local arrival radius'
);
a.travel.stepTo(a.position, 'patrol');
a.locomotion.update(0);
assert.equal(a.recovery.count, 3, 'a local sidestep does not erase repeated objective failure');
assert.equal(a.patrol.failStreak, 2, 'a recovery sidestep must not clear patrol failure history');
walkerFixture.physics.removeCharacter(a.controller);
grid.dispose();
console.log('ok  physical stuck/no-progress/failed-start recovery, bounded and teleport-free');
