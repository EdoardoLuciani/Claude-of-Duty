import assert from 'node:assert/strict';
import { mock } from 'node:test';

import * as THREE from 'three';

import { querySnapshot, restoreSnapshot } from '#query-snapshot';

import { AttachmentQueries, NAV_CANCELLED, NAV_PENDING } from '../../src/ai/attachment-queries.ts';
import type { AttachmentOracle } from '../../src/ai/attachment-types.ts';
import { canStand, checkAttachment } from '../../src/ai/attachment.ts';
import type { BakedCoverPoint } from '../../src/ai/nav-format.ts';
import type { NavCache } from '../../src/ai/nav.ts';
import { CoverMap, SurfaceNav } from '../../src/ai/nav.ts';
import { StaticWorld } from '../../src/physics/bvh.ts';
import { CharacterController } from '../../src/physics/character.ts';
import type { PhysicsSystem } from '../../src/physics/index.ts';
import { LAYER, MASK } from '../../src/physics/surfaces.ts';
import { MovementWorker } from '../lib/ai-movement-fixture.ts';
import { fixture } from '../lib/fixture.ts';
import { addTriangles, FLOOR } from '../lib/static-world.ts';

const world = new StaticWorld(),
  controller = new CharacterController(world);
const nav = fixture<SurfaceNav>({
  physics: fixture<PhysicsSystem>({
    staticWorld: world,
    gravity: -20,
    MASK: { ...MASK, CHARACTER: 259 },
  }),
  _probe: controller,
  repeatState: true,
});
const worker = new MovementWorker();
const service = new AttachmentQueries(nav, { workerFactory: (): MovementWorker => worker });
await service.start();
assert(service.ready);
const a = new THREE.Vector3(),
  b = new THREE.Vector3(1, 0, 0);
const run = (
  to = b,
  radius = 0.36,
  height = 1.8,
  steps = 80
): boolean | typeof NAV_PENDING | typeof NAV_CANCELLED =>
  service.run(1, 'path', (): boolean => service.request(a, to, radius, height, steps));
const result = (id: number, value: boolean): void =>
  service.receive({ type: 'result', id, value, ms: 1, moves: 80 });
assert.equal(run(), NAV_PENDING, 'unknown is pending, never an unreachable path');
assert.equal(run(), NAV_PENDING);
assert.equal(service.jobs.size, 1, 'one in-flight proof per exact key');
const id = [...service.jobs.keys()][0];
result(id, false);
assert.equal(run(), false, 'only a completed native false may publish failure');
assert.equal(service.jobs.size, 0);
assert.equal(service.samples.length, 0, 'detailed recording is opt-in; counters still advance');
assert.equal(service.stats.completed, 1);
assert.equal(service.stats.decisions, 1);
service.collectSamples = true;
const recordedTarget = new THREE.Vector3(2, 0, 0);
assert.equal(run(recordedTarget), NAV_PENDING);
result([...service.jobs.keys()][0], true);
assert.equal(run(recordedTarget), true);
assert.deepEqual(
  service.samples.map((s): string => s.type),
  ['query', 'decision'],
  'profiling keeps query and admission samples'
);
assert.equal(
  service.samples[0].type === 'query' ? service.samples[0].key : undefined,
  undefined,
  'collecting samples alone does not enable detailed worker instrumentation'
);
assert.equal(
  new AttachmentQueries(nav, { profile: true }).collectSamples,
  true,
  'worker profiling enables collection'
);
assert.equal(run(new THREE.Vector3(1 + 1e-12, 0, 0)), NAV_PENDING, 'no coordinate quantization');
assert.equal(run(b, 0.37), NAV_PENDING);
assert.equal(run(b, 0.36, 1.9), NAV_PENDING);
assert.equal(run(b, 0.36, 1.8, 81), NAV_PENDING);
assert.equal(
  service.run(1, 'path', (): boolean => service.request(b, a, 0.36, 1.8, 80)),
  NAV_PENDING,
  'ordered endpoints'
);
// Superseding a live origin is not physical failure and must not publish claims.
const origin = new THREE.Vector3(0.7, 0, 0),
  destination = new THREE.Vector3(15, 0, 0);
