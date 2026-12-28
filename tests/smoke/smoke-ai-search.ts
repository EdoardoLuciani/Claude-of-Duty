import assert from 'node:assert/strict';

import * as THREE from 'three';

/**
 * Headless regressions for issue 268: evidence ordering and bounded search.
 *
 *   bun test ./tests/smoke/smoke-ai-search.ts
 */
import { STATE } from '../../src/ai/agent-state.ts';
import type { Agent } from '../../src/ai/agent.ts';
import { AttachmentQueries, NAV_CANCELLED, NAV_PENDING } from '../../src/ai/attachment-queries.ts';
import { AiSystem } from '../../src/ai/index.ts';
import type { SurfaceNav } from '../../src/ai/nav.ts';
import type { PathResult } from '../../src/ai/path-result.ts';
import { Squad } from '../../src/ai/squad.ts';
import { type AgentPatch, makeAgent, makeAi, makeRng } from '../lib/agent-fixture.ts';
import { brainAnimator, brainPhysics } from '../lib/ai-brain-fixture.ts';
import { fixture } from '../lib/fixture.ts';
import { testNav } from '../lib/test-nav.ts';

const connected = await testNav();
const disconnected = await testNav([
  [0, 0, 0, 1.2, 1.2],
  [10, 0, 10, 1.2, 1.2],
]);

function makeSearchAgent(over: AgentPatch = {}): Agent {
  const rng = over.rng ?? makeRng();
  const ai = over.ai ?? makeAi(connected);
  const a = makeAgent(
    {
      viewRange: 80,
      eyeHeight: 1.5,
      viewCos: Math.cos((100 * Math.PI) / 180 / 2),
      rng,
      ai,
      phys: brainPhysics(),
      animator: brainAnimator({ muzzleWorld: new THREE.Vector3(0, 1.4, 0) }),
      rifle: { range: 80 },
      travel: { repathTimer: 5 },
    },
    over
  );
  if (!ai.agents.includes(a)) ai.agents.push(a);
  return a;
}

function pump(a: Agent, dt = 1 / 60): void {
  a.ai._pathBudget = a.ai.pathsPerFrame;
  a.update(dt);
}

const origin = new THREE.Vector3(1, 0, 1);
const seen = new THREE.Vector3(1, 0, 8);
const hidden = new THREE.Vector3(10, 0, 1);

/* ---- evidence ordering --------------------------------------------------- */
{
  const a = makeSearchAgent();
  assert.equal(a.noteEvidence(seen, 'visual', 0), true);
  assert.equal(a.lastKnownKind, 'visual');
  a.lastKnownAge = 0.4;
  assert.equal(a.noteEvidence(hidden, 'sound', 0), false, 'fresh visual beats sound');
  assert.ok(a.lastKnown.distanceTo(seen) < 1e-6);
  assert.equal(a.lastKnownKind, 'visual');

  a.lastKnownAge = 3;
  assert.equal(a.noteEvidence(hidden, 'sound', 0), true, 'expired visual lock yields');
  assert.equal(a.lastKnownKind, 'sound');
  assert.ok(a.lastKnown.distanceTo(hidden) < 1e-6);

  const b = makeSearchAgent();
  b.noteEvidence(seen, 'visual', 0);
  b.lastKnownAge = 0.3;
  assert.equal(b.noteEvidence(hidden, 'fire', 0.4), false, 'older fire cannot replace visual');
  assert.equal(b.lastKnownKind, 'visual');
}

/* ---- sound is uncertain, never a visual target --------------------------- */
{
  const a = makeSearchAgent({ position: origin.clone() });
  a.hear(new THREE.Vector3(10, 0, 0), 20);
  assert.equal(a.hasTarget, false);
  assert.equal(a.lastKnownKind, 'sound');
  assert.ok(
    a.lastKnown.distanceTo(new THREE.Vector3(10, 0, 0)) > 0.2,
    'sound must not copy the event'
  );
  assert.ok(a.lastKnown.distanceTo(new THREE.Vector3(10, 0, 0)) <= 6.01);
  assert.equal(a.state, STATE.ALERT);
  a.think(0.05);
  assert.equal(a.wantFire, false);
  assert.equal(a.hasTarget, false);
}

