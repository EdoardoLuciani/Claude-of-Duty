import assert from 'node:assert/strict';

import { init } from '@recast-navigation/core';
import type { Vector3Like } from 'three';
import { Vector3 } from 'three';

import type { Agent } from '../../src/ai/agent.ts';
import { AttachmentQueries } from '../../src/ai/attachment-queries.ts';
import { LADDER } from '../../src/ai/ladder.ts';
import type { NavCache, NavRoute } from '../../src/ai/nav.ts';
import { NAV_CANCELLED, NAV_PENDING, SurfaceNav } from '../../src/ai/nav.ts';
import { packNav, validateNativeNav, validateNav } from '../../tools/lib/nav-format.ts';
import { makeAgent, makeAi } from '../lib/agent-fixture.ts';
import { mutableLadder } from '../lib/ai-movement-fixture.ts';
import { NativeWorker } from '../lib/attachment-worker-fixture.ts';
import { ladderProfiles } from '../lib/ladder-fixture.ts';
import { loadMap } from '../lib/nav240/fixtures.ts';

// Browser transport only: all route proofs use the production module worker.
const f = await loadMap();
assert(f.meta.volumes);
const descriptors = f.ladders;
assert(f.meta.navigation);
const expected = { sha256: f.meta.navigation.sha256, ladders: descriptors };
await init();
const bake = validateNav(f.surfaceRaw, expected);
assert.equal(descriptors.length, 6);
assert.deepEqual(
  bake.meta.ladders,
  descriptors,
  'full precision authored coordinates survive encoding'
);
const nav = await SurfaceNav.load(f.surfaceRaw, f.physics);
assert.equal(nav.ladderLinks.size, 6);
for (const [ref, { lowerRef, upperRef }] of nav.ladderLinks) {
  assert.equal(nav.walkingComponents.has(ref), false);
  assert(nav.components.has(ref));
  assert.equal(nav.components.get(ref), nav.components.get(lowerRef));
  assert.equal(nav.components.get(ref), nav.components.get(upperRef));
}
assert.equal(
  new Set(nav.walkingComponents.values()).size - new Set(nav.components.values()).size,
  descriptors.length,
  'each authored ladder merges two walking islands'
);
const v = (p: Vector3Like): Vector3 => new Vector3().copy(p);
for (const d of descriptors) {
  const before = [v({ x: 123, y: 456, z: 789 })],
    snapshot = JSON.stringify(before);
  assert.equal(
    nav.findPath(v(d.points[0]), v(d.points[3]), before),
    0,
    'old Vector3[] API cannot consume a ladder'
  );
  assert.equal(JSON.stringify(before), snapshot);
  assert.equal(
    nav.lineOfWalk(v(d.points[0]), v(d.points[3])),
    false,
    'linked components are not a walking shortcut'
  );
  assert.equal(nav.canVault(v(d.points[0]), v(d.points[3]), v(d.points[3])), false);
  const out = { points: before, ladderSteps: [] };
  assert.equal(
    nav.findRoute(v(d.points[0]), v(d.points[3]), out),
    0,
    'no synchronous full ladder oracle fallback'
  );
  assert.equal(JSON.stringify(before), snapshot);
}
assert(nav._probe);
const originalFoot = nav._probe.move.bind(nav._probe),
  originalOracle = nav._checkAttachment.bind(nav);