const moving = (): boolean | typeof NAV_PENDING | typeof NAV_CANCELLED =>
  service.run(
    1,
    'moving',
    (): boolean => service.request(origin, destination, 0.36, 1.8, 80),
    origin
  );
assert.equal(moving(), NAV_PENDING);
const movingId = [...service.jobs.keys()].at(-1);
origin.x += 0.01;
assert.equal(
  service.run(
    1,
    'moving',
    (): never => {
      throw new Error('superseded plan ran');
    },
    origin
  ),
  NAV_CANCELLED
);
assert.equal(service.stats.superseded, 1);
assert(movingId !== undefined);
assert.ok(!service.jobs.has(movingId));
assert.equal(moving(), NAV_PENDING, 'a later intent can retry the new exact origin');
service.cancel('1:moving');
const old = [...service.jobs.keys()];
world.version++;
assert.equal(run(), NAV_PENDING, 'revision is checked at use, not only at frame start');
await service.start();
for (const id of old) result(id, true);
assert.equal(service.jobs.size, 0);
assert.equal(run(), NAV_PENDING, 'late old-generation responses cannot populate proofs');
result([...service.jobs.keys()][0], true);
assert.equal(run(), true);
world.dirty = true;
assert.equal(run(), NAV_PENDING);
world.dirty = false;
service.clear();
assert.equal(run(), NAV_PENDING);
service.update(1, new Set());
assert.equal(service.jobs.size, 0, 'dead actors cancel work');
assert(worker.messages.some((m): boolean => m.type === 'cancel'));
// Queue and proof caches remain bounded per generation.
service.clear();
service.run(1, 'limits', (): void => {
  for (let i = 0; i < 300; i++)
    service.request(new THREE.Vector3(i * 1e-4, 0, 0), b, 0.36, 1.8, 80);
});
assert.equal(service.jobs.size, 256);
assert.equal(service.stats.maxPending, 256);
service.clear();
for (let i = 0; i < 600; i++) service.remember(`bounded-${i}`, true);
assert.equal(service.proofs.size, 512);
assert.equal(service.proofs.has('bounded-0'), false);
await service.start();
assert.equal(service.proofs.size, 0, 'cache bound is per generation');
assert.throws(
  (): unknown =>
    service.run(1, 'throw', (): never => {
      service.request(a, b, 0.36, 1.8, 80);
      throw new Error('original');
    }),
  /original/
);
assert.equal(service.current, null);
assert.equal(service.jobs.size, 0, 'failed attempt releases unsent jobs');

