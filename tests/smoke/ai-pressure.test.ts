import { test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import type { AiState } from '../../src/ai/agent-state.ts';
import type { Agent } from '../../src/ai/agent.ts';
import type { BakedCoverPoint } from '../../src/ai/nav-format.ts';
import { CoverMap, SurfaceNav } from '../../src/ai/nav.ts';
import { PATH_DEFERRED, type PathResult } from '../../src/ai/path-result.ts';
import { Squad } from '../../src/ai/squad.ts';
import { TACTICS } from '../../src/ai/tuning.ts';
import type { EngineEventMap } from '../../src/core/events.ts';
import { EventBus } from '../../src/core/registry.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import { makeAgent, makeAi } from '../lib/agent-fixture.ts';
import { brainAnimator, brainPhysics, coverPoint } from '../lib/ai-brain-fixture.ts';
import { createTestContext } from '../lib/context.ts';
import { fixture } from '../lib/fixture.ts';
import { addBox } from '../lib/static-world.ts';

function fighter(state: AiState = 'combat'): Agent {
  const ai = makeAi();
  const a = makeAgent({
    ai,
    state,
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

// Hearing can keep evidence fresh, but must not prolong visual acquisition.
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
  assert.ok(a.visualAge > TACTICS.visualMemory);
  assert.ok(a.lastKnownAge < 0.2, 'sound still guides investigation');
  assert.equal(a.canFireAtLastKnown(), false);
  a.phys.lineOfSight = (): boolean => true;
  for (let i = 0; i < 30; i++) a.sense(0.05);
  assert.equal(a.hasTarget, true, 'real reacquisition restores combat');
  assert.equal(a.visualAge, 0);
});

for (const state of ['combat', 'flank', 'retreat'] as const)
  test(`a close threat interrupts ${state} without losing its route`, (): void => {
    const a = fighter(state);
    a.travel.hasMoveTarget = true;
    a.travel.pathLen = 1;
    a.travel.moveTarget.set(20, 0, 0);
    a.think(0.05);
    assert.equal(a.state, state, 'interrupt does not discard the underlying state');
    assert.equal(a.combatAction, 'close-engage');
    assert.equal(a.wantFire, true);
    assert.equal(a.desiredSpeed, 0);
    if (state !== 'combat') assert.equal(a.travel.hasMoveTarget, true, 'route is paused, not lost');
    for (let i = 0; i < 40; i++) a.think(0.05);
    assert.equal(a.wantFire, true, 'visible close threat sustains the fight, including retreat');
    a.targetVisible = false;
    a.visualAge = 2;
    assert.equal(a.combat.engageClose(0.1), false);
    assert.equal(a.combat.engaging, false);
    assert.ok(a.combat.engageCooldown > 0);
  });

for (const reason of ['reload', 'vault', 'suppression', 'muzzle', 'unacquired', 'unseen'])
  test(`${reason} prevents the close-threat interrupt`, (): void => {
    const a = fighter('flank');
    if (reason === 'reload') a.animator.reloadT = 0;
    if (reason === 'vault') a.vault.t = 0.3;
    if (reason === 'suppression') a.suppression = 1.3;
    if (reason === 'muzzle') a.phys.lineOfSight = (): boolean => false;
    if (reason === 'unacquired') a.hasTarget = false;
    if (reason === 'unseen') a.targetVisible = false;
    assert.equal(a.combat.engageClose(0.05), false, reason);
  });

// No late/random suppression extension beyond the common visual-memory gate.
test('suppressive fire ends with the visual-memory gate', (): void => {
  const a = fighter();
  a.targetVisible = false;
  a.lastKnownAge = TACTICS.suppressFireAge + 0.01;
  assert.equal(a.canFireAtLastKnown(), false);
  a.lastKnownAge = 0.2;
  assert.equal(a.canFireAtLastKnown(), true);
  a.lastKnownKind = 'report';
  assert.equal(a.canFireAtLastKnown(), false);
});
// A walkable peek with no firing lane is a failure, not a fallback exposure.
test('a peek without a firing lane is a failed position', (): void => {
  const p = coverPoint({ x: 0, y: 0, z: 0, dx: 0, dz: 1, high: true, claimed: -1 });
  const grid = fixture<SurfaceNav>({
    coverPoints: [p],
    walkingComponents: new Map([[1, 1]]),
    worker: null,
    project(pos, out): number {
      out.copy(pos);
      return 1;
    },
    lineOfWalk: (): boolean => true,
  });
  const phys = brainPhysics(false);
  const cover = new CoverMap(grid, phys),
    out = new THREE.Vector3(),
    threat = new THREE.Vector3(0, 1.5, 12);
  const a = fighter();
  const opts = {
    id: 1,
    squad: [],
    maxTravel: 22,
    eyeHeight: 1.5,
    failed: a.positions.failed,
    now: a.combat.clock,
  };
  assert.equal(cover.peekOffset(p, threat, 1.5, out), null);
  assert.equal(
    cover.pick(out, threat, opts),
    null,
    'protected but blind cover is not a fighting position'
  );
  assert.equal(p.claimed, -1);
  cover.protects = (): boolean => true;
  phys.lineOfSight = (): boolean => true;
  grid.lineOfWalk = (): boolean => false;
  assert.equal(
    cover.pick(out, threat, opts),
    null,
    'clear sight cannot override a blocked exposure walk'
  );
  grid.lineOfWalk = (): boolean => true;
  assert.equal(cover.pick(out, threat, opts), p);
  a.cover = p;
  a.lastKnown.copy(threat);
  a.ai.cover = cover;
  a.combat.rejectCover('peek-muzzle');
  assert.equal(
    cover.pick(out, threat, opts),
    null,
    'do not immediately reclaim a failed firing position'
  );
  opts.now += TACTICS.failedCoverAge + 0.1;
  assert.equal(cover.pick(out, threat, opts), p, 'failure memory is bounded');
  opts.now = 0;
  assert.equal(
    cover.pick(out, threat.clone().add(new THREE.Vector3(5, 0, 0)), opts),
    p,
    'a materially different threat invalidates the old failure'
  );
});

// Travel must not consume the firing window; blocked execution still times out.
test('peek travel does not consume the firing window but still times out', (): void => {
  const a = fighter();
  a.cover = coverPoint({ x: 0, y: 0, z: 0, high: true });
  a.peek.firePos.set(1.9, 0, 0);
  a.peek.active = true;
  a.peek.timer = TACTICS.peekFireTime;
  for (let i = 0; i < 20; i++) {
    a.peek.timer -= 0.1;
    a.peek.update(null, a.lastKnown, 8, 0.1);
  }
  assert.equal(a.peek.active, true);
  assert.ok(Math.abs(a.peek.timer - TACTICS.peekFireTime) < 1e-6);
  for (let i = 0; i < 10 && a.cover; i++) a.peek.update(null, a.lastKnown, 8, 0.1);
  assert.equal(a.cover, null);
  assert.equal(a.combat.coverFailure, 'peek-execution');
});
// A combat label (or suppression) isn't covering fire for someone else's move.
test('only a designated holder counts as covering fire', (): void => {
  const holder = fighter(),
    mover = fighter();
  mover.id = 2;
  const sq = new Squad(holder.ai, holder.rng);
  sq.add(holder);
  sq.add(mover);
  assert.equal(sq.canFlank(mover), false);
  holder.wantFire = true;
  assert.equal(sq.canFlank(mover), true);
  for (const field of ['muzzleBlocked', 'reloading', 'friendlyBlock']) {
    if (field === 'reloading') holder.animator.reloadT = 0;
    else if (field === 'muzzleBlocked') holder.rifle.muzzleBlocked = true;
    else holder.rifle.friendlyBlock = 1;
    assert.equal(sq.canFlank(mover), false, field);
    holder.animator.reloadT = -1;
    holder.rifle.muzzleBlocked = false;
    holder.rifle.friendlyBlock = 0;
  }
  holder.suppression = 1.3;
  assert.equal(sq.canFlank(mover), false);
  holder.suppression = 0;
  sq.holder = holder;
  assert.equal(sq.canFlank(holder), false, 'the designated holder cannot abandon support');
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

// A fresh squad report can start one climb, never grant a personal target.
test('a squad report starts one climb and grants no personal target', (): void => {
  const holder = fighter(),
    climber = fighter();
  climber.id = 2;
  climber.hasTarget = climber.targetVisible = false;
  climber.lastKnownKind = 'report';
  const sq = new Squad(holder.ai, holder.rng);
  sq.add(holder);
  sq.add(climber);
  const point = coverPoint({ x: 8, y: 3.5, z: 12, high: true });
  let picks = 0;
  sq.ai.cover = fixture<CoverMap>({
    pick(_from, _target, opts): BakedCoverPoint {
      picks++;
      assert.equal(opts?.elevated, true);
      return point;
    },
  });
  climber.travel.goTo = function (p): true {
    this.path = [climber.position.clone(), new THREE.Vector3().copy(p)];
    this.pathLen = 2;
    this.moveTarget.copy(p);
    this.hasMoveTarget = true;
    return true;
  };
  holder.wantFire = true;
  sq.holder = holder;
  sq.hasContact = true;
  sq.contact.copy(holder.lastKnown);
  sq.contactAge = 0;
  sq._updateElevation(TACTICS.elevatedCheck);
  assert.equal(sq.elevated, climber);
  assert.equal(climber.hasTarget, false);
  assert.equal(climber.combat.tryElevation(0.1), true);
  assert.equal(climber.combatAction, 'elevated-travel');
  assert.equal(climber.wantFire, false);
  sq._updateElevation(0.1);
  assert.equal(picks, 1, 'one active assignment, no repeated route/cover requests');
  holder.wantFire = false;
  sq._updateElevation(TACTICS.elevatedSupportGrace + 0.1);
  assert.equal(sq.elevated, null, 'unsupported climb is reassessed');
  assert.equal(climber.travel.hasMoveTarget, false);
  assert.equal(climber.combat.coverFailure, 'elevated-reassess');
  holder.wantFire = true;
  sq.contactAge = TACTICS.elevatedContactAge + 1;
  sq._updateElevation(10);
  assert.equal(sq.elevated, null, 'stale contact cannot start a climb');
  sq.contactAge = 0;
  sq._updateElevation(10);
  assert.equal(sq.elevated, climber);
  climber.travel.path[0].set(100, 0, 100);
  assert.equal(climber.combat.tryElevation(0.1), false);
  assert.equal(climber.combat.coverFailure, 'elevated-route-cost');
  assert.equal(climber.cover, null, 'complete but tactically excessive paths are rejected');
});
// Async local samples belong to one frozen intent, but live sight and the
// complete current-foot route are still mandatory before movement.
test('cover samples belong to one intent and still need live sight and route', (): void => {
  const a = fighter(),
    center = new THREE.Vector3(),
    walks: THREE.Vector3[] = [];
  a.position.set(0.02, 0, 0);
  a.reposition.plan = { center, state: a.state, investigate: false };
  a.rifle.blockedByFriend = (): boolean => false;
  a.ai.grid = fixture<SurfaceNav>({
    worker: null,
    components: new Map([[1, 1]]),
    project(p, out): number {
      out.copy(p);
      return 1;
    },
    sampleGround(x, z, y, out): number {
      out.set(x, y, z);
      return 1;
    },
    lineOfWalk(from): true {
      walks.push(from.clone());
      return true;
    },
  });
  let routes = 0;
  a.ai.requestPath = (actor, _dest, completion): PathResult => {
    routes++;
    assert.equal(actor, a);
    return completion;
  };
  a.reposition.finishPlan();
  assert.ok(walks.length > 0 && walks.every((p): boolean => p.equals(center)));
  assert.equal(routes, 1, 'selection cannot bypass a complete live-foot path');
  assert.equal(a.reposition.active, false, 'an unaccepted live route cannot start movement');
  a.reposition.plan = { center, state: a.state, investigate: false };
  a.phys.lineOfSight = (): boolean => false;
  a.positions.pick(a.lastKnown, center);
  assert.equal(a.positions.count, 0, 'static eligibility cannot replace current firing clearance');
});
// Reposition route admission is not arrival at the previous move target.
for (const admitted of [true, false])
  test(`a pending reposition route is not arrival (admitted: ${admitted})`, (): void => {
    const a = fighter(),
      destination = new THREE.Vector3(2, 0, 0);
    a.ai.grid = fixture<SurfaceNav>({
      worker: null,
      project: (): number => 0,
      sampleGround: (): number => 0,
    });
    a.travel.moveTarget.copy(a.position);
    a.reposition.plan = { center: a.position.clone(), state: a.state, investigate: false };
    a.positions.pick = (): void => {
      a.positions.count = 1;
      a.positions.candidates[0].copy(destination);
    };
    a.ai.requestPath = (): PathResult => PATH_DEFERRED.pending;
    a.reposition.finishPlan();
    assert(a.reposition.active && a.travel.pathPending);
    a.combat.clock += TACTICS.firingStepTime * 2;
    assert.equal(
      a.reposition.update(),
      true,
      'pending route is not arrival at the old destination'
    );
    assert(a.reposition.active && a.travel.pathPending, 'deferral cannot cancel the new request');
    assert.equal(a.desiredSpeed, 0, 'do not execute the old route as the new reposition');
    assert(
      !a.positions.failed.some((p): boolean => p.until > a.combat.clock),
      'waiting is not a physical failure'
    );
    a.ai.requestPath = ({ travel: { path: out } }, _dest, completion): PathResult => {
      if (admitted) {
        (out[0] ??= new THREE.Vector3()).copy(a.position);
        (out[1] ??= new THREE.Vector3()).copy(destination);
      }
      completion.outcome = admitted ? 'success' : 'invalid';
      completion.count = admitted ? 2 : 0;
      return completion;
    };
    a.travel.goTo(a.travel.pendingDest);
    assert.equal(a.reposition.update(), admitted);
    if (admitted) {
      assert.equal(
        a.reposition.until,
        a.combat.clock + TACTICS.firingStepTime,
        'execution timeout starts on admission'
      );
      a.position.copy(destination);
      assert.equal(
        a.reposition.update(),
        false,
        'only the accepted destination can report arrival'
      );
    } else {
      assert(
        a.positions.failed.some((p): boolean => p.x === destination.x && p.until > a.combat.clock),
        'reject the requested destination, not the old target'
      );
    }
  });
// A pending search keeps its stored cue geometry; small new sounds must not
// replace every physical query before its response arrives.
test('a pending search keeps its original cue', (): void => {
  const a = fighter('alert'),
    sampled: number[][] = [];
  a.search.origin.set(0, 1.2, 8);
  a.lastKnown.set(0.1, 1.2, 8);
  a.search.pending = true;
  a.ai.grid = fixture<SurfaceNav>({
    worker: null,
    project: (): number => 1,
    components: new Map([[1, 1]]),
    sampleGround(x, z, y): number {
      sampled.push([x, y, z]);
      return 0;
    },
  });
  a.search.buildCandidates();
  assert.deepEqual(
    sampled[0],
    a.search.origin.toArray(),
    'pending search probes the original intent, not the changing cue'
  );
});
