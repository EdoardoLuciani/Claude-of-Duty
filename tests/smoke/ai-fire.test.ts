/**
 * Headless regressions for issue 275.
 *
 * Combat fire must not stall forever on failed/deferred navigation or
 * cover waits. Assert shots and wait bounds, not just wantFire.
 */
import { afterAll, test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import { STATE } from '../../src/ai/agent-state.ts';
import type { Agent } from '../../src/ai/agent.ts';
import type { BakedCoverPoint } from '../../src/ai/nav-format.ts';
import { createPathCompletion, PATH_DEFERRED, type PathResult } from '../../src/ai/path-result.ts';
import { Squad } from '../../src/ai/squad.ts';
import { COMBAT } from '../../src/ai/tuning.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import { type AgentPatch, emptyCover, makeAgent, makeAi } from '../lib/agent-fixture.ts';
import {
  brainAnimator,
  brainPhysics,
  coverPoint,
  makeCombatAgent,
  midpointRng,
} from '../lib/ai-brain-fixture.ts';
import { FRAME_SOURCES } from '../lib/frame-sources.ts';
import { testNav } from '../lib/test-nav.ts';

const pathGrid = await testNav();
function lastShot(times: number[]): number {
  const time = times.at(-1);
  assert.notEqual(time, undefined);
  assert.ok(typeof time === 'number');
  return time;
}
const DT = 1 / 60;
const rng = midpointRng();

function stubAgent(...over: AgentPatch[]): Agent {
  const { agent: a, cover } = makeCombatAgent(
    {
      targetVisible: true, // Navigation wait contracts apply outside the new close-defense interrupt.
      lastKnown: new THREE.Vector3(0, 1.1, -10),
      lastKnownAge: 0.2,
      position: new THREE.Vector3(0, 0, 10),
      yaw: Math.PI,
      targetYaw: Math.PI,
      aimWeight: 1,
      aimTarget: new THREE.Vector3(0, 1.1, -10),
      eyeHeight: 1.62,
      rng,
      animator: brainAnimator({
        muzzleWorld: new THREE.Vector3(0.15, 1.42, 10),
        muzzleDir: new THREE.Vector3(0, 0, -1),
      }),
      peek: { timer: 9 },
      rifle: { spread: 0, burstCooldown: 0 },
    },
    ...over
  );

  cover.pick = (): null => null;
  cover.peekOffset = (_c, _t, _e, out): number => {
    out.copy(a.coverPos);
    return 0;
  };
  a.ai.agents = [a];
  return a;
}

function aimMuzzle(a: Agent): void {
  const o = a.animator.muzzleWorld;
  o.set(a.position.x + 0.15, a.position.y + 1.42, a.position.z);
  a.animator.muzzleDir.copy(a.lastKnown).sub(o).normalize();
}

function attachShots(a: Agent): { origin: THREE.Vector3; dir: THREE.Vector3 }[] {
  const shots: Array<{ origin: THREE.Vector3; dir: THREE.Vector3 }> = [];
  a.ai.onAgentFire = (_agent, origin, dir): boolean => {
    shots.push({ origin: origin.clone(), dir: dir.clone() });
    return true;
  };
  return shots;
}

function tickAgent(a: Agent, dt = DT): void {
  a.peek.timer -= dt;
  a.travel.repathTimer -= dt;
  if (a.lastKnownAge < 1e6) a.lastKnownAge += dt;
  if (a.travel.pathPending) a.travel.goTo(a.travel.pendingDest);
  a.think(dt);
  aimMuzzle(a);
  a.rifle.update(dt);
  a.rifle.updateFireBlock();
}

const budgetProbe = createPathCompletion();
const budgetActor = makeAgent();

function tickStarved(a: Agent, dt = DT): void {
  const ai = a.ai;
  ai._pathBudget = ai.pathsPerFrame;
  ai.requestPath(budgetActor, new THREE.Vector3(4, 0, 0), budgetProbe);
  ai.requestPath(budgetActor, new THREE.Vector3(0, 0, 4), budgetProbe);
  tickAgent(a, dt);
}

function wirePath(a: Agent): void {
  const grid = pathGrid;
  grid.findRoute = (_from, dest, out): number => {
    grid.lastOutcome = 'success';
    (out.points[0] ??= new THREE.Vector3()).copy(dest);
    out.ladderSteps.length = 0;
    return 1;
  };
  a.ai.grid = grid;
}

function farCover(x = 8): BakedCoverPoint {
  return coverPoint({ x, y: 0, z: 10, dx: 1, dz: 0, high: true });
}

function run(
  a: Agent,
  seconds: number,
  tick = tickAgent
): { shots: { origin: THREE.Vector3; dir: THREE.Vector3 }[]; t: number } {
  const shots = attachShots(a);
  let t = 0;
  while (t < seconds) {
    tick(a, DT);
    t += DT;
  }
  return { shots, t };
}

test('a clear shot fires', (): void => {
  const a = stubAgent({ travel: { repathTimer: 9 } });
  const shots = attachShots(a);
  tickAgent(a);
  assert.ok(shots.length >= 1, `clear shot never fired (block=${a.rifle.fireBlock})`);
  assert.notEqual(a.rifle.fireBlock, 'relocating');
});

test('unreachable cover is dropped and the actor fires', (): void => {
  const a = stubAgent({ cover: farCover(), travel: { repathTimer: 9 } });
  wirePath(a);
  a.ai.requestPath = (_actor, _to, completion): PathResult => {
    completion.outcome = 'unreachable';
    return completion;
  };
  const shots = attachShots(a);
  a.travel.goTo(a.coverPos);
  tickAgent(a);
  assert.equal(a.cover, null, 'unreachable cover must drop');
  assert.ok(shots.length >= 1, 'unreachable cover must still produce a shot');
});

test('deferred navigation holds, then falls back to bounded exposed fire', (): void => {
  const a = stubAgent({ cover: farCover(), travel: { repathTimer: 9 } });
  wirePath(a);
  a.ai._pathBudget = 0;
  a.travel.goTo(a.coverPos);
  assert.equal(a.travel.pathPending, true);
  assert.equal(a.travel.hasMoveTarget, false);
  const shots = attachShots(a);
  let t = 0;
  while (t < 0.9) {
    tickStarved(a);
    t += DT;
    assert.equal(shots.length, 0, `fired at t=${t.toFixed(3)} before the relocate bound`);
  }
  assert.equal(a.rifle.fireBlock, 'relocating');
  while (t < 1.2 && shots.length === 0) {
    tickStarved(a);
    t += DT;
  }
  assert.ok(
    shots.length >= 1,
    `deferred nav never fell back (t=${t.toFixed(3)} block=${a.rifle.fireBlock})`
  );
  assert.ok(t < 1.15, `fallback waited ${t.toFixed(3)}s`);
  assert.notEqual(a.rifle.fireBlock, 'relocating');
});

test('a distant walking relocate keeps the weapon down', (): void => {
  const cover = farCover();
  const a = stubAgent({
    cover,
    desiredSpeed: 4.3,
    speed: 4.3,
    travel: { repathTimer: 9, hasMoveTarget: true },
  });
  a.travel.moveTarget.copy(a.coverPos);
  a.travel.path[0] = a.coverPos.clone();
  a.travel.pathLen = 1;
  const { shots } = run(a, 1.4);
  assert.equal(shots.length, 0, 'a walking relocate must keep the weapon down');
  assert.equal(a.rifle.fireBlock, 'relocating');
});

test('two blocked peeks abandon cover, then a clear muzzle fires', (): void => {
  const cover = coverPoint({ x: 0, y: 0, z: 10, dx: 0, dz: -1, high: false });
  const a = stubAgent({ cover, peek: { timer: 0 }, travel: { repathTimer: 9 } });
  a.peek.firePos.set(0.95, 0, 10);
  assert.ok(a.ai.cover);
  a.ai.cover.peekOffset = (_c, _t, _e, out): number => {
    out.set(0.95, 0, 10);
    return 1;
  };
  a.phys.lineOfSight = (): boolean => false;
  a.combat.update(DT);
  a.position.copy(a.peek.firePos);
  for (let i = 0; i < 22; i++) {
    a.combat.update(DT);
    assert.equal(a.wantFire, false, 'weapon settling cannot bypass a blocked muzzle');
  }
  assert.equal(a.peek.returning, true);
  a.position.copy(a.coverPos);
  a.peek.returning = false;
  a.peek.timer = 0;
  a.combat.update(DT);
  a.position.copy(a.peek.firePos);
  for (let i = 0; i < 22; i++) a.combat.update(DT);
  assert.equal(a.cover, null, 'two blocked peeks abandon the point');
  a.phys.lineOfSight = (): boolean => true;
  a.peek.timer = 9;
  const shots = attachShots(a);
  tickAgent(a);
  assert.ok(shots.length >= 1, 'abandoned peek must still produce a shot');
});

test('a teammate in the line of fire blocks the shot', (): void => {
  const a = stubAgent({ travel: { repathTimer: 9 }, rifle: { burstLeft: 5 } });
  a.ai.agents = [a, stubAgent({ id: 2, position: new THREE.Vector3(0, 0, 5) })];
  const shots = attachShots(a);
  aimMuzzle(a);
  a.wantFire = true;
  a.rifle.update(DT);
  a.rifle.updateFireBlock();
  assert.equal(shots.length, 0, 'must not shoot a teammate');
  assert.equal(a.rifle.fireBlock, 'friendly');

  // Sustained defensive fire must not turn a friendly hold into route arrival.
  a.setState(STATE.RETREAT);
  a.health = 30;
  a.suppression = 1.6;
  wirePath(a);
  const destination = new THREE.Vector3(0, 0, 30);
  a.travel.goTo(destination);
  const pathLen = a.travel.pathLen;
  for (let i = 0; i < 60; i++) tickAgent(a);
  assert.equal(a.state, STATE.RETREAT);
  assert.equal(a.travel.hasMoveTarget, true);
  assert.equal(a.travel.pathLen, pathLen);
  assert.deepEqual(a.travel.moveTarget, destination);
  assert.ok(a.desiredSpeed > 0, 'withdrawal must continue while the shot is blocked');
  assert.equal(shots.length, 0, 'retreat cannot bypass the friendly-fire guard');

  a.setState(STATE.FLANK);
  a.combat.breakFriendlyPeek();
  assert.equal(a.travel.hasMoveTarget, true, 'friendly cleanup must also preserve a flank route');
  assert.equal(a.travel.pathLen, pathLen);
});

/* Suppression changes tactics, not authorization to return safe fire. */
for (const state of [STATE.COMBAT, STATE.FLANK, STATE.RETREAT])
  test(`a suppressed soldier in ${state} returns safe fire`, (): void => {
    const a = stubAgent({
      state,
      suppression: 1.6,
      travel: { hasMoveTarget: state !== STATE.COMBAT },
    });
    a.travel.moveTarget.set(15, 0, 10);
    const shots = attachShots(a);
    tickAgent(a);
    assert.ok(shots.length > 0, `${state}: exposed suppressed soldier must return fire`);
    assert.equal(a.rifle.fireBlock, null, 'diagnostics must not claim shooting is suppressed');
    if (state !== STATE.COMBAT)
      assert.equal(a.travel.hasMoveTarget, true, 'defensive fire preserves escape route');
  });

test('a suppressed move to shelter returns fire upright', (): void => {
  const a = stubAgent({ suppression: 1.6, cover: farCover(), travel: { hasMoveTarget: true } });
  a.travel.moveTarget.copy(a.coverPos);
  const shots = attachShots(a);
  tickAgent(a);
  assert.equal(a.state, STATE.SUPPRESSED);
  assert.equal(a.crouch, false, 'do not crouch in the open because shelter was claimed');
  assert.ok(a.desiredSpeed > 0);
  assert.ok(shots.length > 0, 'return fire while moving to protection');
  assert.equal(a.combatAction, 'suppressed-move');
  a.position.copy(a.coverPos);
  const fired = shots.length;
  tickAgent(a);
  assert.equal(a.crouch, true);
  assert.equal(a.desiredSpeed, 0);
  assert.equal(a.wantFire, false);
  assert.equal(a.rifle.fireBlock, 'suppressed');
  assert.equal(a.combatAction, 'suppressed-hide');
  assert.equal(shots.length, fired, 'duck only after reaching verified protection');
  a.suppression = 0.4;
  tickAgent(a);
  assert.equal(a.state, STATE.COMBAT, 'resume normal combat after pressure subsides');
});

test('invalid shelter does not mute an exposed soldier', (): void => {
  const a = stubAgent({ suppression: 1.6, state: STATE.SUPPRESSED, cover: farCover() });
  assert.ok(a.ai.cover);
  a.ai.cover.protects = (): boolean => false;
  const shots = attachShots(a);
  tickAgent(a);
  assert.equal(a.cover, null);
  assert.equal(a.state, STATE.COMBAT);
  assert.ok(shots.length > 0, 'invalid shelter must not leave an exposed soldier mute');
});

test('selecting shelter under pressure does not silence defensive fire', (): void => {
  const a = stubAgent({ suppression: 1.6, travel: { repathTimer: 0 } });
  wirePath(a);
  assert.ok(a.ai.cover);
  a.ai.cover.pick = (): BakedCoverPoint => farCover();
  const shots = attachShots(a);
  tickAgent(a);
  assert.ok(a.cover && a.travel.hasMoveTarget, 'under pressure, prioritize a route to shelter');
  assert.ok(a.desiredSpeed > 0);
  assert.ok(shots.length > 0, 'selecting cover must not silence defensive fire');
});

for (const reason of [
  'unacquired',
  'stale',
  'report',
  'muzzle',
  'alignment',
  'friendly',
  'reload',
  'vault',
])
  test(`suppression cannot bypass ${reason}`, (): void => {
    const a = stubAgent({ suppression: 1.6 });
    if (reason === 'unacquired') a.hasTarget = false;
    if (reason === 'stale' || reason === 'report') {
      a.targetVisible = false;
      a.lastKnownAge = reason === 'stale' ? 2 : 0.1;
      if (reason === 'report') a.lastKnownKind = 'report';
    }
    if (reason === 'muzzle') a.phys.lineOfSight = (): boolean => false;
    if (reason === 'friendly')
      a.ai.agents.push(stubAgent({ id: 2, position: new THREE.Vector3(0, 0, 5) }));
    if (reason === 'reload') a.animator.reloadT = 0;
    if (reason === 'vault') a.animator.vaultT = 0;
    const shots = attachShots(a);
    a.think(DT);
    aimMuzzle(a);
    if (reason === 'alignment') a.animator.muzzleDir.set(1, 0, 0);
    a.rifle.update(DT);
    a.rifle.updateFireBlock();
    assert.equal(shots.length, 0, `suppression cannot bypass ${reason}`);
    if (reason === 'muzzle' || reason === 'alignment') assert.equal(a.rifle.fireBlock, 'muzzle');
    if (reason === 'friendly') assert.equal(a.rifle.fireBlock, 'friendly');
    if (reason === 'reload') assert.equal(a.rifle.fireBlock, 'reload');
  });

test('light suppression shortens an exposure and heavy suppression cancels it', (): void => {
  const cover = coverPoint({ x: 0, y: 0, z: 10, high: false });
  const a = stubAgent({ cover, suppression: 0.8, peek: { active: true, timer: 0.5 } });
  a.peek.firePos.copy(a.position);
  a.peek.update(null, a.lastKnown, 20, 0.2);
  assert.ok(a.peek.timer < 0.5, 'light suppression shortens an arrived exposure');
  assert.equal(a.wantFire, true, 'light suppression retains safe fire during exposure');
  a.suppression = 1.6;
  tickAgent(a);
  assert.equal(a.peek.active, false, 'heavy suppression cancels exposure before another peek');
  assert.equal(a.crouch, true, 'duck at a verified hide position');
});

test('eye line of sight does not authorize a shot through cover', (): void => {
  const a = stubAgent({ travel: { repathTimer: 9 }, rifle: { burstLeft: 8 } });
  a.phys.lineOfSight = (from): boolean => from.y >= 1.55;
  const shots = attachShots(a);
  a.think(DT);
  assert.equal(a.wantFire, true, 'eyes may still want the shot');
  a.rifle.update(DT);
  a.rifle.updateFireBlock();
  assert.equal(shots.length, 0, 'blocked muzzle must not fire');
  assert.equal(a.rifle.fireBlock, 'muzzle');
});

test('a pending wrap path gives up instead of muting the actor', (): void => {
  const sq = new Squad(makeAi(), rng);
  const a = stubAgent({
    role: 'wrap',
    squad: sq,
    cover: farCover(4),
    combat: { wrapDone: false },
    travel: { repathTimer: 9 },
  });
  sq.add(a);
  wirePath(a);
  sq.hasWrapDest = true;
  sq.wrapDest.set(20, 0, 20);
  const { shots } = run(a, 1.2, tickStarved);
  assert.ok(shots.length >= 1, `wrap-pending never fell back (block=${a.rifle.fireBlock})`);
  assert.equal(a.role, 'hold');
});

test('peek-wait recovers without a peeker and waits for a live token', (): void => {
  const cover = coverPoint({ x: 0, y: 0, z: 10, dx: 0, dz: -1, high: true });
  const a = stubAgent({ cover, peek: { timer: 0.4 }, travel: { repathTimer: 9 } });
  const sq = new Squad(makeAi(), rng);
  sq.add(a);
  sq.requestPeek = (): boolean => false;
  const shots = attachShots(a);
  let t = 0;
  while (t < 4.4) {
    tickAgent(a);
    t += DT;
    assert.equal(shots.length, 0);
  }
  assert.equal(a.rifle.fireBlock, 'peek-wait');
  while (t < 4.7 && shots.length === 0) {
    tickAgent(a);
    t += DT;
  }
  assert.ok(
    shots.length >= 1,
    `empty-token peek-wait never recovered (block=${a.rifle.fireBlock})`
  );

  const waiter = stubAgent({ id: 3, cover, peek: { timer: 0.4 }, travel: { repathTimer: 9 } });
  const sq2 = new Squad(makeAi(), rng);
  sq2.peekHolders.add(99);
  waiter.squad = sq2;
  sq2.members = [waiter];
  sq2.requestPeek = (): boolean => false;
  const { shots: wShots } = run(waiter, 4.8);
  assert.equal(wShots.length, 0, 'a live peek token is expected delay, not a fallback');
  assert.equal(waiter.rifle.fireBlock, 'peek-wait');
});

test('one leftover path slot does not cancel a wrap retry', (): void => {
  const sq = new Squad(makeAi(), rng);
  const a = stubAgent({
    role: 'wrap',
    squad: sq,
    cover: farCover(4),
    combat: { wrapDone: false },
    travel: { repathTimer: 9, pathPending: true },
  });
  a.travel.pendingDest.set(20, 0, 20);
  sq.add(a);
  wirePath(a);
  sq.hasWrapDest = true;
  sq.wrapDest.set(20, 0, 20);
  let kept = 0;
  for (let i = 0; i < 59; i++) {
    a.ai._pathBudget = 2;
    a.ai.requestPath(budgetActor, new THREE.Vector3(4, 0, 0), budgetProbe);
    tickAgent(a);
    if (a.travel.hasMoveTarget) kept++;
  }
  assert.equal(kept, 59, `1-slot wrap kept ${kept}/59 executable paths`);
});

test('the next cover pick does not eat the fallback cooldown', (): void => {
  const point = farCover();
  const a = stubAgent({ cover: point, travel: { repathTimer: 9 } });
  wirePath(a);
  const cover = emptyCover(a.phys);
  cover.pick = (): BakedCoverPoint => point;
  cover.protects = (): boolean => true;
  cover.release = (): void => {};
  cover.peekOffset = (_c, _t, _e, out): number => {
    out.copy(a.coverPos);
    return 0;
  };
  a.ai.cover = cover;
  a.ai.requestPath = (): PathResult => PATH_DEFERRED.budget;
  a.travel.goTo(a.coverPos);
  const shots = attachShots(a);
  let t = 0;
  while (t < 1.5) {
    tickAgent(a);
    t += DT;
    if (t > 1 + DT) {
      assert.equal(a.cover, null, `reclaimed cover at t=${t.toFixed(3)}`);
    }
  }
  assert.ok(shots.length >= 1);
  assert.ok(a.combat.coverHold > 1, `retry timer eaten (${a.combat.coverHold})`);
});

test('a deferred wrap route enters flank and moves', async (): Promise<void> => {
  const nav = await testNav();
  assert.ok(nav.physics instanceof PhysicsSystem);
  const start = new THREE.Vector3(1, 0.008, 1);
  const dest = new THREE.Vector3(8, 0.008, 1);
  const moved = { deferred: 0, immediate: 0 };
  for (const deferred of [false, true]) {
    const ai = makeAi(nav);
    const a = makeAgent({
      ai,
      position: start.clone(),
      state: STATE.COMBAT,
      stateTime: 2,
      hasTarget: true,
      targetVisible: true,
      lastKnown: new THREE.Vector3(1, 1, 25),
      lastKnownAge: 0,
      lastKnownKind: 'visual',
      role: 'wrap',
      phys: nav.physics,
      animator: brainAnimator(),
    });
    ai.agents = [a];
    const sq = new Squad(ai, a.rng);
    sq.add(a);
    sq.hasWrapDest = true;
    sq.wrapDest.copy(dest);
    a.controller = nav.physics.createCharacter({
      radius: a.radius,
      height: a.height,
      stepHeight: 0.38,
    });
    a.controller.setPosition(start.x, start.y, start.z);
    ai._pathBudget = deferred ? 0 : 2;
    a.think(DT);
    ai._pathBudget = 2;
    ai._servePendingPaths();
    let flanked = a.state === STATE.FLANK;
    for (let i = 0; i < 120; i++) {
      a.think(DT);
      a.locomotion.update(DT);
      a.recovery.update(DT);
      flanked = flanked || a.state === STATE.FLANK;
    }
    moved[deferred ? 'deferred' : 'immediate'] = Math.hypot(
      a.position.x - start.x,
      a.position.z - start.z
    );
    assert.equal(flanked, true, `${deferred ? 'deferred' : 'immediate'} wrap never entered flank`);
    assert.equal(a.recovery.attempts, 0);
  }
  assert.ok(moved.immediate > 5, `immediate wrap moved ${moved.immediate.toFixed(3)} m`);
  assert.ok(
    Math.abs(moved.deferred - moved.immediate) < 0.5,
    `deferred ${moved.deferred.toFixed(3)} m vs immediate ${moved.immediate.toFixed(3)} m`
  );
  nav.dispose();
});

// Issue 605. Fire eligibility is held fixed.
test('fire cadence is independent of frame rate', (): void => {
  const held = new Set<Agent>();
  const shooter = (
    over: AgentPatch = {}
  ): { a: Agent; times: number[]; step: (dt: number) => number } => {
    const a = stubAgent({ wantFire: true, travel: { repathTimer: 9 } }, over);
    a.animator.reload = function (): void {
      this.reloadT = 0;
    };
    a.ai.emitReload = (): void => {};
    const times: number[] = [];
    let t = 0;
    a.ai.onAgentFire = (): boolean => {
      if (held.has(a)) return false; // a resolved-shot friendly rejection
      times.push(t);
      return true;
    };
    const step = (dt: number): number => {
      t += dt;
      const before = times.length;
      a.wantFire = true;
      aimMuzzle(a);
      a.rifle.update(dt);
      return times.length - before;
    };
    return { a, times, step };
  };
  const endless = midpointRng();
  endless.int = (): number => 1e6;

  // A continuous burst sustains the authored fire rate at any frame rate.
  for (const fireRate of [COMBAT.fireRate, COMBAT.fireRateIrregular]) {
    const counts = [];
    for (const [label, nextDt] of FRAME_SOURCES) {
      const { a, times, step } = shooter({
        rng: endless,
        rifle: { fireRate, ammo: 1e6, magSize: 1e6 },
      });
      while (times.length < 2 || lastShot(times) - times[0] < 10) step(nextDt());
      const expected = 1 + (lastShot(times) - times[0]) * fireRate;
      assert.ok(
        Math.abs(times.length - expected) <= 1,
        `AI ${fireRate}/s @ ${label}: ${times.length} rounds, expected ~${expected.toFixed(1)}`
      );
      for (let i = 1; i < times.length; i++) {
        assert.ok(times[i] - times[0] >= i / fireRate - 1e-9, `AI @ ${label}: round ${i} early`);
      }
      assert.equal(1e6 - a.rifle.ammo, times.length, `AI @ ${label}: one cartridge per round`);
      counts.push(times.length);
    }
    assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, 'AI cadence varies with FPS');
  }

  // Intentional burst gaps survive: each burst is burstMin rounds at the fire
  // rate, and the next burst starts no sooner than the gap after the last.
  const gap = (COMBAT.burstGapMin + COMBAT.burstGapMax) * 0.5;
  for (const [label, nextDt] of FRAME_SOURCES) {
    const { times, step } = shooter({ rifle: { ammo: 1e6, magSize: 1e6 } });
    let maxDt = 0;
    while (times.length < 10 * COMBAT.burstMin) step((maxDt = Math.max(maxDt, nextDt())));
    for (let b = 0; b < 10; b++) {
      const first = times[b * COMBAT.burstMin];
      const last = times[(b + 1) * COMBAT.burstMin - 1];
      const span = (COMBAT.burstMin - 1) / COMBAT.fireRate;
      assert.ok(last - first >= span - 1e-9, `AI burst @ ${label}: early round`);
      assert.ok(last - first < span + maxDt + 1e-9, `AI burst @ ${label}: late round`);
      if (b > 0) {
        const prev = times[(b - 1) * COMBAT.burstMin];
        assert.ok(first - prev >= gap - 1e-9, `AI burst @ ${label}: gap skipped`);
      }
    }
  }

  // Friendly holds and reloads do not bank rounds: the first clear frame fires
  // at most once and the authored interval follows.
  for (const name of ['friendly hold', 'reload']) {
    const { a, times, step } = shooter({ rng: endless, rifle: { ammo: 1e6, magSize: 1e6 } });
    for (let i = 0; i < 30; i++) step(DT);
    if (name === 'reload') a.rifle.ammo = 0;
    else held.add(a);
    const before = times.length;
    for (let i = 0; i < 60; i++) step(DT);
    assert.equal(times.length, before, `${name}: no rounds during the block`);
    assert.equal(
      a.rifle.ammo,
      name === 'reload' ? a.rifle.magSize : 1e6 - before,
      `${name}: ammo kept`
    );
    held.delete(a);
    a.animator.reloadT = -1;
    const resumed = times.length;
    assert.equal(step(DT), 1, `${name}: the clear frame fires one round`);
    while (times.length === resumed + 1) step(DT);
    assert.ok(
      lastShot(times) - times[resumed] >= 1 / COMBAT.fireRate - 1e-9,
      `${name}: banked round`
    );
  }

  // The magazine's last round does not also start the reload in its frame.
  {
    const { a, step } = shooter({ rng: endless, rifle: { ammo: 1 } });
    assert.equal(step(DT), 1);
    assert.equal(a.rifle.ammo, 0);
    assert.equal(a.animator.reloading, false, 'reload waits for a later frame');
  }

  // Overload: a 1 s hitch fires at most maxShotsPerFrame rounds; no backlog.
  {
    const { a, step } = shooter({ rng: endless, rifle: { ammo: 1e6, magSize: 1e6 } });
    step(DT);
    assert.equal(step(1), COMBAT.maxShotsPerFrame, 'AI hitch catches up to the bound');
    assert.equal(step(DT), 1, 'the next frame fires one due round');
    assert.equal(step(DT), 0, 'and does not drain a backlog');
    assert.equal(1e6 - a.rifle.ammo, 2 + COMBAT.maxShotsPerFrame);
  }
});