// Retry pruning and whole-scope cancellation share removal, not proof admission.
const pruningWorker = new MovementWorker();
const pruning = new AttachmentQueries(nav, { workerFactory: (): MovementWorker => pruningWorker });
await pruning.start();
const targets = [10, 11, 12, 13, 14].map((x): THREE.Vector3 => new THREE.Vector3(x, 0, 0));
const ask = (index: number): boolean => pruning.request(a, targets[index], 0.36, 1.8, 80);
assert.equal(
  pruning.run(7, 'path', (): void => {
    ask(0);
    ask(1);
    ask(2);
  }),
  NAV_PENDING
);
assert.equal(
  pruning.run(8, 'path', (): boolean => ask(3)),
  NAV_PENDING
);
const [firstId, keptId, thirdId, otherId] = pruning.jobs.keys();
const scope = pruning.scopes.get('7:path');
assert(scope);
const messages = pruningWorker.messages;
const beforePruning = messages.length;
assert.equal(
  pruning.run(7, 'path', (): void => {
    ask(1);
    ask(4);
  }),
  NAV_PENDING
);
const newId = [...pruning.jobs.keys()].at(-1);
assert(newId !== undefined);
assert.deepEqual([...pruning.jobs.keys()], [keptId, otherId, newId]);
assert.deepEqual(
  Array.from(scope.proofs.values(), (proof): number => proof.id),
  [keptId, newId]
);
assert.deepEqual(
  messages.slice(beforePruning).map((message): string => message.type),
  ['cancel', 'queries']
);
const cancellation = messages[beforePruning];
assert(cancellation.type === 'cancel');
assert.deepEqual(cancellation.ids, [firstId, thirdId], 'cancel in submission order');
assert.equal(pruning.stats.cancelled, 2);
assert.equal(pruning.stats.pending, 3);
pruning.receive({ type: 'result', id: keptId, value: true, ms: 0, moves: 0 });
const proofCount = pruning.proofs.size;
pruning.cancel('7:path');
assert.deepEqual(messages.at(-1), { type: 'cancel', ids: [newId] });
assert.deepEqual([...pruning.jobs.keys()], [otherId], 'unrelated actor work survives');
assert.equal(pruning.scopes.has('7:path'), false);
assert.equal(pruning.stats.cancelled, 3);
assert.equal(pruning.stats.pending, 1);
assert.equal(pruning.proofs.size, proofCount, 'scope cancellation retains completed static proofs');
pruning.receive({ type: 'result', id: newId, value: true, ms: 0, moves: 0 });
assert.equal(pruning.proofs.size, proofCount, 'cancelled results cannot enter the proof cache');
assert.equal(pruning.stats.stale, 1);
pruning.dispose();
assert.equal(pruning.stats.pending, 0);

// A ready lower-ranked candidate cannot leapfrog an unresolved better one,
// and a pending attempt cannot release or acquire live cover claims.
const points = [0, 2].map((x): BakedCoverPoint => ({
  x,
  y: 0,
  z: 0,
  dx: 0,
  dz: 1,
  dist: 1,
  high: false,
  surface: 1,
  claimed: -1,
}));
const grid = fixture<SurfaceNav>({
  worker: service,
  coverPoints: points,
  components: new Map([[1, 1]]),
  walkingComponents: new Map([[1, 1]]),
  project(p, out, _cache, goal): number {
    out.copy(p);
    return !goal || service.request(p, { x: p.x + 0.2, y: p.y, z: p.z }, 0.36, 1.8, 80) ? 1 : 0;
  },
});
const cover = new CoverMap(grid, fixture<PhysicsSystem>({}));
cover.protects = (): true => true;
cover.peekOffset = (): number => 0;
const pick = (): ReturnType<CoverMap['pick']> =>
  cover.pick(new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 0, 10), { id: 1 });
assert.equal(pick(), NAV_PENDING);
const jobs = [...service.jobs.values()];
assert.equal(jobs.length, 2);
result(jobs[1].id, true);
assert.equal(pick(), NAV_PENDING);
assert(points.every((p): boolean => p.claimed === -1));
result(jobs[0].id, false);
assert.equal(pick(), points[1]);
assert.equal(points[1].claimed, 1);
points[1].claimed = 2;
assert.equal(pick(), null, 'current claims are reevaluated, not returned from a worker snapshot');
service.clear();
assert.equal(service.scopes.size, 0);
service.dispose();
assert(worker.terminated);

