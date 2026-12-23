import * as THREE from 'three';
import type { Renderer } from 'three/webgpu';

import { disposeMaterials } from '../core/dispose-materials.ts';
import { isMesh } from '../core/three-guards.ts';
import { loadWeaponGLTF } from './asset-loader.ts';
import { convertWeaponScene } from './asset-material.ts';

export const GRENADE_URL = 'models/weapons/m67.runtime.glb';

export interface GrenadeAsset {
  /** Safety pin and pull ring, seated in the same space as the body. */
  pin: THREE.Mesh;
  /** A grenade body with the pin already pulled. */
  instantiate(): THREE.Mesh;
  dispose(): void;
}

/** The held and world visuals borrow one static exterior mesh and finish. */
export async function loadGrenade(renderer: Renderer): Promise<GrenadeAsset> {
  const { scene } = await loadWeaponGLTF(renderer, GRENADE_URL);
  const finishes = convertWeaponScene(scene);
  const mesh = scene.getObjectByName('MESH_grenade');
  const pin = scene.getObjectByName('MESH_pin');
  if (scene.children.length !== 2 || !isMesh(mesh) || !isMesh(pin)) {
    scene.traverse((node): void => {
      if (isMesh(node)) node.geometry.dispose();
    });
    disposeMaterials(finishes);
    throw new Error('[weapons] M67: expected only MESH_grenade and MESH_pin');
  }
  const { geometry, material, name } = mesh;
  pin.receiveShadow = true;
  return {
    pin,
    instantiate(): THREE.Mesh {
      const prop = new THREE.Mesh(geometry, material);
      prop.name = name;
      prop.receiveShadow = true;
      return prop;
    },
    dispose(): void {
      geometry.dispose();
      pin.geometry.dispose();
      disposeMaterials(finishes);
    },
  };
}
