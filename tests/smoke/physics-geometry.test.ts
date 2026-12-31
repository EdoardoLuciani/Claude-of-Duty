/** Collision boundary and broadphase regressions. */
import { test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import { UNITS } from '../../src/core/config.ts';
import { GRENADE_BODY } from '../../src/core/grenades.ts';
import { Rng } from '../../src/core/rng.ts';
import type { FxSystem } from '../../src/fx/index.ts';
import { ShellSystem } from '../../src/fx/shells.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import {
  makeClosest,
  makeHitRecord,
  rayCapsule,
  rayCapsuleFar,
  segTriangleClosest,
} from '../../src/physics/math.ts';
import { RigidBody, RigidBodyWorld } from '../../src/physics/rigidbody.ts';
import { StaticWorld } from '../../src/physics/static-world.ts';
import { LAYER, MASK } from '../../src/physics/surfaces.ts';
import { AX338 } from '../../src/weapons/ax338.ts';
import { EVOLYS } from '../../src/weapons/evolys.ts';
import { M4 } from '../../src/weapons/m4.ts';
import { M590 } from '../../src/weapons/m590.ts';
import { MCX } from '../../src/weapons/mcx.ts';
import { MPX } from '../../src/weapons/mpx.ts';
import { P320 } from '../../src/weapons/p320.ts';
import { fixture } from '../lib/fixture.ts';
import { addTriangles, boxMesh, FLOOR } from '../lib/static-world.ts';

