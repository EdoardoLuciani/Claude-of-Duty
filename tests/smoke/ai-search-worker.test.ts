import { test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import type { Agent } from '../../src/ai/agent.ts';
import { AttachmentQueries, NAV_CANCELLED, NAV_PENDING } from '../../src/ai/attachment-queries.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import { makeAgent, makeAi, makeRng } from '../lib/agent-fixture.ts';
import { MovementWorker } from '../lib/attachment-worker-fixture.ts';
import { testNav } from '../lib/test-nav.ts';

test('async search candidates match the synchronous ones without main-thread probes', async (): Promise<void> => {
  const nav = await testNav(),
    oracle = await testNav();
  assert.ok(nav.physics instanceof PhysicsSystem);
  const agent = (): { a: Agent; draws: () => number } => {
    const rng = makeRng();
    let draws = 0;
    const float = rng.float.bind(rng);
    rng.float = (): number => {
      draws++;
      return float.call(rng);
    };
    const physics = nav.physics;
    assert.ok(physics instanceof PhysicsSystem);
    const a = makeAgent({ ai: makeAi(nav), phys: physics, rng });
    a.position.set(-0.5, 0.008, 0.5);
    a.search.origin.copy(a.position).addScalar(0.5);
    a.search.origin.y = 0.008;
    return { a, draws: (): number => draws };
  };
  let checks = 0,
    moves = 0;
  assert.ok(nav._probe);
  const check = nav._checkAttachment.bind(nav),
    move = nav._probe.move.bind(nav._probe);
  nav._checkAttachment = function (...args): boolean {
    checks++;
    return check.apply(this, args);
  };
  nav._probe.move = function (...args): void {
    moves++;
    move.apply(this, args);
  };
  const baseline = agent();
  assert.equal(baseline.a.search.buildCandidates(), undefined);
  const expected = baseline.a.positions.candidates
    .slice(0, baseline.a.positions.count)
    .map((p): THREE.Vector3Tuple => p.toArray());
  assert.equal(checks, 5);
  assert.equal(moves, 10, 'original ready-but-unscoped repro ran ten native moves');
  nav.worker = new AttachmentQueries(nav, {
    workerFactory: (): MovementWorker => new MovementWorker(),
  });
  const worker = nav.worker;
  const respond = (): void => {
    for (const job of worker.jobs.values()) {
      assert.ok(Array.isArray(job.key));
      const [x, y, z, tx, ty, tz, radius, height, steps] = job.key;
      const value = oracle._checkAttachment(
        new THREE.Vector3(x, y, z),
        new THREE.Vector3(tx, ty, tz),
        radius,
        height,
        steps
      );
      worker.receive({ type: 'result', id: job.id, value });
    }
  };
  const complete = (a: Agent): void => {
    for (let tries = 0; tries < 40; tries++) {
      const result = a.search.buildCandidates();
      if (result !== NAV_PENDING && result !== NAV_CANCELLED) return;
      respond();
    }
    assert.fail('search failed to complete within bounded retries');
  };
  try {
    const trial = agent(),
      a = trial.a;
    checks = moves = 0;
    assert.equal(
      a.search.buildCandidates(),
      NAV_PENDING,
      'not ready must not evaluate synchronous eligibility'
    );
    assert.equal(worker.nextId, 0);
    assert.equal(trial.draws(), 0);
    await worker.start();
    assert.equal(a.search.buildCandidates(), NAV_PENDING);
    assert.equal(checks, 0);
    assert.equal(moves, 0);
    assert.equal(worker.nextId, 1);
    assert.equal(
      a.travel.hasMoveTarget || a.travel.pathPending,
      false,
      'partial candidates cannot admit movement'
    );
    const scope = worker.scopes.get(`${a.id}:observation`);
    assert.ok(scope);
    const unsent = scope.unsent,
      used = scope.used;
    assert.equal(a.search.buildCandidates(), NAV_PENDING);
    assert.equal(scope.unsent, unsent);
    assert.equal(scope.used, used, 'retry scratch is reused');
    assert.equal(worker.nextId, 1, 'retry deduplicates the exact proof');
    respond();
    assert.equal(complete(a), undefined);
    assert.deepEqual(
      a.positions.candidates
        .slice(0, a.positions.count)
        .map((p): THREE.Vector3Tuple => p.toArray()),
      expected,
      'completed worker candidates equal synchronous native candidates'
    );
    assert.equal(trial.draws(), baseline.draws(), 'lazy geometry preserves seeded draw count');
    assert.equal(trial.a.rng.float(), baseline.a.rng.float(), 'next seeded draw also matches');
    assert.equal(checks, 0);
    assert.equal(moves, 0, 'oracle replay uses separate scratch, never gameplay main-thread motor');

    // A seeded ring point at the baked floor edge needs a nonzero attachment.
    // Delaying it must not change the draws used to construct that intent.
    const edge = agent().a;
    let edgeDraws = 0;
    edge.search.origin.set(9.7, 0.008, 9.7);
    edge.rng.float = (): number => (++edgeDraws % 2 ? 0.125 : (5.2 / 7 - 0.45) / 0.55);
    assert.equal(edge.search.buildCandidates(), NAV_PENDING);
    const draws = edgeDraws,
      geometry = [...edge.search.geometry];
    assert(draws > 0);
    for (let i = 0; i < 5; i++) assert.equal(edge.search.buildCandidates(), NAV_PENDING);
    assert.equal(edgeDraws, draws);
    assert.deepEqual([...edge.search.geometry], geometry, 'pending retries do not reroll geometry');
    complete(edge);
    assert.equal(edgeDraws, 24, 'duplicate candidates retain the original twelve-trial bound');
    assert.equal(checks, 0);
    assert.equal(moves, 0);

    worker.clear();
    const rebuilt = agent().a;
    rebuilt.lastKnown.copy(rebuilt.search.origin);
    rebuilt.travel.goTo = (): never =>
      assert.fail('pending candidate construction admitted a route');
    rebuilt.search.rebuild();
    assert.equal(
      rebuilt.search.pending,
      true,
      'search entry retains pending instead of using partial candidates'
    );
    rebuilt.search.clear();
    assert.equal(worker.jobs.size, 0, 'abandoned candidate intent cancels queued work');

    // Inaccessible evidence must scan observation points in the same scope, not
    // nest another run or invent a current-foot fallback while probes are pending.
    const elevated = agent().a;
    elevated.search.origin.y = 4;
    assert.equal(elevated.search.buildCandidates(), NAV_PENDING);
    assert.equal(elevated.search.observing, true);
    assert.equal(
      elevated.travel.hasMoveTarget,
      false,
      'pending observation output cannot admit a fallback move'
    );
    complete(elevated);
    assert(elevated.positions.count > 0);
    assert.equal(elevated.travel.hasMoveTarget, false);
    worker.failure(new Error('search transport failure'));
    assert.throws(
      (): void | typeof NAV_PENDING | typeof NAV_CANCELLED => elevated.search.buildCandidates(),
      /search transport failure/
    );
    assert.equal(checks, 0, 'worker failure never falls back to synchronous eligibility');
  } finally {
    nav.dispose();
    oracle.dispose();
  }
});