// Endpoint caches must share the worker generation, including cached failures.
{
  const w = new StaticWorld();
  addTriangles(w, FLOOR, 'concrete');
  w.build();
  const physics = fixture<PhysicsSystem>({
    staticWorld: w,
    gravity: -20,
    MASK: { ...MASK, CHARACTER: 259 },
    checkCapsule(a, b, r, m): boolean {
      return (
        physics.staticWorld.overlapCapsule(
          a.x,
          a.y,
          a.z,
          b.x,
          b.y,
          b.z,
          r,
          m ?? physics.MASK.CHARACTER,
          0
        ) === 0
      );
    },
  });
  const endpoint = new THREE.Vector3(0.5, 0.008, 0),
    source = new THREE.Vector3(0, 0.008, 0),
    output = new THREE.Vector3();
  const grid = fixture<SurfaceNav>({
    project(...args): ReturnType<SurfaceNav['project']> {
      return SurfaceNav.prototype.project.apply(this, args);
    },
    canStand(...args): ReturnType<SurfaceNav['canStand']> {
      return SurfaceNav.prototype.canStand.apply(this, args);
    },
    canAttach(...args): ReturnType<SurfaceNav['canAttach']> {
      return SurfaceNav.prototype.canAttach.apply(this, args);
    },
    _checkAttachment(...args): ReturnType<SurfaceNav['_checkAttachment']> {
      return SurfaceNav.prototype._checkAttachment.apply(this, args);
    },
    worker: null,
    repeatState: true,
    physics,
    _probe: new CharacterController(physics.staticWorld),
    _p0: new THREE.Vector3(),
    _p1: new THREE.Vector3(),
    _source: new THREE.Vector3(),
    meta: { ladders: [] },
    components: new Map([[1, 1]]),
    walkingComponents: new Map([[1, 1]]),
    stats: fixture<SurfaceNav['stats'] & AttachmentOracle['stats']>(
      { endpointChecks: 0, cacheHits: 0 },
      ['repeatedStates', 'savedMoves']
    ),
    query: fixture<SurfaceNav['query']>({
      findNearestPoly: (): ReturnType<SurfaceNav['query']['findNearestPoly']> => ({
        success: true,
        status: 0,
        nearestRef: 1,
        nearestPoint: endpoint,
        isOverPoly: true,
      }),
      closestPointOnPoly: (): ReturnType<SurfaceNav['query']['closestPointOnPoly']> => ({
        success: true,
        status: 0,
        isPointOverPoly: true,
        closestPoint: endpoint,
      }),
    }),
  });
  grid.worker = new AttachmentQueries(grid, {
    workerFactory: (): MovementWorker => new MovementWorker(),
  });
  await grid.worker.start();
  const cache: NavCache = {
    nav: null,
    version: 0,
    position: new THREE.Vector3(),
    point: new THREE.Vector3(),
    ref: 0,
  };
  assert.equal(grid.project(source, output, cache), 1);
  // Adding a wall bumps version and invalidates cached endpoint proofs before restart.
  const wallId = addTriangles(
    w,
    [0.25, 0, -2, 0.25, 0, 2, 0.25, 3, 2, 0.25, 3, 2, 0.25, 3, -2, 0.25, 0, -2],
    'concrete'
  );
  w.build();
  assert.equal(grid.project(source, output, cache), 0, 'revision invalidates before restart');
  await grid.worker.start();
  assert.equal(grid._checkAttachment(source, endpoint, 0.36, 1.8245, 80), false);
  assert.equal(grid.project(source, output, cache), 0);
  w.removeObject(wallId);
  w.build();
  await grid.worker.start();
  assert.equal(grid.project(source, output, cache), 1, 'cached failure invalidates after rebuild');
  const attach = grid.canAttach.bind(grid);
  let checks = 0,
    endpoints: [THREE.Vector3, THREE.Vector3] | undefined;
  grid.canAttach = function (...args: Parameters<SurfaceNav['canAttach']>): boolean {
    checks++;
    endpoints = [args[0].clone(), args[1].clone()];
    return attach.apply(this, args);
  };
  assert.equal(grid.project(source, output, cache), 1);
  assert.equal(checks, 0);
  cache.radius = 0.37;
  grid.project(source, output, cache);
  assert.equal(checks, 1, 'radius invalidates endpoint reuse');
  cache.height = 1.7;
  grid.project(source, output, cache);
  assert.equal(checks, 2, 'height invalidates endpoint reuse');
  grid.project(source, output, cache, true);
  assert.equal(checks, 3, 'direction invalidates endpoint reuse');
  assert(endpoints);
  assert(endpoints[0].equals(endpoint) && endpoints[1].equals(source));
  grid.worker.dispose();
}

