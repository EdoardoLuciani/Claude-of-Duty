import assert from 'node:assert/strict';

import * as THREE from 'three';

/**
 * Headless regressions for issue 267.
 *
 *   bun test ./tests/smoke/smoke-ai-combat.ts
 */
import { bakePhysicsNav } from '#worldgen/nav-bake';

import { STATE } from '../../src/ai/agent-state.ts';
import type { Agent } from '../../src/ai/agent.ts';
import { AttachmentQueries } from '../../src/ai/attachment-queries.ts';
import { AiSystem } from '../../src/ai/index.ts';
import { INTENT } from '../../src/ai/intent.ts';
import type { BakedCoverPoint } from '../../src/ai/nav-format.ts';
import { CoverMap, SurfaceNav } from '../../src/ai/nav.ts';
import { createPathCompletion, type PathResult } from '../../src/ai/path-result.ts';
import { Squad } from '../../src/ai/squad.ts';
import { EventBus } from '../../src/core/registry.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import { type AgentPatch, makeAgent, makeAi as fixtureAi } from '../lib/agent-fixture.ts';
import {
  brainAi,
  brainAnimator,
  brainPhysics,
  BrainPlayer,
  coverPoint,
  makeCombatAgent,
  midpointRng,
} from '../lib/ai-brain-fixture.ts';
import { NativeWorker } from '../lib/attachment-worker-fixture.ts';
import { createTestContext } from '../lib/context.ts';
import { synthetic } from '../lib/nav240/fixtures.ts';

const events = new EventBus();
const phys = new PhysicsSystem();
phys.ctx = createTestContext({ events });
const rng = midpointRng();

function makePlayer(height = 1.78, stance: BrainPlayer['testStance'] = 'stand'): BrainPlayer {
  const player = new BrainPlayer(phys, height);
  player.testStance = stance;
  player.fitHitbox();
  return player;
}

const makeAi = (player: BrainPlayer | null): AiSystem => brainAi(phys, player, events);

function fireAt(
  ai: AiSystem,
  y: number,
  endZ: number | null = null
): { t: number | null; n: number } {
  const dealt = [];
  const off = events.on('damage:dealt', (e): number => dealt.push(e));
  const shot = phys.fireBullet({
    origin: new THREE.Vector3(0, y, 8),
    dir: new THREE.Vector3(0, 0, -1),
    damage: 17,
    maxDist: endZ == null ? 200 : 8 - endZ,
  });
  const hit = shot.impacts.find((i): boolean => !i.exit && i.actor === ai.ctx.get('player'));
  off();
  return { t: hit?.distance ?? null, n: dealt.length };
}

function stubAgent(over: AgentPatch = {}): Agent {
  const { agent: a, cover } = makeCombatAgent(
    {
      targetVisible: false,
      lastKnown: new THREE.Vector3(0, 1, 12),
      lastKnownAge: 0.3,
      position: new THREE.Vector3(),
      cover: coverPoint({ x: 0, y: 0, z: 0, dx: 0, dz: 1, high: false }),
      crouch: true,
      aimWeight: 0,
      eyeHeight: 1.5,
      rng,
      animator: brainAnimator({
        muzzleWorld: new THREE.Vector3(0.95, 1.4, 0.2),
      }),
      peek: { timer: 0 },
      rifle: { range: 80 },
    },
    over
  );

  cover.pick = (): BakedCoverPoint | null => a.cover;
  cover.peekOffset = (c, _t, _e, out): number => {
    out.set(c.x + 0.95, c.y, c.z);
    return 1;
  };
  return a;
}

function deadAgent(id: number, cover: CoverMap): Agent {
  const a = makeAgent();
  a.id = id;
  a.ai.cover = cover;
  a.controller = null;
  a.colliders = [];
  a.ragdoll = null;
  a.group = new THREE.Group();
  a.phys = brainPhysics();
  a.squad = null;
  a.peek.active = false;
  a.peek.returning = false;
  a.wantFire = false;
  return a;
}

