/** Headless regressions for issue 274: patrol/search recovery after route failure. */
import { afterAll, test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import { STATE } from '../../src/ai/agent-state.ts';
import type { Agent } from '../../src/ai/agent.ts';
import type { AiSystem } from '../../src/ai/index.ts';
import { SurfaceNav } from '../../src/ai/nav.ts';
import type { PathResult } from '../../src/ai/path-result.ts';
import { Squad } from '../../src/ai/squad.ts';
import { Rng } from '../../src/core/rng.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import { WorldSystem } from '../../src/world/index.ts';
import { makeAgent, makeAi, makeRng } from '../lib/agent-fixture.ts';
import { brainPhysics, trackingAgent } from '../lib/ai-brain-fixture.ts';
import { createTestContext } from '../lib/context.ts';
import { loadMap } from '../lib/nav240/fixtures.ts';
import { makeWalker } from '../lib/nav240/harness.ts';
import { testNav } from '../lib/test-nav.ts';

const connected = await testNav();

// Pads cannot supply an alternative patrol leg within their own component.
const disconnected = await testNav([
  [0, 0, 0, 1.2, 1.2],
  [10, 0, 10, 1.2, 1.2],
]);

function pump(agents: Agent | Agent[], dt = 1 / 20): void {
  const list = Array.isArray(agents) ? agents : [agents];
  const ai = list[0].ai;
  ai._pathBudget = ai.pathsPerFrame;
  for (const a of list) a.update(dt);
}

function countPaths(
  ai: AiSystem,
  fn: (step: (dt?: number) => void) => void
): { total: number; maxFrame: number; deferred: number } {
  let total = 0;
  let maxFrame = 0;
  let frameSolves = 0;
  const orig = ai.requestPath.bind(ai);
  ai.requestPath = (...args): PathResult => {
    total++;
    const n = orig(...args);
    if (n.outcome !== 'deferred') frameSolves++;
    return n;
  };
  fn((dt): void => {
    frameSolves = 0;
    pump(ai.agents.length ? ai.agents : [], dt);
    maxFrame = Math.max(maxFrame, frameSolves);
  });
  return { total, maxFrame, deferred: ai.stats.pathsDeferred };
}

test('proximity to a waypoint is not arrival', (): void => {
  for (const goal of [new THREE.Vector3(0.8, 0, 0), new THREE.Vector3(0, 0.2, 0)]) {
    const a = trackingAgent({
      state: STATE.PATROL,
      travel: { hasMoveTarget: true, moveTarget: goal },
    });
    let advances = 0;
    a.patrol.next = (): boolean => {
      advances++;
      return false;
    };
    a.think(1 / 60);
    assert.equal(advances, 0, 'a nearby waypoint or adjacent tread is not patrol arrival');
    assert.equal(a.travel.hasMoveTarget, true);
  }
});

test('an executable path is not proof of patrol progress', (): void => {
  const physics = connected.physics;
  assert.ok(physics instanceof PhysicsSystem);
  const start = new THREE.Vector3(1, 0.008, 1),
    goal = new THREE.Vector3(8, 0.008, 8);
  const a = makeWalker({ grid: connected, physics }, start, 1);
  a.state = STATE.PATROL;
  a.patrol.points = [goal];
  a.rng = makeRng();
  a.travel.goTo(goal);
  a.recovery.count = 3;
  a.recovery.origin.copy(a.position);
  a.recovery.start();
  assert.equal(a.travel.completion.reason, 'execution-blocked');
  assert.equal(a.travel.pathObjective, 'patrol', 'exhaustion must retain the patrol handoff');
  assert.equal(a.patrol.failStreak, 1);
  assert.equal(a.patrol.wait, 0.35);
  let before = connected.stats.queries;
  a.ai._pathBudget = 2;
  a.think(1 / 60);
  assert.equal(connected.stats.queries, before, 'the next brain tick must respect backoff');
  assert.equal(a.travel.hasMoveTarget, false);

  a.ai._pathBudget = 0;
  a.travel.goTo(goal);
  assert.equal(a.travel.pathPending, true);
  assert.equal(a.patrol.failStreak, 1, 'deferral must not erase execution failure');
  a.ai._pathBudget = 2;
  a.travel.goTo(a.travel.pendingDest);
  assert.equal(a.travel.pathOutcome, 'success');
  assert.equal(a.patrol.failStreak, 1, 'a successful solve alone must not erase execution failure');
  a.desiredSpeed = 1.5;
  for (let i = 0; i < 240 && a.recovery.count; i++) {
    a.locomotion.update(1 / 60);
    a.recovery.update(1 / 60);
  }
  assert.ok(a.position.distanceTo(start) >= 3.6, 'reset requires real sustained progress');
  assert.equal(a.recovery.count, 0);
  assert.equal(a.patrol.failStreak, 0);

  const blocked = makeWalker({ grid: connected, physics }, start, 2);
  blocked.state = STATE.PATROL;
  blocked.patrol.points = [goal];
  blocked.rng = makeRng();
  const controller = blocked.controller;
  assert.ok(controller);
  controller.move = (): void => {
    controller.lastMoveBlocked = true;
  };
  const unstick = blocked.recovery.sidestep.bind(blocked.recovery);
  let probes = 0,
    holdFrames = 0,
    alternatives = 0;
  blocked.recovery.sidestep = (out): THREE.Vector3 | null => {
    probes++;
    return unstick(out);
  };
  const pickAlt = blocked.patrol.localPoint.bind(blocked.patrol);
  blocked.patrol.localPoint = (out): THREE.Vector3 | null => {
    alternatives++;
    return pickAlt(out);
  };
  for (let i = 0; i < 3600; i++) {
    before = connected.stats.queries;
    blocked.ai._pathBudget = 2;
    blocked.update(1 / 60);
    if (blocked.recovery.active)
      assert.equal(
        blocked.travel.pathObjective,
        'patrol',
        'a sidestep retains its original objective'
      );
    if (blocked.patrol.holding) holdFrames++;
    assert.ok(connected.stats.queries - before <= 2, 'recovery cannot bypass the solve budget');
  }
  assert.equal(probes, 3, 'only three local recovery probes without physical progress');
  assert.ok(alternatives > 0, 'try bounded alternatives instead of only the blocked patrol goal');
  assert.ok(holdFrames >= 60, 'repeated execution failure must reach the patrol hold');
  assert.ok(blocked.position.equals(start), 'fault-injected movement must stay blocked');
  assert.equal(blocked.recoveries.length, 0, 'no relocation credited as progress');
});

test('disconnected goals are skipped, then hold', (): void => {
  const ai = makeAi(disconnected);
  ai.pathsPerFrame = 2;
  const a = trackingAgent({
    ai,
    position: new THREE.Vector3(0, 0, 0),
    state: STATE.PATROL,
    patrol: { points: [new THREE.Vector3(10, 0, 10), new THREE.Vector3(10, 0, 9)] },
  });
  let held = false;
  const { total, maxFrame } = countPaths(ai, (step): void => {
    for (let i = 0; i < 80; i++) {
      step();
      if (a.patrol.holding) held = true;
    }
  });
  assert.ok(maxFrame <= 2, `disconnected flooded a frame (${maxFrame})`);
  assert.ok(total < 24, `disconnected hammered paths (${total})`);
  assert.equal(held, true, 'disconnected patrol must enter a hold');
  assert.ok(
    a.travel.pathOutcome === 'unreachable' || a.travel.pathOutcome === 'invalid',
    `expected bounded failure, got ${a.travel.pathOutcome}`
  );
  assert.equal(a.travel.hasMoveTarget, false);
  assert.ok(a.desiredSpeed < 0.2, 'hold must not keep a move request');
  assert.ok(a.position.length() < 0.5, 'hold must not teleport');
  assert.equal(a.alive, true);
  assert.equal(a.state, STATE.PATROL);
});

test('a valid patrol moves', (): void => {
  const ai = makeAi(connected);
  const a = trackingAgent({
    ai,
    position: new THREE.Vector3(1, 0, 1),
    state: STATE.PATROL,
    patrol: { points: [new THREE.Vector3(8, 0, 8)] },
  });
  const start = a.position.clone();
  for (let i = 0; i < 80; i++) pump(a);
  assert.ok(
    a.position.distanceTo(start) > 2,
    `valid patrol did not move (${a.position.distanceTo(start).toFixed(2)})`
  );
  assert.equal(a.travel.pathOutcome, 'success');
  assert.ok(a.travel.hasMoveTarget || a.position.distanceTo(new THREE.Vector3(8, 0, 8)) < 2);

  // arrived at the only endpoint: stop spending the budget so others can move
  const late = trackingAgent({
    ai,
    position: new THREE.Vector3(2, 0, 2),
    state: STATE.PATROL,
    patrol: { points: [new THREE.Vector3(9, 0, 3)] },
  });
  const lateStart = late.position.clone();
  const after = countPaths(ai, (step): void => {
    for (let i = 0; i < 80; i++) step();
  });
  assert.ok(after.maxFrame <= 2, `post-arrival spilled budget (${after.maxFrame})`);
  assert.ok(after.total < 90, `arrived patrol still hammered paths (${after.total})`);
  assert.ok(
    late.position.distanceTo(lateStart) > 1,
    `late agent starved (${late.position.distanceTo(lateStart).toFixed(2)} m, solves=${after.total})`
  );
});

test('deferred requests share the budget and are not failures', (): void => {
  const ai = makeAi(connected);
  ai.pathsPerFrame = 2;
  const agents = [0, 1, 2].map((id): Agent =>
    trackingAgent({
      ai,
      id: id + 1,
      position: new THREE.Vector3(1 + id, 0, 1),
      state: STATE.PATROL,
      patrol: { points: [new THREE.Vector3(8, 0, 8)] },
    })
  );
  let pendingSeen = 0;
  const starts = agents.map((a): THREE.Vector3 => a.position.clone());
  const { maxFrame, deferred } = countPaths(ai, (step): void => {
    for (let i = 0; i < 40; i++) {
      step();
      if (agents.some((a): boolean => a.travel.pathPending)) pendingSeen++;
    }
  });
  assert.ok(maxFrame <= 2, `shared budget spilled (${maxFrame})`);
  assert.ok(deferred >= 1 || pendingSeen >= 1, 'three agents must defer under pathsPerFrame=2');
  for (const a of agents) {
    assert.ok(
      a.travel.pathOutcome !== 'unreachable',
      `deferred treated as unreachable for ${a.id}`
    );
    assert.ok(
      a.position.distanceTo(starts[a.id - 1]) > 1 || a.travel.hasMoveTarget || a.travel.pathPending,
      `agent ${a.id} neither moved nor kept a live path`
    );
  }
});

test('an exhausted search and failing patrol do not flood paths', (): void => {
  const ai = makeAi(disconnected);
  const a = trackingAgent({
    ai,
    position: new THREE.Vector3(0, 0, 0),
    patrol: { points: [new THREE.Vector3(10, 0, 10)] },
  });
  a.noteEvidence(new THREE.Vector3(10, 0, 10), 'visual', 0);
  a.setState(STATE.ALERT);
  let held = false;
  const { total, maxFrame } = countPaths(ai, (step): void => {
    for (let i = 0; i < 200; i++) {
      step();
      if (a.patrol.holding) held = true;
    }
  });
  assert.ok(a.state === STATE.PATROL || a.state === STATE.IDLE, `ended in ${a.state}`);
  assert.equal(a.search.until, 0);
  assert.ok(maxFrame <= 2, `search+patrol spilled budget (${maxFrame})`);
  assert.ok(total < 40, `search then patrol flooded (${total})`);
  if (a.state === STATE.PATROL) assert.equal(held, true);
  assert.equal(a.wantFire, false);
  assert.ok(a.stateTime < 16);
});

test('spawning needs a usable patrol route, not only capsule room', (): void => {
  const ai = makeAi(disconnected);
  const island = { position: new THREE.Vector3(0, 0, 0), yaw: 0 };
  const far = { position: new THREE.Vector3(10, 0, 10), yaw: 0 };
  const world = new WorldSystem();
  world.spawnPoints = [island, far];
  ai.ctx = createTestContext({ providers: { world } });
  ai.phys = brainPhysics();
  ai.phys.checkCapsule = (): boolean => true;
  ai.phys.groundHeight = (): number => 0;
  ai.rng = makeRng(0.2);
  ai.playerPosition = (out): THREE.Vector3 => out.set(80, 0, 80);
  ai.spawn = (variant, p, yaw, opts): Agent => {
    const a = makeAgent({
      position: p.clone(),
      variantName: variant,
      yaw: yaw ?? 0,
      patrol: { points: opts?.patrol ?? null },
    });
    ai.agents.push(a);
    return a;
  };
  ai.createSquad = (): Squad => new Squad(ai, makeRng());
  const made = ai.populate({ squads: 1, perSquad: 2 });
  assert.equal(made, 0, 'disconnected capsule spawn must not count as a patrol route');

  ai.grid = connected;
  ai.agents.length = 0;
  const madeOk = ai.populate({ squads: 1, perSquad: 2 });
  assert.ok(madeOk > 0, 'connected spawn+route must still populate');
  for (const a of ai.agents) {
    assert.ok(
      a.patrol.points && a.patrol.points.length >= 1,
      'usable route must keep at least one end'
    );
  }

  ai.agents.length = 0;
  ai.playerPosition = (out): THREE.Vector3 => out.set(5, 1, -30);
  ai.phys.lineOfSight = (_from, to): boolean => to.x > 5;
  ai.rng = new Rng(4);
  ai.populate({ squads: 2, perSquad: 3 });
  assert.equal(ai.agents.length, 6);
  for (const { position } of ai.agents)
    assert.ok(position.x <= 5, `spawned in the player's sight at x ${position.x.toFixed(1)}`);
});

test('a missing start floor is invalid, not a roof path', async (): Promise<void> => {
  const grid = await testNav([
    [5, 3, 5, 16, 16],
    [19, 0, 19, 4, 4],
  ]);
  const ai = makeAi(grid);
  const a = trackingAgent({
    ai,
    position: new THREE.Vector3(1, 0, 1),
    state: STATE.PATROL,
    patrol: { points: [new THREE.Vector3(19, 0, 19)] },
  });
  let req = 0,
    solverPops = 0;
  const solve = grid.query.findPath.bind(grid.query);
  grid.query.findPath = (...args): ReturnType<typeof solve> => {
    solverPops++;
    return solve(...args);
  };
  const orig = ai.requestPath.bind(ai);
  ai.requestPath = (...args): PathResult => {
    req++;
    return orig(...args);
  };
  assert.ok(a.patrol.points);
  const ok = a.travel.goTo(a.patrol.points[0]);
  assert.equal(ok, false);
  assert.equal(a.travel.pathOutcome, 'invalid');
  assert.equal(req, 1, 'endpoint validation must go through the shared request boundary');
  assert.equal(solverPops, 0, 'an invalid start must never enter the path search');
  assert.equal(a.travel.hasMoveTarget, false);
  grid.dispose();
});

test('recorded survivor locations move or fail within bounds', async (): Promise<void> => {
  const { meta, surfaceRaw, physics } = await loadMap();
  const grid = await SurfaceNav.load(surfaceRaw, physics);

  const patrol = meta.spawns.map(
    (s): THREE.Vector3 => new THREE.Vector3(s.position[0], s.position[1], s.position[2])
  );
  const recorded = [
    { id: 23, position: new THREE.Vector3(22.613, 0.423, 46.092) },
    { id: 25, position: new THREE.Vector3(21.923, 0.423, 45.061) },
    { id: 9, position: new THREE.Vector3(-24.006, 0.103, -30.405) },
  ];
  const ai = makeAi(grid);
  ai.pathsPerFrame = 2;
  const agents = recorded.map((r): Agent =>
    trackingAgent({
      ai,
      id: r.id,
      position: r.position.clone(),
      state: STATE.PATROL,
      patrol: { points: patrol },
    })
  );
  const starts = agents.map((a): THREE.Vector3 => a.position.clone());
  const { total, maxFrame } = countPaths(ai, (step): void => {
    for (let i = 0; i < 120; i++) step(1 / 20);
  });
  assert.ok(maxFrame <= 2, `recorded positions spilled budget (${maxFrame})`);
  assert.ok(total < 160, `recorded positions hammered paths (${total})`);
  for (let i = 0; i < agents.length; i++) {
    const a = agents[i];
    const moved = a.position.distanceTo(starts[i]);
    const failed =
      a.patrol.holding ||
      a.travel.pathOutcome === 'unreachable' ||
      a.travel.pathOutcome === 'invalid';
    assert.ok(
      moved > 0.8 || (failed && !a.travel.hasMoveTarget && a.desiredSpeed < 0.2),
      `survivor ${a.id} neither moved (${moved.toFixed(2)} m) nor held a bounded failure ` +
        `(hold=${a.patrol.holding} outcome=${a.travel.pathOutcome})`
    );
    assert.equal(a.alive, true, `survivor ${a.id} must not be killed to recover`);
  }
  grid.dispose();
});

afterAll((): void => {
  connected.dispose();
  disconnected.dispose();
});