/* ---- reports preserve age and cannot renew ------------------------------- */
{
  const rng = makeRng(0.4);
  const sq = new Squad(rng);
  sq.ai = makeAi();
  const seer = makeSearchAgent({
    hasTarget: true,
    targetVisible: true,
    state: STATE.COMBAT,
    lastKnown: seen.clone(),
    lastKnownAge: 0,
    lastKnownKind: 'visual',
  });
  const mate = makeSearchAgent({ state: STATE.IDLE, lastKnownAge: Infinity });
  sq.add(seer);
  sq.add(mate);
  sq.update(0.05);
  assert.equal(mate.lastKnownKind, 'report');
  assert.ok(mate.lastKnown.distanceTo(seen) < 1e-6);
  assert.ok(mate.lastKnownAge < 0.2, `first share keeps observation age, got ${mate.lastKnownAge}`);
  assert.equal(mate.state, STATE.ALERT);
  assert.equal(mate.hasTarget, false);
  const age0 = mate.lastKnownAge;
  const until0 = mate.search.until,
    travelUntil0 = mate.search.travelUntil;
  for (let i = 0; i < 40; i++) {
    mate.lastKnownAge += 0.1;
    seer.lastKnownAge = 0;
    seer.hasTarget = true;
    seer.targetVisible = true;
    sq.update(0.1);
  }
  assert.ok(mate.lastKnownAge >= age0 + 3.9, 'repeated shares must not rejuvenate');
  assert.equal(mate.search.until, until0, 'repeated shares must not extend search');
  assert.equal(mate.search.travelUntil, travelUntil0, 'reports must not extend travel either');
  assert.equal(mate.hasTarget, false);

  mate.stateTime = Math.max(until0, travelUntil0) + 0.2;
  mate.think(0.05);
  assert.equal(mate.state, STATE.IDLE);
  assert.equal(mate.search.until, 0);
  const idleAge = mate.lastKnownAge;
  sq.update(0.05);
  assert.equal(mate.state, STATE.IDLE, 'unexpired leftover report must not re-alert');
  assert.equal(mate.search.until, 0);
  assert.ok(mate.lastKnownAge >= idleAge);
}

/* ---- candidate / deadline limits ----------------------------------------- */
{
  // Begin with a valid route, then explicitly fail the next candidate below.
  const a = makeSearchAgent({ position: origin.clone() });
  a.noteEvidence(seen, 'visual', 0);
  a.setState(STATE.ALERT);
  assert.ok(a.search.until > 0);
  assert.ok(a.positions.count >= 1 && a.positions.count <= a.positions.candidates.length);
  const until = a.search.until;

  // skip a candidate without resetting the deadline
  a.search.dwell = 0;
  a.travel.hasMoveTarget = false;
  a.travel.pathPending = false;
  const idx = a.search.index;
  a.travel.goTo = function (): false {
    this.pathPending = false;
    this.hasMoveTarget = false;
    return false;
  };
  a.search.update(0.05);
  assert.ok(a.search.index >= idx);
  assert.equal(a.search.until, until);
}

/* ---- cancellation -------------------------------------------------------- */
{
  const a = makeSearchAgent({ position: origin.clone() });
  a.noteEvidence(seen, 'visual', 0);
  a.setState(STATE.ALERT);
  assert.ok(a.search.until > 0);
  a.setState(STATE.COMBAT);
  assert.equal(a.search.until, 0, 'combat cancels search');
  assert.equal(a.wantFire, false);

  a.setState(STATE.ALERT);
  assert.ok(a.search.until > 0);
  a.colliders = [];
  a.group = new THREE.Group();
  a.ragdoll = null;
  a.controller = null;
  a.phys = brainPhysics();
  a.dispose();
  assert.equal(a.search.until, 0, 'dispose cancels search');
}

