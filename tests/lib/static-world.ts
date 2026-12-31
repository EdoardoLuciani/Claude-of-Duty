import * as THREE from 'three';

import type { PhysicsSystem } from '../../src/physics/index.ts';
import type { StaticWorld } from '../../src/physics/static-world.ts';
import type { SurfaceName } from '../../src/physics/surfaces.ts';

/** 6 m square floor at y = 0 as two world-space triangles. */
export const FLOOR = [-3, 0, -3, -3, 0, 3, 3, 0, 3, 3, 0, 3, 3, 0, -3, -3, 0, -3];

/** An axis-aligned box: centre, then size. */
export function boxMesh(
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d: number
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d));
  mesh.position.set(x, y, z);
  mesh.updateMatrixWorld(true);
  return mesh;
}

/** Add a solid box to live physics. */
export function addBox(
  physics: PhysicsSystem,
  box: Parameters<typeof boxMesh>,
  surface: SurfaceName = 'concrete'
): void {
  physics.addStatic(boxMesh(...box), surface);
  physics.rebuildStatic();
}

/** Register world-space triangles (9 floats each) through the production mesh path. */
export function addTriangles(
  world: StaticWorld,
  positions: number[],
  surface: SurfaceName
): number {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  const id = world.addMesh(new THREE.Mesh(geometry), surface);
  if (id < 0) throw new Error('[test] triangle fixture has no usable triangles');
  return id;
}
