import * as THREE from 'three';
import type { Renderer } from 'three/webgpu';

import { disposeMaterials } from '../core/dispose-materials.ts';
import { loadGLTF } from '../core/gltf-loader.ts';
import { isMesh } from '../core/three-guards.ts';
import { convertWeaponScene } from './asset-material.ts';

export const MISSILE_URL = 'models/weapons/agm114r.runtime.glb';

export interface MissileAsset {
  /** An AGM-114R whose nose is the origin and leads along +Z. */
  instantiate(): THREE.Mesh;
  dispose(): void;
}

/** The flying missile and the market preview borrow one mesh and finish. */
export async function loadMissile(renderer: Renderer): Promise<MissileAsset> {
  const { scene } = await loadGLTF(renderer, MISSILE_URL);
  const finishes = convertWeaponScene(scene);
  const mesh = scene.getObjectByName('MESH_missile');
  if (scene.children.length !== 1 || !isMesh(mesh)) {
    scene.traverse((node): void => {
      if (isMesh(node)) node.geometry.dispose();
    });
    disposeMaterials(finishes);
    throw new Error('[weapons] AGM-114R: expected only MESH_missile');
  }
  const { geometry, material, name } = mesh;
  return {
    instantiate(): THREE.Mesh {
      const prop = new THREE.Mesh(geometry, material);
      prop.name = name;
      prop.receiveShadow = true;
      return prop;
    },
    dispose(): void {
      geometry.dispose();
      disposeMaterials(finishes);
    },
  };
}