let immediateMoves = 0;
nav._probe.move = function (...args): number {
  immediateMoves++;
  return originalFoot.apply(this, args);
};
nav._checkAttachment = (): never => assert.fail('route proof executed a full main-thread oracle');
const service = (nav.worker = new AttachmentQueries(nav, {
  profile: true,
  workerFactory: (): NativeWorker => new NativeWorker(),
}));
const profiles = ladderProfiles();
let proofCount = 0;
const nativeSolve = nav.query.findPath.bind(nav.query);
let graphSolves = 0;
nav.query.findPath = (...args): ReturnType<SurfaceNav['query']['findPath']> => {
  graphSolves++;
  return nativeSolve(...args);
};
let actor = 0;
try {
  await service.start();
  for (const d of descriptors)
    for (const direction of ['up', 'down'])
      for (const profile of profiles) {
        const from = v(d.points[direction === 'up' ? 0 : 3]).addScaledVector(v(d.normal), 0.2);
        const to = v(d.points[direction === 'up' ? 3 : 0]).addScaledVector(v(d.normal), 0.2);
        const out: NavRoute = {
          points: [new Vector3(123, 456, 789)],
          ladderSteps: [{ entryIndex: 0, exitIndex: 0, ladderId: 999, direction: 'up' }],
        };
        const snapshot = JSON.stringify(out),
          oldPoint = out.points[0],
          id = ++actor;
        const cache = (): NavCache => ({
          nav: null,
          version: 0,
          position: new Vector3(),
          point: new Vector3(),
          ref: 0,
          ...profile,
        });
        const owner = { navStart: cache(), navGoal: cache() };
        const deadline = performance.now() + 10000;
        let result,
          pending = 0;
        do {
          immediateMoves = 0;
          graphSolves = 0;
          const counted = nav.stats.queries;
          result = service.run(
            id,
            'route',
            (): number => nav.findRoute(from, to, out, owner),
            from
          );
          assert.ok(graphSolves <= 1, 'no second graph planner for ladder legs');
          assert.equal(
            nav.stats.queries,
            counted + (result === NAV_PENDING ? 0 : 1),
            'pending does not spend a completed solve'
          );
          assert.ok(immediateMoves <= 1, 'at most existing one-move live-origin prefix');
          assert.notEqual(result, NAV_CANCELLED);
          if (result === NAV_PENDING) {
            pending++;
            assert.equal(JSON.stringify(out), snapshot, 'pending never mutates old points/steps');
            assert.equal(out.points[0], oldPoint);
            assert.ok(performance.now() < deadline, 'finite worker route drain');
            await new Promise((resolve): NodeJS.Timeout => setTimeout(resolve, 1));
          }
        } while (result === NAV_PENDING);
        assert.equal(typeof result, 'number');
        assert(typeof result === 'number');
        assert.ok(result > 0, `${d.id}/${direction}/${profile.radius}: ${nav.lastReason}`);
        assert.ok(pending > 0, 'actual worker route admission');
        assert.equal(out.ladderSteps.length, 1);
        const step = out.ladderSteps[0];
        assert.equal(step.ladderId, d.id);
        assert.equal(step.direction, direction);
        assert.equal(step.exitIndex, step.entryIndex + 1);
        assert.deepEqual(out.points[step.entryIndex], v(d.points[direction === 'up' ? 0 : 3]));
        assert.deepEqual(out.points[step.exitIndex], v(d.points[direction === 'up' ? 3 : 0]));
        assert.deepEqual(
          out.points[result - 1],
          to,
          'complete route retains actual requested goal'
        );
        assert.notDeepEqual(
          from,
          out.points[step.entryIndex],
          'walking approach precedes traversal'
        );
        assert.notDeepEqual(
          to,
          out.points[step.exitIndex],
          'walking continuation follows traversal'
        );
        proofCount++;
      }
  const queries = service.samples.filter(
    (s): boolean =>
      !!(s.type === 'query' && s.key && !Array.isArray(s.key) && s.key.kind === 'ladder')
  );
  assert.equal(
    queries.length,
    48,
    'one independently directed full-budget ladder proof per route/profile'
  );
  for (const sample of queries) {
    assert(sample.type === 'query' && sample.key && !Array.isArray(sample.key));
    const key = sample.key;
    assert.deepEqual(key.descriptor, descriptors[key.descriptor.id - 1]);
    assert.deepEqual(key.cursor, { segment: 0, distance: 0, pendingTime: 0, moves: 0 });
  }
  // A completed negative physical answer preserves the previously owned route,
  // just as pending does. This is a publication control, not a physical witness.
  const owned: NavRoute = {
    points: [new Vector3(7, 8, 9)],
    ladderSteps: [{ ladderId: 99, direction: 'down', entryIndex: 0, exitIndex: 0 }],
  };
  const snapshot = JSON.stringify(owned),
    check = service.checkLadder.bind(service);
  service.checkLadder = (): false => false;
  assert.equal(
    service.run(++actor, 'route', (): number =>
      nav.findRoute(v(descriptors[0].points[0]), v(descriptors[0].points[3]), owned)
    ),
    0
  );
  assert.equal(JSON.stringify(owned), snapshot);
  service.checkLadder = check;
  // E4's lower island remains disconnected from the street even after its link.
  const e4 = descriptors[5],
    street = new Vector3().fromArray(f.meta.spawns[0].position),
    out = { points: [], ladderSteps: [] };
  actor++;
  let result,
    attempts = 0;
  do {
    result = service.run(
      actor,
      'route',
      (): number => nav.findRoute(street, v(e4.points[3]), out),
      street
    );
    if (result === NAV_PENDING)
      await new Promise((resolve): NodeJS.Timeout => setTimeout(resolve, 1));
    assert.ok(attempts++ < 10000);
  } while (result === NAV_PENDING);
  assert.equal(result, 0);
  assert.equal(nav.lastReason, 'disconnected');
  assert.deepEqual(out, { points: [], ladderSteps: [] });
  // Real agents traverse real routes: claim, shaft, landing and release.
  // Landing records a safe position with the existing main-thread attachment check.
  nav._checkAttachment = originalOracle;
  const d = descriptors[4],
    n = v(d.normal),
    side = new Vector3(n.z, 0, -n.x),
    at = (p: Vector3Like, out: number, across = 0): Vector3 =>
      v(p).addScaledVector(n, out).addScaledVector(side, across);
  const foot = d.points[0].y,
    top = d.points[3].y,
    onShaft = (a: Agent): boolean => a.position.y > foot + 0.2 && a.position.y < top - 0.2;
  const ai = makeAi(nav);
  const climber = (from: Vector3): Agent => {
    const a = makeAgent({ ai, phys: f.physics, position: from, id: ++actor });
    a.controller = f.physics.createCharacter({
      position: a.position,
      radius: a.radius,
      height: a.height,
    });
    ai.agents.push(a);
    return a;
  };
  let frame = 0;
  const drive = async (until: () => boolean, each?: () => void): Promise<void> => {
    for (const end = frame + 2000; !until(); frame++) {
      assert.ok(frame < end, 'bounded traversal');
      service.update(frame, new Set(ai.agents.map((a): number => a.id)));
      ai._pathBudget = 2;
      for (const a of ai.agents) {
        if (!a.alive) continue;
        if (a.travel.pathPending) a.travel.goTo(a.travel.pendingDest);
        a.desiredSpeed = 2;
        a.locomotion.update(1 / 60);
      }
      each?.();
      if (service.stats.pending)
        await new Promise((resolve): NodeJS.Timeout => setTimeout(resolve, 1));
    }
  };
  const arrived = (a: Agent, goal: Vector3): boolean =>
    !a.climb.live &&
    !a.travel.pathPending &&
    !a.travel.hasMoveTarget &&
    a.position.distanceTo(goal) < 0.5;

  // One climb holds the shaft for its whole length, lands and releases.
  const goal = at(d.points[3], 3),
    first = climber(at(d.points[0], 2));
  first.travel.goTo(goal);
  let climbed = false;
  await drive(
    (): boolean => arrived(first, goal),
    (): void => {
      if (!onShaft(first)) return;
      climbed = true;
      assert.equal(ai.ladderClaims.get(d.id), first, 'the shaft is never climbed unclaimed');
      assert.ok(first.animator.climbing, 'climb pose while on the shaft');
    }
  );
  assert.ok(climbed);
  assert.ok(first.position.y > top - 0.1, 'landed on the upper floor');
  assert.equal(ai.ladderClaims.size, 0, 'landing releases the claim');
  assert.equal(first.animator.climbing, false);

  // A route change while climbing waits for the landing, then replaces the goal.
  const descend = climber(at(d.points[3], 2, -1.5)),
    below = at(d.points[0], 2, -1);
  descend.travel.goTo(below);
  await drive((): boolean => onShaft(descend));
  const solved = nav.stats.queries,
    retarget = at(d.points[0], 3, 1);
  assert.equal(descend.travel.goTo(retarget), false, 'no route request from the shaft');
  assert.equal(descend.travel.pathPending, false);
  assert.equal(nav.stats.queries, solved);
  await drive((): boolean => arrived(descend, retarget));
  assert.equal(ai.ladderClaims.size, 0);

  // A replaced navigator freezes the climb; the original one resumes it from the shaft.
  const resumed = climber(at(d.points[0], 2, -1));
  resumed.travel.goTo(goal);
  await drive((): boolean => onShaft(resumed));
  const frozen = resumed.position.clone(),
    travel = resumed.animator.climbTravel;
  ai.grid = null;
  for (let i = 0; i < 30; i++) resumed.locomotion.update(1 / 60);
  assert.ok(resumed.position.equals(frozen), 'no shaft motion without its navigator');
  assert.equal(resumed.animator.climbTravel, travel);
  assert.equal(ai.ladderClaims.get(d.id), resumed, 'a frozen climber keeps the shaft');
  ai.grid = nav;
  await drive((): boolean => arrived(resumed, goal));
  assert.equal(ai.ladderClaims.size, 0);

  // A queued arrival holds clear of an owned shaft and climbs once the owner has landed.
  const ownerGoal = at(d.points[3], 2),
    queuedGoal = at(d.points[3], 3, -1),
    owner = climber(at(d.points[0], 2));
  owner.travel.goTo(ownerGoal);
  await drive((): boolean => onShaft(owner));
  const queued = climber(at(d.points[0], 2, 1.5));
  queued.travel.goTo(queuedGoal);
  let waited = false,
    handedOver = false;
  await drive(
    (): boolean => arrived(owner, ownerGoal) && arrived(queued, queuedGoal),
    (): void => {
      const claim = ai.ladderClaims.get(d.id);
      if (claim === owner && ai.ladderBusy(owner, d)) waited = true;
      if (claim === queued && !handedOver) {
        assert.ok(waited, 'the next climber queued while the owner still held the shaft');
        handedOver = true;
        assert.ok(owner.position.y > top - 0.1, 'the owner landed before the handover');
      }
      if (!handedOver) assert.equal(onShaft(queued), false, 'a queued actor never climbs');
      if (onShaft(queued)) assert.equal(claim, queued);
    }
  );
  assert.ok(handedOver);
  assert.equal(ai.ladderClaims.size, 0);

  // Death mid-climb frees the shaft.
  const fallen = climber(at(d.points[3], 2, -1.5));
  fallen.travel.goTo(below);
  await drive((): boolean => onShaft(fallen));
  fallen.die(fallen.position.clone(), null);
  assert.equal(fallen.climb.live, null);
  assert.equal(ai.ladderClaims.size, 0, 'death releases the shaft');
  assert.equal(fallen.animator.climbing, false);
  for (const a of ai.agents) a.dispose();
} finally {
  nav._probe.move = originalFoot;
  nav._checkAttachment = originalOracle;
  nav.dispose();
}

