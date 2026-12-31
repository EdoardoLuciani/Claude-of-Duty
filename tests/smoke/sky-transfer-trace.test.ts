import { test } from 'bun:test';
import assert from 'node:assert/strict';

import { Group, Matrix4, Vector3 } from 'three';

import { HOURS, LOOKUP_BIAS } from '../../src/core/sky-transfer.ts';
import { makeHitRecord } from '../../src/physics/math.ts';
import { MASK } from '../../src/physics/surfaces.ts';
import { decodeFace } from '../../tools/lib/transfer-format.ts';
import { traceTransfer } from '../../tools/worldgen/transfer-bake.ts';
import { makeRayTree, RayTracer } from '../../tools/worldgen/transfer-ray-tree.ts';
import { cellOf, probeLookup } from '../../tools/worldgen/transfer-trace.ts';
import { physicsFor } from '../lib/nav240/fixtures.ts';
import { boxMesh } from '../lib/static-world.ts';

test('narrow strips stay lit and a sealed interior stays dark', async (): Promise<void> => {
  // A sealed building on open ground, with a plinth and a window ledge much narrower than the
  // probe lattice. Light on those strips once came from the dark room behind them.
  const scene = new Group();
  // Overlapped rather than touching: coincident faces tie for the nearest hit.
  scene.add(boxMesh(0, -0.1, 0, 24, 0.2, 24));
  scene.add(boxMesh(-3.05, 1.5, 0, 0.3, 3.1, 6.4));
  scene.add(boxMesh(3.05, 1.5, 0, 0.3, 3.1, 6.4));
  scene.add(boxMesh(0, 1.5, -3.05, 6.4, 3.1, 0.3));
  scene.add(boxMesh(0, 1.5, 3.05, 6.4, 3.1, 0.3));
  scene.add(boxMesh(0, 3.1, 0, 6.4, 0.2, 6.4));
  scene.add(boxMesh(0, 0.1, 3.22, 6.4, 0.4, 0.05));
  scene.add(boxMesh(0.3, 1.2, 3.25, 1.4, 0.08, 0.1));
  // An alley 1.5 m wide. Probes lie on the face of its left wall, so none of them are kept there.
  scene.add(boxMesh(-8.65, 1.5, -6.5, 0.3, 3.1, 8));
  scene.add(boxMesh(-6.85, 1.5, -6.5, 0.3, 3.1, 8));
  const world = physicsFor(scene).staticWorld;

  const tracer = new RayTracer(makeRayTree(world)),
    hit = makeHitRecord(),
    invert = (d: number): number => 1 / (d || 1e-30);
  /** Trace a ray in both structures, which must agree on how far it goes. */
  function sameHit(
    [x, y, z]: ArrayLike<number> & Iterable<number>,
    [dx, dy, dz]: ArrayLike<number> & Iterable<number>
  ): boolean {
    const blocked = world.raycast(x, y, z, dx, dy, dz, 1000, MASK.SIGHT, hit),
      at = `from ${x},${y},${z} towards ${dx},${dy},${dz}`,
      inverses = [invert(dx), invert(dy), invert(dz)] as const;
    tracer.setOrigin(x, y, z);
    for (const found of [
      (): boolean => tracer.firstHit(x, y, z, dx, dy, dz, ...inverses),
      (): boolean => tracer.firstHitOrigin(dx, dy, dz, ...inverses),
    ]) {
      assert.equal(found(), blocked, at);
      if (blocked) assert(Math.abs(tracer.hitDist - hit.t) < 1e-6, at);
    }
    assert.equal(tracer.anyHit(x, y, z, dx, dy, dz, ...inverses) >= 0, blocked, at);
    return blocked;
  }
  let hits = 0;
  for (let i = 0; i < 2000; i++) {
    const y = (2 * i + 1) / 2000 - 1,
      a = i * 2.399963,
      r = Math.sqrt(1 - y * y),
      dx = r * Math.cos(a),
      dz = r * Math.sin(a),
      x = 5 * Math.sin(i),
      z = 5 * Math.sin(1.7 * i);
    if (!sameHit([x, 1.4, z], [dx, y, dz])) continue;
    hits++;
    assert.equal(tracer.hitBack, !hit.frontFace);
  }
  assert(hits > 1000, 'the ray tree fixture must hit surfaces');
  // Rays along an axis, within the plane of a face: the tree splits there, so both sides count.
  hits = 0;
  for (let i = 0; i < 9 * world.triCount; i++)
    for (const [along, way] of [
      [1, 1],
      [1, -1],
      [2, 1],
      [2, -1],
    ]) {
      const from = [5 * Math.sin(i), 1.5 + Math.sin(2.3 * i), 5 * Math.sin(1.7 * i)],
        towards = [0, 0, 0];
      from[i % 3] = world.pos[i];
      towards[(i + along) % 3] = way;
      if (sameHit(from, towards)) hits++;
    }
  assert(hits > 500, 'the rays within faces must hit surfaces');

  // A quarter turn, so that level axes and world axes cannot be confused.
  const turn = new Matrix4().makeRotationY(Math.PI / 2).setPosition(5, 0, -3),
    inverse = turn.clone().invert(),
    gather = await traceTransfer(world, turn.elements, [-12, 0, -12, 12, 3, 12]),
    field = await gather(),
    { size, sites } = field,
    index = new Int32Array(size[0] * size[1] * size[2]).fill(-1);
  for (const [i, site] of sites.entries()) index[site] = i;
  const lookup = probeLookup(size, index, field.reach),
    cell = cellOf({ transform: turn.elements, origin: field.origin }),
    probes = new Int32Array(8),
    weights = new Float64Array(8),
    p = new Vector3(),
    n = new Vector3();
  /** Irradiance under a uniform unit sky, and from the noon sun's bounces. */
  function light(position: number[], normal: number[]): { sky: number; sun: number } {
    p.fromArray(position).addScaledVector(n.fromArray(normal), LOOKUP_BIAS);
    cell(p.x, p.y, p.z, p);
    n.transformDirection(inverse);
    const count = lookup(p, probes, weights);
    let mass = 0,
      sky = 0,
      sun = 0;
    for (let i = 0; i < count; i++) {
      mass += weights[i];
      for (const [a, c] of n.toArray().entries()) {
        const face = decodeFace(field.faces, (2 * a + Number(c > 0)) * sites.length + probes[i]);
        sky += weights[i] * c * c * face.sky.reduce((s, v): number => s + v, 0);
        sun += weights[i] * c * c * face.sun[HOURS / 2];
      }
    }
    assert(mass > 0, `no probe lights ${position.join()}`);
    return { sky: sky / mass, sun: sun / mass };
  }
  const open = light([9, 0, 9], [0, 1, 0]);
  assert(Math.abs(open.sky / Math.PI - 1) < 0.05, `open ground: ${open.sky} vs pi`);
  const wall = light([-2, 1.5, 3.2], [0, 0, 1]);
  assert(wall.sky > 0.45 * Math.PI && wall.sky < 0.75 * Math.PI, `outer wall: ${wall.sky}`);
  for (let x = -2.9; x < 3; x += 0.1) {
    const plinth = light([x, 0.2, 3.245], [0, 0, 1]);
    assert(
      plinth.sky > 0.7 * wall.sky && plinth.sky < 1.4 * wall.sky,
      `plinth ${x}: ${plinth.sky}`
    );
  }
  for (let x = -0.35; x < 1; x += 0.05) {
    const ledge = light([x, 1.24, 3.25], [0, 1, 0]);
    assert(ledge.sky > 0.7 * wall.sky, `ledge ${x}: ${ledge.sky}`);
  }
  for (let y = 0.6; y < 2.5; y += 0.2) {
    const left = light([-8.5, y, -6.5], [1, 0, 0]),
      right = light([-7, y, -6.5], [-1, 0, 0]);
    assert(
      left.sky > 0.75 * right.sky && left.sky < 1.33 * right.sky,
      `alley walls at ${y}: ${left.sky} vs ${right.sky}`
    );
  }
  // Clear of the room's own edges, where a probe diagonally outside is not told apart.
  for (let x = -2; x < 2.1; x += 0.2)
    for (const [position, normal] of [
      [
        [x, 0, 2.85],
        [0, 1, 0],
      ],
      [
        [x, 1.5, 2.9],
        [0, 0, -1],
      ],
      [
        [x, 3, 0],
        [0, -1, 0],
      ],
    ]) {
      const inside = light(position, normal);
      assert(
        inside.sky < 0.01 * wall.sky && inside.sun < 0.01 * open.sky,
        `sealed room at ${position.join()}: ${inside.sky}, ${inside.sun}`
      );
    }
}, 15000); // Traces a whole scene: near Bun's 5 s default on a busy two-core machine.