afterAll((): void => {
  pathGrid.dispose();
});

/** A soldier whose real animator holds the rifle, facing +Z on open ground. */
function rifleman(over: AgentPatch = {}): Agent {
  const a = makeAgent(
    {
      phys: brainPhysics(),
      state: STATE.COMBAT,
      hasTarget: true,
      targetVisible: true,
      wantFire: true,
      aimWeight: 1,
      health: 100,
      lastKnownAge: 0,
      rifle: { burstCooldown: 0 },
    },
    over
  );
  a.animator.probe = undefined;
  a.ai.agents = [a];
  return a;
}

test('he fires once his rifle is up, even at a player circling close or through a hit', (): void => {
  for (const distance of [2, 3, 10]) {
    const a = rifleman({ aimWeight: 0 });
    const shots = attachShots(a);
    const step = (angle: number): void => {
      a.lastKnown.set(Math.sin(angle) * distance, 1.3, Math.cos(angle) * distance);
      a.targetYaw = angle;
      a.turnBody(3.4, DT);
      a.rifle.burstLeft = 5;
      a.rifle.ammo = 30;
      a.rifle.update(DT);
      a.drive(DT);
    };
    for (let i = 0; i < 30; i++) step(0);
    assert.equal(shots.length, 0, 'a lowered rifle does not fire');
    a.aimWeight = 1;
    for (let i = 0; i < 30; i++) step(0);
    const raised = shots.length;
    assert.ok(raised > 0, 'a raised one does');
    a.animator.hit('torso', 0, -1);
    for (let i = 1; i <= 60; i++) step((6 / distance) * i * DT);
    assert.ok(shots.length > raised + 5, `${shots.length - raised} shots at ${distance} m`);
  }
});

test('ducking from near misses does not put his muzzle behind the cover he fires over', (): void => {
  const a = rifleman({ suppression: 1.1 });
  a.lastKnown.set(0, 1.3, 10);
  a.aimTarget.copy(a.lastKnown);
  for (let i = 0; i < 60; i++) {
    a.drive(DT);
    assert.ok(a.animator.muzzlePlanned.y > 1.27, `muzzle at ${a.animator.muzzlePlanned.y} m`);
  }
  assert.ok(a.animator.muzzlePlanned.equals(a.animator.muzzleWorld), 'lanes use the raised muzzle');
});