/* 1. stance-aware player hits */
for (const s of [
  { stance: 'stand', height: 1.78, through: 1.35, above: 2.2 },
  { stance: 'crouch', height: 1.12, through: 0.6, above: 1.35 },
  { stance: 'prone', height: 0.7, through: 0.35, above: 1.35 },
  { stance: 'slide', height: 1.12, through: 0.55, above: 1.6 },
]) {
  const player = makePlayer(
    s.height,
    s.stance === 'stand' || s.stance === 'prone' ? s.stance : 'crouch'
  );
  const ai = makeAi(player);
  const body = ai.playerPosition(new THREE.Vector3());
  assert.ok(body.y < s.height + 0.01, `${s.stance} body y=${body.y}`);
  if (s.stance !== 'stand') assert.ok(body.y < 1.2, `${s.stance} must not use 1.35 m`);

  const hit = fireAt(ai, s.through);
  assert.ok(Number.isFinite(hit.t), `${s.stance} ${s.through} m hits`);
  assert.equal(hit.n, 1, `${s.stance} exactly one damage event`);

  const miss = fireAt(ai, s.above);
  assert.equal(miss.t, null, `${s.stance} ${s.above} m misses`);
  assert.equal(miss.n, 0);

  phys.removeCollider(player.hitbox);
}

{
  const player = makePlayer();
  const blocked = fireAt(makeAi(player), 1.2, 4);
  assert.equal(blocked.t, null, 'cover blocks the round');
  assert.equal(blocked.n, 0);
  phys.removeCollider(player.hitbox);
}

/* 2. cover peek is a real exposure */
{
  const low = stubAgent();
  low.combat.update(0.05);
  assert.equal(low.peek.active, true, 'recent contact exposes without hide-LOS');
  assert.ok(low.peek.firePos.distanceTo(low.coverPos) > 0.85);
  assert.equal(low.crouch, false, 'low cover stands to expose');
  assert.equal(low.wantFire, false, 'no shot until at fire pos');
  assert.equal(low.travel.hasMoveTarget, true);

  low.position.copy(low.peek.firePos);
  low.combat.update(0.05);
  assert.equal(low.wantFire, true, 'cleared muzzle may fire');

  low.phys.lineOfSight = (): boolean => false;
  low.peek.timer = 1;
  // Allow the bounded weapon-raise interval; it must never authorize fire.
  for (let i = 0; i < 8; i++) {
    low.combat.update(0.05);
    assert.equal(low.wantFire, false);
  }
  low.rifle.updateFireBlock();
  assert.equal(low.peek.active, false, 'blocked muzzle abandons');
  assert.equal(low.wantFire, false);
  assert.equal(low.peek.returning, true);
  assert.equal(low.rifle.fireBlock, 'muzzle', 'muzzle fail is not relocating');

  const high = stubAgent({
    cover: coverPoint({ x: 0, y: 0, z: 0, dx: 0, dz: 1, high: true }),
    crouch: false,
  });
  high.combat.update(0.05);
  assert.equal(high.crouch, false, 'high cover stays standing');
  assert.ok(high.peek.firePos.distanceTo(high.coverPos) > 0.85);

  const hide = stubAgent({ peek: { timer: 2 } });
  hide.combat.update(0.05);
  assert.equal(hide.peek.active, false);
  assert.equal(hide.crouch, true, 'low cover crouches while hidden');

  const walker = stubAgent();
  walker.ai.agents = [walker];
  let fired = 0;
  let closest = Infinity;
  for (let i = 0; i < 240; i++) {
    walker.peek.timer -= 1 / 60;
    walker.think(1 / 60);
    walker.locomotion.update(1 / 60);
    closest = Math.min(closest, walker.position.distanceTo(walker.peek.firePos));
    if (walker.wantFire) fired++;
  }
  assert.ok(fired > 0, `peek while moving never fired (closest=${closest})`);

  const open = stubAgent({ cover: null, targetVisible: true });
  open.cover = null;
  open.combat.update(0.05);
  assert.equal(open.wantFire, true, 'no cover still fires at a visible target');
}

