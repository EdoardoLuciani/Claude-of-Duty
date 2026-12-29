/** Collision boundary and broadphase regressions. */
import assert from 'node:assert/strict';

import * as THREE from 'three';

import { UNITS } from '../../src/core/config.ts';
import { Rng } from '../../src/core/rng.ts';
import { ShellSystem } from '../../src/fx/shells.ts';
import { StaticWorld } from '../../src/physics/bvh.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import {
  makeClosest,
  makeHitRecord,
  rayCapsule,
  rayCapsuleFar,
  rayObb,
  rayObbFar,
  segTriangleClosest,
} from '../../src/physics/math.ts';
import { RigidBody, RigidBodyWorld } from '../../src/physics/rigidbody.ts';
import { LAYER, MASK } from '../../src/physics/surfaces.ts';
import { AX338 } from '../../src/weapons/ax338.ts';
import { EVOLYS } from '../../src/weapons/evolys.ts';
import { M4 } from '../../src/weapons/m4.ts';
import { M590 } from '../../src/weapons/m590.ts';
import { MCX } from '../../src/weapons/mcx.ts';
import { MPX } from '../../src/weapons/mpx.ts';
import { P320 } from '../../src/weapons/p320.ts';
import { addTriangles, FLOOR } from '../lib/static-world.ts';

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
const identity = new THREE.Matrix4().elements;
assert.equal(rayObb(0, 0, 0, 1, 0, 0, identity, 1, 1, 1, 10), 0);
assert.equal(rayObbFar(0, 0, 0, 1, 0, 0, identity, 1, 1, 1, 10), 1);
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

// Probe-reach broadphase bounds must include large spheres.
{
  const contactWorld = new StaticWorld();
  addTriangles(contactWorld, [0.29, -2, -2, 0.29, 0, 2, 0.29, 2, -2], 'concrete');
  contactWorld.build();
  const simulation = new RigidBodyWorld(contactWorld, 0);
  const body = simulation.add(new RigidBody({ shape: 'sphere', radius: 0.3 }));
  assert.equal(body.minExtent, body.radius, 'sphere CCD core uses the radius');
  simulation.step(1 / 120);
  assert(body.position.x < 0, 'sphere contact must reach the discrete solver');
}

const dt = 1 / 120;