test('collision boundaries and the broadphase', (): void => {
  const hit = makeHitRecord();
  const closest = makeClosest();
  // Near hits include t=0 on an axial interior ray; far hits seek a true exit.
  const axialRay = [0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 1, 0, 1] as const;
  const axial = [...axialRay, 10] as const;
  assert.equal(rayCapsule(...axial), 0);
  assert.equal(rayCapsuleFar(...axial), 2);
  assert.equal(rayCapsuleFar(...axialRay, 1.999), -1, 'exit must be reached');
  for (const end of [-1, 1]) {
    for (const direction of [-1, 1]) {
      for (const [x, capOffset, expected] of [
        [0, 0.5, 0],
        [0, 1, 0],
        [0.75, 0.5, 0],
        [0.6, 0.8, 0],
        [0.75, 0.875, -1],
        [0, 1.2, -1],
      ] as const) {
        assert.equal(
          rayCapsule(x, end * (1 + capOffset), 0, 0, direction, 0, 0, -1, 0, 0, 1, 0, 1, 0.1),
          expected,
          `short axial ray: end=${end}, direction=${direction}, cap=(${x}, ${capOffset})`
        );
      }
    }
    const outside = [0, end * 10, 0, 0, -end, 0, 0, -1, 0, 0, 1, 0, 1] as const;
    assert.equal(rayCapsule(...outside, 10), 8, 'axial entry must be at the finite cap');
    assert.equal(rayCapsule(...outside, 1), -1, 'unreached axial cap must not hit');
    assert.equal(
      rayCapsule(0, end * 10, 0, 0, end, 0, 0, -1, 0, 0, 1, 0, 1, 10),
      -1,
      'axial ray pointing away from the capsule must not hit'
    );
  }
  const sideRay = [-3, 0, 0, 1, 0, 0, 0, -1, 0, 0, 1, 0, 1, 10] as const;
  assert.equal(rayCapsule(...sideRay), 2);
  assert.equal(rayCapsuleFar(...sideRay), 4);
  assert.equal(
    rayCapsuleFar(1, 0, 0, 1, 0, 0, 0, -1, 0, 0, 1, 0, 1, 10),
    -1,
    'nondegenerate capsule exits reject the surface epsilon'
  );
  assert.equal(
    rayCapsuleFar(1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 10),
    0,
    'degenerate capsules retain the distinct sphere exit guard'
  );
  closest.t = 123;
  const triangle = [0, 0, 0, 1, 0, 0, 0, 1, 0] as const;
  segTriangleClosest(0.2, 0.2, 1, 0.4, 0.2, 1, ...triangle, closest);
  assert.equal(closest.s, 0, 'equal-distance features retain the first endpoint');
  assert.equal(closest.t, 123, 'non-straddling closest queries do not overwrite t');
  for (const [z0, z1, s] of [
    [0.5, 2, 0],
    [2, 0.5, 1],
  ]) {
    const d2 = segTriangleClosest(0.25, 0.25, z0, 0.25, 0.25, z1, ...triangle, closest);
    assert.equal(d2, 0.25);
    assert.deepEqual([closest.s, closest.az, closest.bz], [s, 0.5, 0]);
  }
  // Both endpoints are on the same side of the face, but neither is closest:
  // the middle of the segment passes the triangle's top vertex.
  assert.equal(segTriangleClosest(-1, 2, 0.5, 1, 2, 0.5, ...triangle, closest), 1.25);
  assert.deepEqual([closest.s, closest.bx, closest.by, closest.bz], [0.5, 0, 1, 0]);
  const plane = new StaticWorld();
  addTriangles(plane, [1, -2, -2, 1, 2, -2, 1, 0, 2], 'concrete');
  plane.build();
  assert.equal(plane.queryAabb(1, -2, -2, 1, 2, 2, MASK.ALL), 1, 'AABB overlap is inclusive');
  assert.equal(plane.queryAabb(1, -2, -2, 1, 2, 2, LAYER.DEBRIS), 0, 'AABB queries retain masks');
  for (const query of ['raycast', 'raycastAny'] as const) {
    assert.equal(
      plane[query](0, 0, 0, 1, 0, 0, 1, MASK.ALL, hit),
      false,
      'max distance is exclusive'
    );
    assert.equal(plane[query](0, 0, 0, 1, 0, 0, 1.000001, MASK.ALL, hit), true);
  }

  const dt = 1 / 120;

  const flight = new RigidBodyWorld(plane, 0);
  const casing = flight.add(
    new RigidBody({
      ...GRENADE_BODY,
      radius: 0.005,
      position: { x: 0.98, y: 0, z: 0 },
      velocity: { x: 6, y: 0, z: 0 },
    })
  );
  flight.step(dt);
  assert(casing.position.x > 0.98 && casing.position.x < 1, 'fast casing stops short of thin wall');
  assert(casing.linearVelocity.x < 0, 'casing rebounds instead of tunnelling');

  const ground = new StaticWorld();
  addTriangles(ground, FLOOR, 'concrete');
  ground.build();
  const parallel = new RigidBodyWorld(ground, 0);
  const spinner = parallel.add(
    new RigidBody({
      ...GRENADE_BODY,
      radius: 0.0047,
      position: { x: 0, y: 0.04, z: 0 },
      quaternion: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.7),
      velocity: { x: 8, y: 0, z: 0 },
      angularVelocity: { x: 36, y: 5, z: -9 },
    })
  );
  const spin = spinner.angularVelocity.clone();
  const expectedRotation = new THREE.Quaternion()
    .setFromAxisAngle(spin.clone().normalize(), spin.length() * dt)
    .multiply(spinner.quaternion);
  parallel.step(dt);
  assert(
    Math.abs(spinner.position.x - 8 * dt) < 1e-12 && spinner.position.y === 0.04,
    'free flight'
  );
  assert(spinner.angularVelocity.equals(spin), 'unreachable floor makes no contact');
  assert(spinner.quaternion.angleTo(expectedRotation) < 1e-7, 'exact world-space rotation');

  // Rolling faster than a radius per step touches the floor every step and must not stall there.
  const roll = new RigidBodyWorld(ground, UNITS.gravity);
  const roller = roll.add(
    new RigidBody({
      ...GRENADE_BODY,
      position: { x: -2.5, y: GRENADE_BODY.radius, z: 0 },
      velocity: { x: 15, y: 0, z: 0 },
    })
  );
  for (let i = 0; i < 30; i++) {
    roll.step(dt);
    const moved = roller.position.x - roller.prevPosition.x;
    assert(moved > roller.linearVelocity.x * dt * 0.9, 'fast roll keeps moving');
  }
  roller.position.set(0, GRENADE_BODY.radius, 0);
  roller.linearVelocity.set(2, 0, 0);
  for (let i = 0; i < 180; i++) roll.step(dt);
  assert(roller.sleeping && roller.position.x < 2, 'a slow roll comes to rest');

  // Every weapon's cases are heard once, on the surface they land on, and come to rest lying on it.
  const range = new PhysicsSystem();
  addTriangles(
    range.staticWorld,
    FLOOR.map((v): number => v * 20),
    'wood'
  );
  range.staticWorld.build();
  const rng = new Rng(1);
  const landings: string[] = [];
  const shells = new ShellSystem(
    fixture<FxSystem>({
      rng,
      physics: range,
      audioPing: (_x, _y, _z, _gain, surface): number => landings.push(surface),
      emitLit: (): number => 0,
    })
  );
  for (const [id, { shell }] of [
    ['pistol', P320],
    ['smg', MPX],
    ['mcx', MCX],
    ['rifle', M4],
    ['lmg', EVOLYS],
    ['sniper', AX338],
    ['shotgun', M590],
  ] as const) {
    for (let batch = 0; batch < 3; batch++) {
      landings.length = 0;
      const slots = Array.from({ length: shells.slots.length }, (): RigidBody => {
        const position = new THREE.Vector3(rng.range(-2, 2), 1.4, rng.range(-2, 2));
        const velocity = new THREE.Vector3(rng.range(0.5, 3.5), rng.range(1, 2.5), rng.signed());
        return shells.spawn(position, velocity, {
          caseLen: shell.caseLen,
          caseRadius: shell.rimR,
          spin: rng.range(28, 62),
          weapon: id,
        }).body!;
      });
      const [first] = slots;
      while (first.linearVelocity.y > 0) range.fixedUpdate(dt);
      while (first.linearVelocity.y < 0) range.fixedUpdate(dt);
      assert(first.angularVelocity.length() > 1, `${id}: case tumbles off its first bounce`);
      for (let i = 0; i < 600; i++) range.fixedUpdate(dt);
      assert.deepEqual(
        landings,
        Array(slots.length).fill('wood'),
        `${id}: each case is heard once`
      );
      for (const { sleeping, position, quaternion, radius } of slots) {
        const axis = new THREE.Vector3(0, 1, 0).applyQuaternion(quaternion);
        assert(sleeping && Math.abs(position.y - radius) < 0.002, `${id}: case rests on the floor`);
        assert(Math.abs(axis.y) < 1e-6, `${id}: case lies on its side`);
      }
    }
  }

  // A wall in the way does not use up the sound of the landing.
  addTriangles(
    range.staticWorld,
    [3, 0, -9, 3, 0, 9, 3, 9, 9, 3, 0, -9, 3, 9, 9, 3, 9, -9],
    'plaster'
  );
  range.staticWorld.build();
  landings.length = 0;
  const deflected = shells.spawn(
    new THREE.Vector3(2.5, 1.4, 0),
    new THREE.Vector3(3, 1, 0),
    {}
  ).body!;
  for (let i = 0; i < 600; i++) range.fixedUpdate(dt);
  assert(deflected.position.x < 2.9, 'case rebounds off the wall');
  assert.deepEqual(landings, ['wood'], 'case is heard on the floor, not the wall');

  const patch = new StaticWorld();
  const tiles: number[] = [];
  for (let x = -6; x < 6; x++)
    for (let z = -6; z < 6; z++)
      for (let i = 0; i < FLOOR.length; i += 3)
        tiles.push((x + FLOOR[i] / 6) * 0.012, 0, (z + FLOOR[i + 2] / 6) * 0.012);
  addTriangles(patch, tiles, 'concrete');
  patch.build();
  const sim = new RigidBodyWorld(patch, UNITS.gravity);
  const resting = sim.add(
    new RigidBody({
      ...GRENADE_BODY,
      radius: 0.0048,
      position: { x: 0, y: 0.01, z: 0 },
      velocity: { x: 0.1, y: 0, z: 0.05 },
    })
  );
  for (let i = 0; i < 180 && !resting.sleeping; i++) sim.step(dt);
  assert(
    resting.sleeping && Math.abs(resting.position.y - resting.radius) < 0.002,
    'body rests on a densely tiled floor'
  );
});