// A sub-float32 descriptor change still fails exact authored binding, even
// though Detour cannot distinguish the new endpoint from the original.
const shifted = { ...structuredClone(bake.meta), ladders: bake.meta.ladders.map(mutableLadder) };
const ladder = shifted.ladders[0];
ladder.points[1].x += 1e-10;
ladder.points[2].x = ladder.points[1].x;
ladder.points[0].x = ladder.points[1].x + ladder.normal.x * LADDER.lowerOffset;
ladder.points[3].x = ladder.points[2].x + ladder.normal.x * LADDER.upperOffset;
assert.throws(
  (): unknown =>
    validateNav(packNav(shifted, bake.nav, bake.componentRecords, bake.points), {
      ladders: descriptors,
    }),
  /authored ladder binding/
);
// Simulate missing/wrong-floor imported attachment, including reverse links.
// Only the native link under test is corrupted; normal load above used real import.
const broken = await SurfaceNav.load(f.surfaceRaw, f.physics);
const entry = broken.ladderLinks.entries().next().value;
assert(entry);
const [first, binding] = entry;
const native = broken.mesh.getTileAndPolyByRef(first),
  firstLink = native.tile.links(native.poly.firstLink());
const original = firstLink.ref();
for (const ref of [0, firstLink.edge() === 0 ? binding.upperRef : binding.lowerRef]) {
  firstLink.raw.set_ref(ref);
  assert.throws(
    (): unknown => validateNativeNav(broken.mesh, bake.walkingComponents, descriptors),
    /ladder/
  );
}
firstLink.raw.set_ref(original);
const ground = broken.mesh.getTileAndPolyByRef(binding.lowerRef);
for (let l = ground.poly.firstLink(); l !== 0xffffffff; l = ground.tile.links(l).next()) {
  const link = ground.tile.links(l);
  if (link.ref() === first) {
    link.raw.set_ref(0);
    assert.throws(
      (): unknown => validateNativeNav(broken.mesh, bake.walkingComponents, descriptors),
      /reverse ladder/
    );
    link.raw.set_ref(first);
    break;
  }
}
broken.dispose();
console.log(
  `ok  ladder nav: ${proofCount} complete real-worker routes, agent claim/handover/landing/interruption, exact descriptors, walking-only compatibility, native link corruption`
);