/* ---- no stale firing from sound or search -------------------------------- */
{
  const a = makeSearchAgent({
    state: STATE.COMBAT,
    stateTime: 2,
    hasTarget: true,
    targetVisible: false,
    lastKnown: seen.clone(),
    lastKnownKind: 'sound',
    lastKnownAge: 0.2,
    cover: null,
  });
  a.combat.update(0.05);
  assert.equal(a.wantFire, false, 'sound evidence must not grant aimed fire');

  const v = makeSearchAgent({
    state: STATE.COMBAT,
    stateTime: 2,
    hasTarget: true,
    targetVisible: false,
    lastKnown: seen.clone(),
    lastKnownKind: 'visual',
    lastKnownAge: 0.2,
    cover: null,
  });
  v.combat.update(0.05);
  assert.equal(v.wantFire, true, 'fresh visual memory may still suppress');

  const s = makeSearchAgent({ position: origin.clone(), wantFire: true });
  s.noteEvidence(seen, 'visual', 0);
  s.setState(STATE.ALERT);
  s.think(0.05);
  assert.equal(s.wantFire, false);
  assert.equal(s.state, STATE.ALERT);
}

/* ---- in-world: relocate unseen, destinations stay on old evidence -------- */
{
  const ai = makeAi(connected);
  const a = makeSearchAgent({
    ai,
    position: origin.clone(),
    yaw: 0,
  });
  a.noteEvidence(seen, 'visual', 0);
  a.setState(STATE.ALERT);
  assert.ok(a.search.until > 0);

  const dests = [];
  let visited = 0;
  let lastIdx = -1;
  let fired = 0;
  let frames = 0;
  let maxFramePaths = 0;
  const origPath = AiSystem.prototype.requestPath.bind(ai);
  let framePaths = 0;
  ai.requestPath = (...args): PathResult => {
    framePaths++;
    return origPath(...args);
  };

  for (let i = 0; i < 1800; i++) {
    framePaths = 0;
    pump(a);
    frames++;
    maxFramePaths = Math.max(maxFramePaths, framePaths);
    if (a.wantFire) fired++;
    if (a.travel.hasMoveTarget) dests.push(a.travel.moveTarget.clone());
    dests.push(a.search.point.clone());
    if (a.search.until > 0 && a.search.index < a.positions.count && a.search.index !== lastIdx) {
      lastIdx = a.search.index;
      visited++;
    }
    if (a.state === STATE.IDLE || a.state === STATE.PATROL) break;
  }

  assert.ok(frames > 10, 'search should run for a while');
  assert.ok(a.state === STATE.IDLE || a.state === STATE.PATROL, `ended in ${a.state}`);
  assert.equal(a.search.until, 0);
  assert.equal(fired, 0, 'search must not fire');
  assert.ok(visited <= a.positions.candidates.length, `visited ${visited}`);
  assert.ok(maxFramePaths <= 2, `pathsPerFrame=2, saw ${maxFramePaths} in one frame`);
  for (const d of dests) {
    assert.ok(
      d.distanceTo(hidden) > 4,
      `tracked unseen relocate to ${d.x.toFixed(1)},${d.z.toFixed(1)}`
    );
    assert.ok(
      d.distanceTo(seen) < 11,
      `search dest ${d.x.toFixed(1)},${d.z.toFixed(1)} left the evidence area`
    );
  }
}

/* ---- genuine reacquisition returns to combat ----------------------------- */
{
  const ai = makeAi(connected);
  const a = makeSearchAgent({ ai, position: origin.clone(), yaw: 0 });
  a.noteEvidence(seen, 'visual', 0);
  a.setState(STATE.ALERT);
  assert.equal(a.state, STATE.ALERT);
  ai.playerPosition = (out): THREE.Vector3 => out.copy(seen);
  a.awareness = 1;
  a.sense(0.2);
  assert.equal(a.hasTarget, true);
  assert.equal(a.lastKnownKind, 'visual');
  a.think(0.05);
  assert.equal(a.state, STATE.COMBAT);
  assert.equal(a.search.until, 0);
}

