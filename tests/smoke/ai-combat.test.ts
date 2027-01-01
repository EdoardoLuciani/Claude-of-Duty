/** Headless regressions for issue 267. */
import { test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import { bakePhysicsNav } from '#worldgen/nav-bake';

import { AttachmentQueries } from '../../src/ai/attachment-queries.ts';
import { AiSystem } from '../../src/ai/index.ts';
import { SurfaceNav } from '../../src/ai/nav.ts';
import { createPathCompletion, type PathResult } from '../../src/ai/path-result.ts';
import { EventBus } from '../../src/core/registry.ts';
import { makeAgent, makeAi } from '../lib/agent-fixture.ts';
import { brainAi, BrainPlayer, eventPhysics } from '../lib/ai-brain-fixture.ts';
import { synthetic } from '../lib/nav240/fixtures.ts';

const events = new EventBus();

const dealt: unknown[] = [];
events.on('damage:dealt', (e): number => dealt.push(e));
function fireAt(ai: AiSystem, y: number): { t: number | null; n: number } {
  dealt.length = 0;
  const shot = ai.phys.fireBullet({
    origin: new THREE.Vector3(0, y, 8),
    dir: new THREE.Vector3(0, 0, -1),
    damage: 17,
    penetration: 1,
    speed: 800,
    dragK: 0,
    maxDist: 200,
  });
  ai.phys.publishBullet(shot);
  const hit = shot.impacts.find((i): boolean => !i.exit && i.actor === ai.ctx.get('player'));
  return { t: hit ? 8 - hit.point.z : null, n: dealt.length };
}

for (const s of [
  { stance: 'stand', through: 1.35, above: 2.2 },
  { stance: 'crouch', through: 0.6, above: 1.35 },
  { stance: 'prone', through: 0.35, above: 1.35 },
] as const)
  test(`${s.stance} player takes hits on the exposed body`, (): void => {
    const phys = eventPhysics(events);
    const player = new BrainPlayer(phys, s.stance);
    const ai = brainAi(phys, player, events);
    const body = ai.playerPosition(new THREE.Vector3());
    assert.ok(body.y < player.height, `${s.stance} body y=${body.y}`);

    const hit = fireAt(ai, s.through);
    assert.ok(Number.isFinite(hit.t), `${s.stance} ${s.through} m hits`);
    assert.equal(hit.n, 1, `${s.stance} exactly one damage event`);

    const miss = fireAt(ai, s.above);
    assert.equal(miss.t, null, `${s.stance} ${s.above} m misses`);
    assert.equal(miss.n, 0);
  });

test('string-pull keeps the corner-cut detour', async (): Promise<void> => {
  const fixture = synthetic(),
    bake = await bakePhysicsNav(fixture.physics, fixture.bounds);
  const g = await SurfaceNav.load(bake.buffer, fixture.physics);
  const from = new THREE.Vector3(-0.6, 0, 2.8),
    to = new THREE.Vector3(0.6, 0, 2.8);
  assert.equal(g.lineOfWalk(from, to), false, 'blocked diagonal is not a walk');
  assert.equal(g.canAttach(from, to), false, 'real collision must reject the direct shortcut');
  const out: THREE.Vector3[] = [];
  const n = g.findRoute(from, to, { points: out, ladderSteps: [] }, {});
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

  const ai = makeAi(g);
  const first = createPathCompletion(),
    second = createPathCompletion();
  const walker = makeAgent({ position: from.clone() }),
    savedRoute = walker.travel.path;
  const success = ai.requestPath(walker, to.clone().setY(0.1), first);
  assert.equal(success.outcome, 'success');
  assert.ok(Math.abs(floor) < 0.1, 'flat fixture resolves to its ground surface');
  assert.equal(first.resolvedFloor, floor, 'resolved floor is the surface, not the request height');
  assert(first.startSurface && first.goalSurface);
  const invalid = ai.requestPath(makeAgent({ position: from.clone() }), to.clone().setY(2), second);
  assert.equal(invalid.outcome, 'invalid');
  assert.equal(second.count, 0);
  assert.ok(Number.isNaN(second.resolvedFloor));
  assert.equal(success.outcome, 'success', 'a second caller cannot overwrite the first result');
  const saved = { ...first },
    savedPoints = savedRoute.map((p): THREE.Vector3 => p.clone());
  assert.deepEqual(ai.requestPath(walker, to, first), {
    outcome: 'deferred',
    reason: 'frame-budget',
  });
  assert.deepEqual(first, saved);
  assert.deepEqual(savedRoute, savedPoints);
  assert.equal(ai.stats.pathsDeferred, 1);

  const worker = new AttachmentQueries(g);
  g.worker = worker;
  try {
    await worker.start();
    ai._pathBudget = 2;
    // At the edge of the walkable floor, attachment needs a worker proof.
    const start = walker.position.set(-8.8, 0, 0);
    const ask = (): PathResult => ai.requestPath(walker, to, first);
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
});