/* 3. stale firing intent */
{
  const a = stubAgent({ wantFire: true, hasTarget: false, lastKnownAge: 10 });
  a.think(0.05);
  assert.equal(a.state, STATE.ALERT);
  assert.equal(a.wantFire, false, 'combat → alert clears fire');
  a.stateTime = 13;
  a.patrol.points = [new THREE.Vector3(1, 0, 0)];
  a.travel.hasMoveTarget = false;
  a.travel.pathPending = false;
  a.think(0.05);
  assert.equal(a.state, STATE.PATROL);
  assert.equal(a.wantFire, false);

  const idle = stubAgent({ wantFire: true, state: STATE.IDLE, hasTarget: false });
  idle.think(0.05);
  assert.equal(idle.wantFire, false);
}

/* 4. peek tokens bound to actual exposure */
{
  const sq = new Squad(rng);
  sq.peekTokens = 1;
  sq.ai = fixtureAi();
  const a1 = stubAgent({ id: 1 });
  const a2 = stubAgent({ id: 2 });
  const a3 = stubAgent({ id: 3 });
  sq.members = [a1, a2, a3];
  sq.time = 10;
  assert.equal(sq.requestPeek(a1), true);
  assert.equal(sq.requestPeek(a2), false, 'cap holds while a1 is exposed');
  sq.update(0.2);
  assert.equal(sq.peekHolders.has(1), true, 'update must not drop a live exposure');
  assert.equal(sq.requestPeek(a2), false);
  sq.releasePeek(a1);
  assert.equal(sq.requestPeek(a1), false, 'just-exposed member yields');
  assert.equal(sq.requestPeek(a2), true);
  sq.releasePeek(a2);
  sq.time = 12;
  assert.equal(sq.requestPeek(a3), true, 'every member eventually peeks');
  sq.remove(a1);
  assert.equal(sq.peekHolders.has(1), false);

  const ready = stubAgent({ id: 10 });
  const traveler = stubAgent({ id: 11, position: new THREE.Vector3(15, 0, 0) });
  const sq2 = new Squad(rng);
  sq2.peekTokens = 1;
  sq2.ai = fixtureAi();
  sq2.members = [ready, traveler];
  sq2.time = 10;
  assert.equal(sq2.requestPeek(ready), true);
  sq2.releasePeek(ready);
  sq2.time = 11;
  assert.equal(sq2.requestPeek(ready), true, 'a 15 m traveler must not starve a ready peeker');

  const A = stubAgent({ id: 21, squad: null });
  const B = stubAgent({ id: 22 });
  const sq3 = new Squad(rng);
  sq3.peekTokens = 1;
  sq3.ai = fixtureAi();
  sq3.add(A);
  sq3.add(B);
  A.squad = sq3;
  B.squad = sq3;
  A.peek.firePos.set(0.95, 0, 0);
  A.position.copy(A.peek.firePos);
  A.peek.active = true;
  A.peek.timer = 0;
  sq3.peekHolders.add(A.id);
  A.combat.update(0.05);
  assert.equal(A.peek.returning, true);
  assert.equal(sq3.peekHolders.has(A.id), true, 'token held while returning');
  assert.equal(sq3.requestPeek(B), false, 'cap holds until the peeker is hidden');
  A.position.copy(A.coverPos);
  A.combat.update(0.05);
  assert.equal(A.peek.returning, false);
  assert.equal(sq3.peekHolders.has(A.id), false);
}

