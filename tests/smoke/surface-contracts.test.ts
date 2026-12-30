/** Glass blocks bullets and bodies but not sight. */
import { test } from 'bun:test';
import assert from 'node:assert/strict';

import { BoxGeometry, Mesh, MeshBasicMaterial, Vector3 } from 'three';

import { PhysicsSystem } from '../../src/physics/index.ts';
import { MASK, SURFACE } from '../../src/physics/surfaces.ts';

test('glass and ballistic surfaces agree with their masks', (): void => {
  const geometry = new BoxGeometry();
  const material = new MeshBasicMaterial();
  const mesh = new Mesh(geometry, material);
  const physics = new PhysicsSystem();
  const world = physics.staticWorld;

  const id = physics.addStatic(mesh, 'glass', { ballisticSurface: 'metal' });
  assert.equal(world.objects[id].surface, SURFACE.glass);
  assert.equal(world.objects[id].ballisticSurface, SURFACE.metal);
  physics.rebuildStatic();
  const blocked = (mask: number): boolean =>
    physics.raycast(new Vector3(0, 0, 3), new Vector3(0, 0, -1), 6, mask).hit;
  assert(blocked(MASK.BULLET) && blocked(MASK.CHARACTER) && blocked(MASK.DEBRIS));
  assert(!blocked(MASK.SIGHT), 'soldiers and skylight see through glass');

  geometry.dispose();
  material.dispose();
});