// Teardown while init waits must settle without leaving the deadline timer.
const stalled = new AttachmentQueries(nav, {
  workerFactory: (): MovementWorker => new MovementWorker({ silent: true }),
});
const start = stalled.start();
await new Promise((resolve): NodeJS.Timeout => setTimeout(resolve, 0));
stalled.dispose();
await start;
assert.equal(stalled.ready, false);
// Bounded live-origin prefixes are the same motor oracle, not a shorter
// rejection budget. Any undecided walk must be delegated, including successes.
const floor = new StaticWorld();
addTriangles(floor, FLOOR, 'concrete');
floor.build();
const physics = fixture<PhysicsSystem>({
  staticWorld: floor,
  gravity: -20,
  MASK: { ...MASK, CHARACTER: 259 },
  checkCapsule: (a, b, r, m): boolean =>
    floor.overlapCapsule(a.x, a.y, a.z, b.x, b.y, b.z, r, m ?? 259, 0) === 0,
});
const probe = fixture<SurfaceNav>({
  physics,
  _probe: new CharacterController(floor),
  _p0: new THREE.Vector3(),
  _p1: new THREE.Vector3(),
  canStand,
  repeatState: true,
  stats: fixture<SurfaceNav['stats'] & AttachmentOracle['stats']>({ endpointChecks: 0 }, [
    'repeatedStates',
    'savedMoves',
  ]),
  canAttach(...args): ReturnType<SurfaceNav['canAttach']> {
    return SurfaceNav.prototype.canAttach.apply(this, args);
  },
});
let moves = 0,
  unknown = 0,
  fast = 0;
let delegated: boolean;
assert(probe._probe);
const move = probe._probe.move.bind(probe._probe);
probe._probe.move = function (...args): number {
  moves++;
  return move.apply(this, args);
};
probe.worker = fixture<AttachmentQueries>({
  active: true,
  current: fixture<NonNullable<AttachmentQueries['current']>>({}, ['origin']),
  request(): false {
    delegated = true;
    return false;
  },
});
for (const x of [0, 0.0001, 0.1199999, 0.12, 0.1200001, 0.2, 1])
  for (const y of [0.008, 0.1, 0.4])
    for (const steps of [0, 1, 2, 80]) {
      const from = new THREE.Vector3(0, 0.008, 0),
        to = new THREE.Vector3(x, y, 0);
      moves = 0;
      const prefix = checkAttachment.call(probe, from, to, 0.32, 1.78, steps, 1);
      assert(moves <= 1, 'prefix may perform at most one motor move');
      const native = checkAttachment.call(probe, from, to, 0.32, 1.78, steps);
      if (prefix === null) unknown++;
      else assert.equal(prefix, native, 'prefix must prove the full-budget result');
      delegated = false;
      const immediate = SurfaceNav.prototype.canAttach.call(probe, from, to, 0.32, 1.78, steps);
      if (!delegated) {
        fast++;
        assert.equal(immediate, native, 'zero-move shortcut must match native oracle');
      }
    }
assert(unknown > 0 && fast > 0);