/* 5. string-pull keeps the corner-cut detour */
{
  const fixture = synthetic(),
    bake = await bakePhysicsNav(fixture.physics, fixture.bounds);
  const g = await SurfaceNav.load(bake.buffer, fixture.physics);
  const from = new THREE.Vector3(-0.6, 0, 2.8),
    to = new THREE.Vector3(0.6, 0, 2.8);
  assert.equal(g.lineOfWalk(from, to), false, 'blocked diagonal is not a walk');
  assert.equal(g.canAttach(from, to), false, 'real collision must reject the direct shortcut');
  const out: THREE.Vector3[] = [];
  const n = g.findPath(from, to, out);
  assert.ok(n >= 2, `detour survives smoothing (n=${n})`);
  const floor = g.resolvedFloor;
  let prev = from;
  for (let i = 0; i < n; i++) {
    assert.ok(g.project(out[i], new THREE.Vector3()), `wp ${i} blocked`);
    // Execute short capsule links, rather than using a raster walkability oracle.
    const steps = Math.max(1, Math.ceil(prev.distanceTo(out[i]) / 0.5));
    let start = prev;
    for (let j = 1; j <= steps; j++) {
      const end = prev.clone().lerp(out[i], j / steps);
      assert.ok(g.canAttach(start, end), `segment ${i} cuts a corner`);
      start = end;
    }
    prev = out[i];
  }

  const ai = fixtureAi(g);
  const first = createPathCompletion(),
    second = createPathCompletion();
  const savedRoute: THREE.Vector3[] = [];
  const success = ai.requestPath(from, to.clone().setY(0.1), savedRoute, first);
  assert.equal(success.outcome, 'success');
  assert.ok(Math.abs(floor) < 0.1, 'flat fixture resolves to its ground surface');
  assert.equal(first.resolvedFloor, floor, 'resolved floor is the surface, not the request height');
  assert(first.startSurface && first.goalSurface);
  const invalid = ai.requestPath(from, to.clone().setY(2), [], second);
  assert.equal(invalid.outcome, 'invalid');
  assert.equal(second.count, 0);
  assert.ok(Number.isNaN(second.resolvedFloor));
  assert.equal(success.outcome, 'success', 'a second caller cannot overwrite the first result');
  const saved = { ...first },
    savedPoints = savedRoute.map((p): THREE.Vector3 => p.clone());
  assert.deepEqual(ai.requestPath(from, to, savedRoute, first), {
    outcome: 'deferred',
    reason: 'frame-budget',
  });
  assert.deepEqual(first, saved);
  assert.deepEqual(savedRoute, savedPoints);
  assert.equal(ai.stats.pathsDeferred, 1);

  const worker = new AttachmentQueries(g, {
    workerFactory: (): NativeWorker => new NativeWorker(),
  });
  g.worker = worker;
  try {
    await worker.start();
    ai._pathBudget = 2;
    // At the edge of the walkable floor, attachment needs a worker proof.
    const start = new THREE.Vector3(-8.8, 0, 0);
    const ask = (): PathResult => ai.requestPath(start, to, savedRoute, first);
    assert.deepEqual(ask(), { outcome: 'deferred', reason: 'attachment-pending' });
    start.x += 0.001;
    assert.deepEqual(ask(), { outcome: 'deferred', reason: 'attachment-superseded' });
    assert.deepEqual(first, saved);
    assert.deepEqual(savedRoute, savedPoints);
    assert.equal(ai._pathBudget, 2, 'neither worker deferral spends a solve slot');
    const deadline = performance.now() + 5_000;
    let result = ask();
    while (result.outcome === 'deferred') {
      assert.equal(result.reason, 'attachment-pending');
      assert(performance.now() < deadline, 'replacement route resolves through the worker');
      await Bun.sleep(1);
      result = ask();
    }
    assert.equal(result.outcome, 'success');
    assert.equal(ai._pathBudget, 1);
  } finally {
    g.dispose();
  }
}