const flight = new RigidBodyWorld(plane, 0);
const casing = flight.add(
  new RigidBody({
    halfExtents: { x: 0.005, y: 0.0175, z: 0.005 },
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
// The floor is inside the old 5 cm broadphase margin but beyond every rotating probe.
const parallel = new RigidBodyWorld(ground, 0);
const spinner = parallel.add(
  new RigidBody({
    halfExtents: { x: 0.0047, y: 0.0225, z: 0.0047 },
    position: { x: 0, y: 0.04, z: 0 },
    quaternion: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.7),
    velocity: { x: 8, y: 0, z: 0 },
    angularVelocity: { x: 36, y: 5, z: -9 },
    linearDamping: 0,
    angularDamping: 0,
  })
);
const spin = spinner.angularVelocity.clone();
const expectedRotation = new THREE.Quaternion()
  .setFromAxisAngle(spin.clone().normalize(), spin.length() * dt)
  .multiply(spinner.quaternion);
parallel.step(dt);
assert(Math.abs(spinner.position.x - 8 * dt) < 1e-12 && spinner.position.y === 0.04, 'free flight');
assert(spinner.angularVelocity.equals(spin), 'unreachable floor makes no contact');
assert(spinner.quaternion.angleTo(expectedRotation) < 1e-7, 'exact world-space rotation');

const skim = new RigidBodyWorld(ground, UNITS.gravity);
const box = skim.add(
  new RigidBody({
    halfExtents: { x: 0.01, y: 0.02, z: 0.02 },
    position: { x: 0, y: 0.021, z: 0 },
    velocity: { x: 4, y: -0.6, z: 0 },
  })
);
skim.step(dt);
assert(box.linearVelocity.y > 0, 'corner contacts turn downward motion upward');

// Cases must come to rest well before they are removed. A rare one may keep rocking.
const range = new PhysicsSystem();
addTriangles(
  range.staticWorld,
  FLOOR.map((v): number => v * 20),
  'concrete'
);
range.staticWorld.build();
const rng = new Rng(1);
const shells = new ShellSystem({
  rng,
  physics: range,
  audioPing(): void {},
  emitLit: (): number => 0,
});
for (const { id, shell, fxClass } of [P320, MPX, MCX, M4, EVOLYS, AX338, M590]) {
  let awake = 0;
  for (let batch = 0; batch < 3; batch++) {
    const slots = Array.from({ length: shells.slots.length }, (): RigidBody | null => {
      const position = new THREE.Vector3(rng.range(-2, 2), 1.4, rng.range(-2, 2));
      const velocity = new THREE.Vector3(rng.range(0.5, 3.5), rng.range(1, 2.5), rng.signed());
      return shells.spawn(position, velocity, {
        caseLen: shell.caseLen,
        caseRadius: shell.rimR,
        spin: rng.range(28, 62),
        fxClass: fxClass ?? id,
      }).body;
    });
    for (let i = 0; i < 600; i++) range.fixedUpdate(dt);
    awake += slots.filter((body): boolean => !body?.sleeping).length;
  }
  assert(awake <= 2, `${id}: ${awake} cases never settle`);
}

// Probe-reach queries must settle exactly like testing the whole patch.
const patch = new StaticWorld();
const tiles: number[] = [];
for (let x = -6; x < 6; x++)
  for (let z = -6; z < 6; z++)
    for (let i = 0; i < FLOOR.length; i += 3)
      tiles.push((x + FLOOR[i] / 6) * 0.012, 0, (z + FLOOR[i + 2] / 6) * 0.012);
addTriangles(patch, tiles, 'concrete');
patch.build();
function settlePatch(allTriangles: boolean): number[] {
  const sim = new RigidBodyWorld(patch, UNITS.gravity);
  if (allTriangles)
    sim._queryMotion = (): number => patch.queryAabb(-1, -1, -1, 1, 1, 1, MASK.DEBRIS);
  const resting = sim.add(
    new RigidBody({
      halfExtents: { x: 0.0048, y: 0.0223, z: 0.0048 },
      position: { x: 0, y: 0.01, z: 0 },
      quaternion: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2),
    })
  );
  for (let i = 0; i < 180 && !resting.sleeping; i++) sim.step(dt);
  assert(
    resting.sleeping && Math.abs(resting.position.y - resting.hx) < 0.001,
    'case rests on the patch'
  );
  return [...resting.position.toArray(), ...resting.quaternion.toArray()];
}
assert.deepEqual(settlePatch(false), settlePatch(true), 'dense floor preserves contacts and pose');

// The core fits through the front slot; the corners rebound toward a wall behind the start.
const slot = new StaticWorld();
function strip(x: number, lo: number, hi: number, z: number): void {
  addTriangles(slot, [x, lo, -z, x, hi, z, x, hi, -z, x, lo, -z, x, lo, z, x, hi, z], 'metal');
}
strip(0.047, 0.016, 0.1, 1);
strip(0.047, -0.1, -0.016, 1);
strip(-0.09, -0.1, 0.1, -1);
slot.build();
const rebound = new RigidBodyWorld(slot, 0);
const chip = rebound.add(
  new RigidBody({
    halfExtents: { x: 0.014, y: 0.025, z: 0.014 },
    velocity: { x: 50, y: 0, z: 0 },
    restitution: 0.9,
    friction: 0,
    linearDamping: 0,
  })
);
rebound.step(dt);
assert(chip.linearVelocity.x > 0, 'chip rebounds off the rear wall within the tick');
assert(chip.position.x > -0.09 && chip.position.x < 0.047, 'chip stays between the walls');

console.log('smoke-physics-geometry: ok');
