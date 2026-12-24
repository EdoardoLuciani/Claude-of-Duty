import assert from 'node:assert/strict';

import { BoxGeometry, Mesh, MeshBasicMaterial, Vector3 } from 'three';

import { INFANTRY } from '../../src/ai/capabilities.ts';
import { CoverMap, type SurfaceNav } from '../../src/ai/nav.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import { makeWalker } from '../lib/nav240/harness.ts';
import { testNav } from '../lib/test-nav.ts';

const nav = await testNav(),
  physics = nav.physics;
assert(physics instanceof PhysicsSystem);
const phys = physics;
const from = new Vector3(1, 0, 1),
  to = new Vector3(2.5, 0, 1),
  next = new Vector3(4, 0, 1);
assert.equal(nav.canVault(from, to, next), true, 'clear full arc plus continuation');
for (const distance of [2, 2.1, 3.5]) {
  assert.equal(
    nav.canVault(from, to, new Vector3(to.x + distance, 0, 1)),
    true,
    `${distance} m clear continuation must not inherit the short attachment timeout`
  );
}
assert.equal(
  nav.canAttach(to, new Vector3(6, 0, 1)),
  false,
  'ordinary endpoint probes retain their short budget'
);
// Missing continuation is an intentionally incomplete caller input.
assert.equal(
  Reflect.apply(nav.canVault.bind(nav), nav, [from, to]),
  false,
  'a clear landing alone does not establish continuation'
);
const meshes: Mesh<BoxGeometry, MeshBasicMaterial>[] = [];
function box(
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d: number
): Mesh<BoxGeometry, MeshBasicMaterial> {
  const mesh = new Mesh(new BoxGeometry(w, h, d), new MeshBasicMaterial());
  mesh.position.set(x, y, z);
  mesh.updateMatrixWorld(true);
  meshes.push(mesh);
  phys.addStatic(mesh, 'concrete');
  phys.rebuildStatic();
  return mesh;
}
const ceiling = box(1.75, 2.15, 1, 4, 0.15, 4);
assert.ok(nav.canStand(from) && nav.canStand(to), 'endpoints fit under the ceiling');
assert.equal(nav.canVault(from, to, next), false, 'middle of the arc must also fit');
phys.removeStatic(ceiling);
phys.rebuildStatic();
const wall = box(3.3, 1.5, 1, 0.2, 3, 4);
assert.ok(nav.canStand(to));
assert.equal(nav.canVault(from, to, next), false, 'landing cannot cut off the current route');
phys.removeStatic(wall);
phys.rebuildStatic();
const farWall = box(5.2, 1.5, 1, 0.2, 3, 4);
assert.equal(
  nav.canVault(from, to, new Vector3(6, 0, 1)),
  false,
  'check the whole continuation, including obstructions beyond two metres'
);
phys.removeStatic(farWall);
phys.rebuildStatic();
const occupied = box(2.5, 0.5, 1, 0.6, 1, 0.6);
assert.equal(nav.canVault(from, to, next), false, 'occupied landing rejected');
phys.removeStatic(occupied);
phys.rebuildStatic();

const candidate = {
  query(start: Vector3, end: Vector3): { points: Vector3[]; outcome: SurfaceNav['lastOutcome'] } {
    const points: Vector3[] = [],
      n = nav.findPath(start, end, points);
    return { outcome: nav.lastOutcome, points: points.slice(0, n) };
  },
};
const a = makeWalker({ grid: nav, physics: phys }, candidate, from, 1);
const ledge = box(1.7, 0.2, 1, 0.1, 0.4, 2);
for (const waypoint of [next, new Vector3(6, 0, 1)]) {
  a.controller.setPosition(from.x, from.y, from.z);
  a.position.copy(from);
  a.controller.probeGround();
  a.ai._pathBudget = 2;
  a.yaw = Math.PI / 2;
  a.travel.stepTo(waypoint);
  a.vault.tryStart();
  assert.equal(a.vault.outcome, 'moving', 'real agent accepts near and distant continuations');
  a.locomotion.update(0.8);
  assert.equal(a.vault.outcome, 'arrived');
  assert.ok(a.position.distanceTo(to) < 0.05);
  assert.equal(a.recoveries.length, 0, 'live vault must sweep, never teleport');
  assert.ok(a.travel.hasMoveTarget || a.travel.pathPending, 'resume via the budgeted navigator');
}
phys.removeStatic(ledge);
phys.rebuildStatic();

a.controller.setPosition(from.x, from.y, from.z);
a.position.copy(from);
a.controller.probeGround();
a.vault.t = 0;
a.vault.worldVersion = phys.staticWorld.version;
a.locomotion.update(0.2);
const mid = a.position.clone();
box(2.2, 1, 1, 0.1, 2, 2);
a.locomotion.update(0.2);
assert.equal(a.vault.outcome, 'blocked', 'collision revision cancels an in-flight vault');
assert.equal(a.vault.t, -1);
assert.ok(a.position.distanceTo(mid) < 1e-8, 'cancellation cannot snap to either endpoint');
assert.equal(a.recoveries.length, 0);
phys.removeCharacter(a.controller);

// A low wall protects a crouched soldier, but not a standing one or a soldier
// fired down on from above. Baked horizontal normals cannot establish this.
box(6, 0.6, 5, 0.2, 1.2, 4);
const cover = new CoverMap(nav, phys),
  hide = new Vector3(5, 0, 5);
const threat = new Vector3(9, 0.8, 5);
assert.equal(cover.protects(hide, threat, INFANTRY.height), false);
assert.equal(cover.protects(hide, threat, INFANTRY.crouchHeight), true);
threat.y = 6;
assert.equal(cover.protects(hide, threat, INFANTRY.crouchHeight), false);
for (const mesh of meshes) {
  phys.removeStatic(mesh);
  mesh.geometry.dispose();
  mesh.material.dispose();
}
nav.dispose();
console.log(
  'ok  collision-swept vault, landing/continuation/arc rejection, cancellation and 3D cover protection'
);