/* 6. cover reservations on dispose / reset */
{
  const cover = new CoverMap(null, phys);
  cover.points = [
    coverPoint({ x: 0, y: 0, z: 0, dx: 0, dz: 1, high: true, claimed: 7 }),
    coverPoint({ x: 4, y: 0, z: 0, dx: 1, dz: 0, high: false, claimed: 8 }),
  ];
  deadAgent(7, cover).dispose();
  assert.equal(cover.points[0].claimed, -1);
  assert.equal(cover.points[1].claimed, 8);

  const ai = makeAi(null);
  ai.cover = cover;
  ai.agents = [deadAgent(8, cover)];
  ai.resetForNewGame();
  assert.ok(cover.points.every((p): boolean => p.claimed === -1));
  ai.resetForNewGame();
  assert.ok(cover.points.every((p): boolean => p.claimed === -1));
}

/* 7. flush fallback when the throw cannot execute */
{
  const sq = new Squad(rng);
  sq.ai = fixtureAi();
  const a = stubAgent({
    lastKnown: new THREE.Vector3(0, 0, 15),
    lastKnownAge: 0.2,
    squad: sq,
    grenade: { held: true, cooldown: 0 },
  });
  let thrown = 0;
  a.grenade.unsafe = (): boolean => true;
  a.grenade.launch = (): void => {
    thrown++;
  };
  sq.add(a);
  sq.wantFlush = true;
  sq.planted = true;
  sq.plantAge = 0.4;
  sq.hasContact = true;
  sq.contactAge = 0;
  sq.contact.set(0, 0, 15);
  for (let i = 0; i < 8; i++) {
    a.grenade.cooldown = 0;
    a.combat.update(0.05);
  }
  assert.equal(thrown, 0);
  sq._updateIntent();
  assert.equal(sq.intent, INTENT.WRAP, 'unsafe flush hands off to wrap');

  const g = stubAgent({
    lastKnown: new THREE.Vector3(0, 0, 15),
    lastKnownAge: 0.2,
    grenade: { held: true, cooldown: 0 },
  });
  let didThrow = 0;
  g.grenade.unsafe = (): boolean => false;
  g.grenade.launch = (): void => {
    didThrow++;
    g.grenade.held = false;
  };
  const sq2 = new Squad(rng);
  sq2.ai = fixtureAi();
  sq2.wantFlush = true;
  g.squad = sq2;
  sq2.add(g);
  g.combat.update(0.05);
  assert.equal(didThrow, 1, 'a clear throw still executes');
}

// Suppression must not freeze a soldier three metres short of assigned cover.
{
  const a = stubAgent({
    state: STATE.SUPPRESSED,
    suppression: 1.3,
    scale: 1,
    cover: coverPoint({ x: 3, y: 0, z: 0, high: false }),
    travel: { repathTimer: 0 },
  });
  a.travel.goTo = function (p): true {
    this.moveTarget.copy(p);
    this.hasMoveTarget = true;
    return true;
  };
  a.think(0.1);
  assert.equal(a.state, STATE.SUPPRESSED);
  assert.ok(a.desiredSpeed > 0);
  assert.equal(a.crouch, false);
  assert.equal(a.wantFire, true, 'retain defensive fire on the route to shelter');
  assert.ok(a.travel.moveTarget.distanceTo(a.coverPos) < 1e-8);
  a.position.copy(a.coverPos);
  a.think(0.1);
  assert.equal(a.desiredSpeed, 0, 'only stop after reaching protected cover');
  assert.equal(a.crouch, true);
  assert.equal(a.wantFire, false, 'duck only when physically protected');
  assert.ok(a.ai.cover);
  a.ai.cover.protects = (): boolean => false;
  a.think(0.1);
  assert.equal(a.cover, null, 'elevated exposure invalidates the cover claim');
  assert.equal(a.state, STATE.COMBAT);
  assert.equal(a.wantFire, true, 'lost protection restores defensive fire');
}

console.log('ok  smoke-ai-combat');