/* ---- unreachable candidates skip without flooding or looping ------------- */
{
  const ai = makeAi(disconnected);
  let paths = 0;
  const origPath = AiSystem.prototype.requestPath.bind(ai);
  ai.requestPath = (...args): PathResult => {
    paths++;
    return origPath(...args);
  };
  const a = makeSearchAgent({
    ai,
    position: new THREE.Vector3(0, 0, 0),
  });
  // Neither direct access nor a useful observation lane exists.
  a.phys.lineOfSight = (): boolean => false;
  a.noteEvidence(new THREE.Vector3(10, 0, 10), 'visual', 0);
  a.setState(STATE.ALERT);
  // With no route, a bounded look-in-place now precedes abandoning the cue.
  for (let i = 0; i < 120 && a.state === STATE.ALERT; i++) pump(a);
  assert.ok(a.state === STATE.IDLE || a.state === STATE.PATROL, `ended in ${a.state}`);
  assert.equal(a.search.until, 0);
  assert.ok(paths < 16, `unreachable flooded paths (${paths})`);
  assert.ok(ai.stats.pathsDeferred < 12, `deferred ${ai.stats.pathsDeferred}`);
}

/* ---- new sound may redirect; reports do not extend ----------------------- */
{
  const a = makeSearchAgent({ position: origin.clone() });
  a.noteEvidence(seen, 'visual', 0);
  a.setState(STATE.ALERT);
  a.stateTime = 4;
  a.lastKnownAge = 3;
  const until = a.search.until;
  a.hear(new THREE.Vector3(8, 0, 2), 40);
  assert.equal(a.lastKnownKind, 'sound');
  assert.ok(a.search.until >= until, 'fresh sound may keep/extend the clock');
  const afterSound = a.search.until;
  assert.equal(a.noteEvidence(hidden, 'report', 0), false);
  assert.equal(a.search.until, afterSound, 'report must not extend search');
}

/* ---- expired evidence does not start a search ---------------------------- */
{
  const a = makeSearchAgent({ lastKnownAge: 10, lastKnownKind: 'visual' });
  a.lastKnown.copy(seen);
  a.setState(STATE.ALERT);
  assert.equal(a.search.until, 0);
  assert.equal(a.state, STATE.ALERT);
  a.stateTime = 13;
  a.think(0.05);
  assert.equal(a.state, STATE.IDLE);
}

/* ---- shared-budget unreachable skip; pending dies with the search -------- */
{
  const ai = makeAi(disconnected);
  let req = 0;
  const origPath = AiSystem.prototype.requestPath.bind(ai);
  ai.requestPath = (...args): PathResult => {
    req++;
    return origPath(...args);
  };
  const a = makeSearchAgent({ ai, position: new THREE.Vector3(0, 0, 0) });
  // Isolate the queued-solve failure contract. The real candidate selector now
  // rejects disconnected goals before spending a solve (covered separately).
  a.search.buildCandidates = (): undefined => {
    a.positions.count = 1;
    a.positions.candidates[0].copy(a.lastKnown);
    return undefined;
  };
  a.noteEvidence(new THREE.Vector3(10, 0, 10), 'visual', 0);
  ai._pathBudget = 0;
  a.setState(STATE.ALERT);
  assert.equal(a.travel.pathPending, true);
  for (let i = 0; i < 30; i++) {
    ai.pathsPerFrame = 1;
    pump(a);
  }
  assert.ok(a.search.index > 0 || a.search.until === 0, 'failed solve must skip the candidate');
  assert.ok(req < 40, `shared-budget flooded (${req})`);
  while (a.state === STATE.ALERT && a.stateTime < 10) pump(a);
  assert.equal(a.travel.pathPending, false, 'expiry cancels the pending request');
  const atIdle = req;
  ai.pathsPerFrame = 0;
  for (let i = 0; i < 60; i++) pump(a);
  assert.equal(req, atIdle, 'idle must not keep asking');
}

