/** The shipped map's collision, outside the browser. */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

import { isMesh } from '../../src/core/three-guards.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import { parseSurfaceName } from '../../src/physics/surfaces.ts';
import type { BakedManifest } from '../worldgen/metadata.ts';
import { readWorldManifest } from './model-metadata-parse.ts';

const WORLD = new URL('../../public/models/world/', import.meta.url);

export const readLevel = (): BakedManifest => readWorldManifest(new URL('level.json', WORLD));
export const readLevelFile = (name: string): Buffer =>
  gunzipSync(readFileSync(new URL(name, WORLD)));

export async function loadCollision({ assets }: BakedManifest): Promise<THREE.Object3D> {
  const bytes = new Uint8Array(readLevelFile(assets.collision));
  const { scene } = await new GLTFLoader().parseAsync(bytes.buffer, '');
  scene.updateMatrixWorld(true);
  return scene;
}

export function physicsFor(scene: THREE.Object3D): PhysicsSystem {
  const physics = new PhysicsSystem();
  scene.updateMatrixWorld(true);
  scene.traverse((o): void => {
    if (isMesh(o)) physics.addStatic(o, parseSurfaceName(o.userData.surface ?? 'concrete'));
  });
  physics.rebuildStatic();
  return physics;
}
