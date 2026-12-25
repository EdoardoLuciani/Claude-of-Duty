/** Authored surface metadata is strict; only unlabelled mesh/material names are inferred. */
import assert from 'node:assert/strict';

import { BoxGeometry, Mesh, MeshBasicMaterial, Vector3 } from 'three';

import { PhysicsSystem } from '../../src/physics/index.ts';
import { MASK, SURFACE } from '../../src/physics/surfaces.ts';

const geometry = new BoxGeometry();
const material = new MeshBasicMaterial();
material.name = 'steel_panel';
const mesh = new Mesh(geometry, material);
const physics = new PhysicsSystem();
const world = physics.staticWorld;

mesh.userData.surface = 'metla';
assert.throws((): unknown => physics.addStatic(mesh), /invalid surface/);
mesh.userData.surface = 'wood';
material.userData.surface = 'metla';
assert.throws((): unknown => physics.addStatic(mesh), /invalid surface/);
assert.equal(world.objects.length, 0, 'rejection cannot register a collider');
delete mesh.userData.surface;
delete material.userData.surface;
const inferred = physics.addStatic(mesh);
assert.equal(world.objects[inferred]?.surface, SURFACE.metal, 'material names infer a surface');
physics.removeStatic(inferred);
geometry.clearGroups();
material.userData.surface = 'fabric';
const explicit = physics.addStatic(mesh);
assert.equal(world.objects[explicit]?.surface, SURFACE.fabric, 'explicit metadata beats the name');
physics.removeStatic(explicit);
delete material.userData.surface;

const id = physics.addStatic(mesh, 'glass', { ballisticSurface: 'metal' });
assert.equal(world.objects[id]?.surface, SURFACE.glass);
assert.equal(world.objects[id]?.ballisticSurface, SURFACE.metal);
physics.rebuildStatic();
const blocked = (mask: number): boolean =>
  physics.raycast(new Vector3(0, 0, 3), new Vector3(0, 0, -1), 6, mask).hit;
assert(blocked(MASK.BULLET) && blocked(MASK.CHARACTER) && blocked(MASK.DEBRIS));
assert(!blocked(MASK.SIGHT), 'soldiers and skylight see through glass');
world.removeObject(id);
mesh.userData.ballisticSurface = 'metla';
assert.throws((): unknown => physics.addStatic(mesh, 'wood'), /invalid surface/);
delete mesh.userData.ballisticSurface;
assert.equal(physics.addStatic(mesh, 'wood'), id, 'failed validation must not consume a free slot');

geometry.dispose();
material.dispose();
console.log('surface contracts: strict authored metadata, name inference, no partial registration');
