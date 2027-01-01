// Small physical fixtures for behaviour tests; all routing uses production Detour.
import * as THREE from 'three';

import { bakePhysicsNav } from '#worldgen/nav-bake';

import { SurfaceNav } from '../../src/ai/nav.ts';
import { physicsFor } from '../../tools/lib/world-collision.ts';
import { boxMesh } from './static-world.ts';

// Platform tuples: centre X, surface Y, centre Z, width, depth.
export async function testNav(
  platforms: readonly (readonly [number, number, number, number, number])[] = [
    [5.5, 0, 5.5, 16, 16],
  ]
): Promise<SurfaceNav> {
  const scene = new THREE.Scene();
  for (const [x, y, z, width, depth] of platforms) {
    scene.add(boxMesh(x, y - 0.2, z, width, 0.4, depth));
  }
  const physics = physicsFor(scene),
    bounds = new THREE.Box3().setFromObject(scene);
  const bake = await bakePhysicsNav(physics, bounds);
  return SurfaceNav.load(bake.buffer, physics);
}