test('rays and box queries agree with a search of every triangle', (): void => {
  const world = new StaticWorld(),
    rng = new Rng(3);
  // Whole and half coordinates, so that many faces share a plane. Few boxes touch.
  for (let i = 0; i < 60; i++) {
    const [x, y, z] = [0, 0, 0].map((): number => Math.round(rng.range(-10, 10)) / 2),
      [w, h, d] = [0, 0, 0].map((): number => rng.pick([0.2, 0.5, 1, 3]));
    world.addMesh(boxMesh(x, y, z, w, h, d), 'concrete', i % 5 ? LAYER.STATIC : LAYER.GLASS);
  }
  world.build();
  const corners = new THREE.BufferAttribute(world.pos, 3),
    triangles = Array.from({ length: world.triCount }, (_, t): THREE.Triangle =>
      new THREE.Triangle().setFromAttributeAndIndices(corners, 3 * t, 3 * t + 1, 3 * t + 2)
    );

  const ray = new THREE.Ray(),
    point = new THREE.Vector3(),
    hit = makeHitRecord();
  let hits = 0;
  function check(mask: number): void {
    const { origin: o, direction: d } = ray,
      at = `from ${o.toArray().join()} towards ${d.toArray().join()}`;
    let nearest = 20;
    for (const [t, { a, b, c }] of triangles.entries())
      if (world.mask[t] & mask && ray.intersectTriangle(a, b, c, false, point))
        nearest = Math.min(nearest, point.distanceTo(o));
    const blocked = world.raycast(o.x, o.y, o.z, d.x, d.y, d.z, 20, mask, hit);
    assert.equal(blocked, nearest < 20, at);
    assert.equal(world.raycastAny(o.x, o.y, o.z, d.x, d.y, d.z, 20, mask), blocked, at);
    if (!blocked) return;
    hits++;
    assert(Math.abs(hit.t - nearest) < 1e-6, `${at}: ${hit.t} instead of ${nearest}`);
    assert(hit.nx * d.x + hit.ny * d.y + hit.nz * d.z < 0, 'normals face the ray');
    const inwards = triangles[hit.tri].getNormal(point).dot(d) < 0;
    assert.equal(hit.frontFace, inwards, at);
  }
  const place = (): THREE.Vector3 =>
    ray.origin.set(rng.range(-6, 6), rng.range(-6, 6), rng.range(-6, 6));
  for (let i = 0; i < 1500; i++) {
    place();
    ray.direction.set(rng.signed(), rng.signed(), rng.signed()).normalize();
    check(i % 2 ? MASK.ALL : LAYER.STATIC);
  }
  // Along an axis and within the plane of a face: the tree splits there, so both sides count.
  for (let i = 0; i < 9 * world.triCount; i++) {
    place().setComponent(i % 3, world.pos[i]);
    ray.direction.set(0, 0, 0).setComponent((i + 1 + (i % 2)) % 3, i % 4 < 2 ? 1 : -1);
    check(MASK.ALL);
  }
  // Towards an edge of a box, at 45 degrees to both its faces: the ray meets both splits at once.
  for (const { a, b, c } of triangles)
    for (const [p, q] of [
      [a, b],
      [b, c],
      [c, a],
    ]) {
      const { direction: d } = ray;
      d.set(Number(p.x === q.x), Number(p.y === q.y), Number(p.z === q.z));
      if (d.lengthSq() !== 2) continue; // the diagonal of a face
      d.set(d.x * rng.pick([-1, 1]), d.y * rng.pick([-1, 1]), d.z * rng.pick([-1, 1]));
      ray.origin.lerpVectors(p, q, 0.5).addScaledVector(d, -0.5);
      d.normalize();
      check(MASK.ALL);
    }
  assert(hits > 1500, `the rays must hit surfaces: ${hits}`);

  const box = new THREE.Box3(),
    { min, max } = box;
  let near = 0;
  for (let i = 0; i < 400; i++) {
    min.copy(place());
    // Every other box touches the plane of a face.
    if (i % 2) min.setComponent(i % 3, world.pos[((i * 9) % world.pos.length) + (i % 3)]);
    max.set(rng.range(0, 3), rng.range(0, 3), rng.range(0, 3)).add(min);
    const count = world.queryAabb(min.x, min.y, min.z, max.x, max.y, max.z, MASK.ALL),
      found = [...world.candidates.subarray(0, count)];
    assert.deepEqual(
      found,
      [...new Set(found)].sort((a, b): number => a - b),
      'each once, in order'
    );
    near += count;
    for (const [t, triangle] of triangles.entries())
      if (box.intersectsTriangle(triangle)) assert(found.includes(t), `box ${i} misses ${t}`);
  }
  assert(near > 1000, `the boxes must reach surfaces: ${near}`);
});