// Startup timeout, worker restart ignoring stale ready, and used-length snapshot BVH parity.
{
  const turn = (): Promise<void> =>
    new Promise((resolve): NodeJS.Timeout => setTimeout(resolve, 0));
  const until = async (ready: () => boolean): Promise<void> => {
    while (!ready()) await turn();
  };
  const realSet = globalThis.setTimeout,
    realClear = globalThis.clearTimeout;
  const deadlines = new Map<unknown, () => void>();
  const timeoutMock = mock.method(
    globalThis,
    'setTimeout',
    (
      fn: (...args: unknown[]) => void,
      delay?: number,
      ...args: unknown[]
    ): ReturnType<typeof setTimeout> => {
      const token = realSet(fn, delay, ...args);
      if (delay === 10000) {
        realClear(token);
        deadlines.set(token, (): void => fn(...args));
      }
      return token;
    }
  );
  globalThis.clearTimeout = (timer): void => {
    if (!deadlines.delete(timer))
      realClear(typeof timer === 'object' && timer !== null ? Number(timer) : timer);
  };
  try {
    const timedOut = new AttachmentQueries(nav, {
      workerFactory: (): MovementWorker => new MovementWorker({ silent: true }),
    });
    const started = timedOut.start();
    await until((): boolean => deadlines.size > 0);
    [...deadlines.values()][0]();
    await assert.rejects(started, /deadline/);
    assert(timedOut.error);
    assert.equal(deadlines.size, 0);
    timedOut.dispose();

    const workers: MovementWorker[] = [];
    const restarted = new AttachmentQueries(nav, {
      workerFactory: (): MovementWorker => {
        const w = new MovementWorker({ silent: true });
        workers.push(w);
        return w;
      },
    });
    const first = restarted.start();
    await until((): boolean => workers.length === 1);
    const lateFirst = workers[0].onmessage;
    const second = restarted.start();
    await until((): boolean => workers.length === 2);
    await first;
    lateFirst?.call(workers[0], new MessageEvent('message', { data: { type: 'ready' } }));
    assert.equal(restarted.ready, false, 'old ready cannot finish new initialization');
    workers[1].deliver({ type: 'ready' });
    await second;
    assert(restarted.ready);
    restarted.dispose();
    assert.equal(deadlines.size, 0);
  } finally {
    timeoutMock.mock.restore();
    globalThis.clearTimeout = realClear;
  }

  const snapWorld = new StaticWorld();
  addTriangles(snapWorld, FLOOR, 'concrete');
  snapWorld.addMesh(new THREE.Mesh(new THREE.PlaneGeometry(8, 8, 32, 32)), 'metal', LAYER.DEBRIS);
  snapWorld.build();
  const copy = await querySnapshot(snapWorld);
  assert(copy);
  assert(copy.snapshot.nodeBounds.length < snapWorld.nodeBounds.length);
  const restored = restoreSnapshot(structuredClone(copy.snapshot, { transfer: copy.transfer }));
  assert(copy.transfer.every((buf): boolean => buf.byteLength === 0));
  assert(snapWorld.pos.byteLength > 0);
  const boxes: Parameters<StaticWorld['queryAabb']>[] = [
    [-0.3, -0.3, 0.01, 0.3, 0.3, 1, MASK.ALL],
    [-0.2, -0.2, 0, 0.4, 0.4, 1, LAYER.STATIC],
    [-4, -4, -1, 4, 4, 1, MASK.ALL],
    [8, 0, 0, 9, 1, 1, MASK.ALL],
  ];
  for (const box of boxes) {
    const expected = snapWorld.queryAabb(...box);
    const actual = restored.queryAabb(...box);
    assert.deepEqual(restored.candidates.slice(0, actual), snapWorld.candidates.slice(0, expected));
  }
  let clock = 0;
  const clockMock = mock.method(performance, 'now', (): number => (clock += 3));
  try {
    for (const change of ['version', 'dirty', 'dispose', 'cancel'] as const) {
      const w = new StaticWorld();
      addTriangles(w, FLOOR, 'concrete');
      w.build();
      let current = true;
      const pending = querySnapshot(w, (): boolean => current);
      if (change === 'version') w.version++;
      else if (change === 'dirty') w.dirty = true;
      else if (change === 'dispose') w.dispose();
      else current = false;
      assert.equal(await pending, null, `${change} during copy aborts`);
    }
  } finally {
    clockMock.mock.restore();
  }
}

console.log(
  'attachment worker: pending/claims, exact identity, revision, cancellation, errors, snapshots, teardown and 84 prefix/zero-move cases'
);