/* ---- pending candidate construction still obeys the intent deadline ------ */
for (const answer of [NAV_PENDING, NAV_CANCELLED] as const) {
  const a = makeSearchAgent({ state: STATE.ALERT, lastKnown: seen.clone(), lastKnownAge: 1 });
  const cancelled: string[] = [];
  a.ai.grid = fixture<SurfaceNav>({
    project: (): number => 1,
    sampleGround: (): number => 0,
    components: new Map([[1, 1]]),
    worker: fixture<AttachmentQueries>({
      pending: false,
      active: false,
      run: <T>(_actor: number, _kind: string, fn: () => T): T => fn(),
      cancel: (key): void => {
        cancelled.push(key);
      },
    }),
  });
  let attempts = 0,
    moves = 0,
    failures = 0;
  a.positions.pick = (): typeof NAV_PENDING | typeof NAV_CANCELLED => {
    attempts++;
    return answer;
  };
  a.travel.goTo = (): boolean => {
    moves++;
    return true;
  };
  a.positions.rememberFailed = (): void => {
    failures++;
  };
  a.search.origin.copy(seen);
  a.search.pending = true;
  a.search.until = 8;
  a.search.travelUntil = 0;
  a.search.outcome = 'active';
  a.stateTime = 7;
  a.search.update(0.05);
  assert.equal(a.search.pending, true, 'pending empty candidate list is not exhausted');
  assert.equal(attempts, 1);
  assert.equal(a.desiredSpeed, 0);
  a.stateTime = 8;
  a.search.update(0.05);
  assert.equal(a.search.until, 0, 'candidate planning must expire at the intent deadline');
  assert.equal(a.search.pending, false);
  assert.equal(a.search.outcome, 'failed');
  assert.deepEqual(cancelled, [`${a.id}:observation`], 'abandoned observation scope is cancelled');
  assert.equal(attempts, 1, 'expired intent does not launch another attempt');
  assert.equal(moves, 0);
  assert.equal(failures, 0, 'expiry is not physical unreachability');
  assert.equal(a.travel.pathPending, false);
  assert.equal(a.travel.hasMoveTarget, false);
  a.search.update(0.05);
  assert.equal(attempts, 1);
  assert.equal(cancelled.length, 1, 'clearing is idempotent');
}

/* ---- fresh sound in inactive ALERT starts a search ----------------------- */
{
  const ai = makeAi(connected);
  const a = makeSearchAgent({
    ai,
    position: origin.clone(),
    lastKnownAge: 12,
    lastKnownKind: 'visual',
  });
  a.lastKnown.copy(seen);
  a.setState(STATE.ALERT);
  assert.equal(a.search.until, 0);
  a.stateTime = 1;
  a.hear(new THREE.Vector3(2, 0, 3), 20);
  assert.equal(a.lastKnownKind, 'sound');
  assert.ok(a.positions.count >= 1 && a.positions.count <= a.positions.candidates.length);
  assert.ok(a.search.until > a.stateTime, 'deadline is relative to the new cue');
  assert.equal(a.state, STATE.ALERT);
}

connected.dispose();
disconnected.dispose();
// An inaccessible roof cue gets a reachable ground-floor investigation point,
// without inventing visual contact or silently claiming upstairs arrival.
{
  const stacked = await testNav([
    [5.5, 0, 5.5, 16, 16],
    [5.5, 3.45, 5.5, 6, 6],
  ]);
  const a = makeSearchAgent({ ai: makeAi(stacked), position: origin.clone() });
  a.noteEvidence(new THREE.Vector3(5.5, 3.45, 5.5), 'sound', 0);
  a.setState(STATE.ALERT);
  assert.ok(a.search.point.y < 0.18, 'approach on the reachable floor');
  assert.ok(a.travel.hasMoveTarget);
  assert.equal(a.search.reached, false);
  assert.equal(a.hasTarget, false);
  assert.equal(a.wantFire, false);
  assert.equal(a.lastKnown.y, 3.45, 'preserve the actual evidence height');
  stacked.dispose();
}

console.log('ok  smoke-ai-search');
