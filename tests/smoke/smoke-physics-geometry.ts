/** Collision boundary and broadphase regressions. */
import assert from 'node:assert/strict';

import * as THREE from 'three';

import { StaticWorld } from '../../src/physics/bvh.ts';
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

// Shape-sized broadphase bounds must include large spheres and rotated capsule caps.
for (const shape of ['sphere', 'capsule'] as const) {
  const contactWorld = new StaticWorld();
  const x = shape === 'sphere' ? 0.29 : 0.64;
  addTriangles(contactWorld, [x, -2, -2, x, 0, 2, x, 2, -2], 'concrete');
  contactWorld.build();
  const simulation = new RigidBodyWorld(contactWorld, 0);
  const body = simulation.add(
    new RigidBody({
      shape,
      radius: shape === 'sphere' ? 0.3 : 0.05,
      halfHeight: 0.6,
      quaternion: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2),
    })
  );
  assert.equal(body.minExtent, body.radius, `${shape} CCD core uses the radius`);
  simulation.step(1 / 120);
  assert(body.position.x < 0, `${shape} end contact must reach the discrete solver`);
}

const dt = 1 / 120;
// Fast enough for twelve discrete substeps, but moving away from the only wall.
const air = new RigidBodyWorld(plane, 0);
class AirBody extends RigidBody {
  poseUpdates = 0;
  override updateInertiaWorld(): void {
    super.updateInertiaWorld();
    this.poseUpdates++;
  }
}
const airborne = new AirBody({
  halfExtents: { x: 0.005, y: 0.0175, z: 0.005 },
  position: { x: -1, y: 1, z: 2 },
  quaternion: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.7),
  velocity: { x: -8, y: 1, z: 2 },
  angularVelocity: { x: -9, y: 38, z: 15 },
  linearDamping: 0,
  angularDamping: 0,
});
air.add(airborne);
airborne.poseUpdates = 0;
const expectedPosition = airborne.position.clone().addScaledVector(airborne.linearVelocity, dt);
const spin = airborne.angularVelocity;
const expectedRotation = new THREE.Quaternion()
  .setFromAxisAngle(spin.clone().normalize(), spin.length() * dt)
  .multiply(airborne.quaternion);
air.step(dt);
assert.equal(airborne.poseUpdates, 1, 'open-air pose is integrated once');
assert(airborne.position.distanceTo(expectedPosition) < 1e-12, 'full free-flight displacement');
assert(airborne.quaternion.angleTo(expectedRotation) < 1e-7, 'exact world-space rotation');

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

// The CCD core clears the floor in the first step, but the lower corners do not.
const ground = new StaticWorld();
addTriangles(ground, FLOOR, 'concrete');
ground.build();
// The floor is inside the old broadphase margin but beyond every rotating probe.
const parallel = new RigidBodyWorld(ground, 0);
const spinner = new AirBody({
  halfExtents: { x: 0.0047, y: 0.0225, z: 0.0047 },
  position: { x: 0, y: 0.04, z: 0 },
  velocity: { x: 8, y: 0, z: 0 },
  angularVelocity: { x: 36, y: 0, z: 0 },
  linearDamping: 0,
  angularDamping: 0,
});
parallel.add(spinner);
spinner.poseUpdates = 0;
parallel.step(dt);
assert.equal(spinner.poseUpdates, 1, 'unreachable floor does not force substeps');
assert(Math.abs(spinner.quaternion.x - Math.sin(36 * dt * 0.5)) < 1e-12, 'exact free spin');

const skim = new RigidBodyWorld(ground);
const box = skim.add(
  new RigidBody({
    halfExtents: { x: 0.01, y: 0.02, z: 0.02 },
    position: { x: 0, y: 0.021, z: 0 },
    velocity: { x: 4, y: -0.6, z: 0 },
  })
);
skim.step(dt);
assert(box.linearVelocity.y > 0, 'corner contacts turn downward motion upward');
for (let i = 0; i < 240 && !box.sleeping; i++) skim.step(dt);
assert(box.sleeping && Math.abs(box.position.y - box.hx) < 0.002, 'box settles on its side');

// Compare every solved manifold and the sleeping pose against testing the whole patch.
const patch = new StaticWorld();
const tiles: number[] = [];
for (let x = -6; x < 6; x++)
  for (let z = -6; z < 6; z++)
    for (let i = 0; i < FLOOR.length; i += 3)
      tiles.push((x + FLOOR[i] / 6) * 0.012, 0, (z + FLOOR[i + 2] / 6) * 0.012);
addTriangles(patch, tiles, 'concrete');
patch.build();
function settlePatch(allTriangles: boolean): number[] {
  const sim = new RigidBodyWorld(patch, -9.81);
  if (allTriangles) sim._queryMotion = (b): number => patch.queryAabb(-1, -1, -1, 1, 1, 1, b.mask);
  const resting = sim.add(
    new RigidBody({
      halfExtents: { x: 0.02, y: 0.02, z: 0.02 },
      position: { x: 0, y: 0.02, z: 0 },
    })
  );
  const trace: number[] = [];
  const solve = sim._solve.bind(sim);
  sim._solve = (body, n): void => {
    trace.push(
      body.age,
      n,
      ...sim._cp.subarray(0, 3 * n),
      ...sim._cn.subarray(0, 3 * n),
      ...sim._cd.subarray(0, n)
    );
    solve(body, n);
  };
  for (let i = 0; i < 180 && !resting.sleeping; i++) sim.step(dt);
  assert(resting.sleeping && trace.length > 0, 'box settles in contact with the patch');
  return trace.concat(resting.position.toArray(), resting.quaternion.toArray());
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
assert(Math.abs(chip.position.x + 0.01085145) < 1e-6, 'both impacts occur within the tick');
assert(Math.abs(chip.linearVelocity.x - 21.46878) < 1e-4, 'chip rebounds off the rear wall');

console.log('smoke-physics-geometry: ok');
