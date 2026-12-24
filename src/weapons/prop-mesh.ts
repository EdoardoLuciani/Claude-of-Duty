import * as THREE from 'three';
import type { Renderer } from 'three/webgpu';

import { disposeMaterials } from '../core/dispose-materials.ts';
import { loadGLTF } from '../core/gltf-loader.ts';
import { isMesh } from '../core/three-guards.ts';
import { convertWeaponScene } from './asset-material.ts';

/** `MESH_grenade`, and `MESH_pin`: the safety pin and pull ring, seated in the same space. */
export const GRENADE_URL = 'models/weapons/m67.runtime.glb';
/** `MESH_missile`: an AGM-114R whose nose is the origin and leads along +Z. */
export const MISSILE_URL = 'models/weapons/agm114r.runtime.glb';

export interface PropAsset {
  /** Meshes after the body, in the order they were asked for. */
  extras: THREE.Mesh[];
  /** A new body mesh. */
  instantiate(): THREE.Mesh;
  dispose(): void;
}

/** Load a static prop of exactly these meshes, body first. Held, flying and previewed copies
 * borrow one geometry and finish. */
export async function loadProp(
  renderer: Renderer,
  url: string,
  ...names: string[]
): Promise<PropAsset> {
  const { scene } = await loadGLTF(renderer, url);
  const finishes = convertWeaponScene(scene);
  const meshes = names.map((name): unknown => scene.getObjectByName(name)).filter(isMesh);
  if (scene.children.length !== names.length || meshes.length !== names.length) {
    scene.traverse((node): void => {
      if (isMesh(node)) node.geometry.dispose();
    });
    disposeMaterials(finishes);
    throw new Error(`[weapons] ${url}: expected only ${names.join(' and ')}`);
  }
  const [{ geometry, material, name }, ...extras] = meshes;
  for (const mesh of extras) mesh.receiveShadow = true;
  return {
    extras,
    instantiate(): THREE.Mesh {
      const prop = new THREE.Mesh(geometry, material);
      prop.name = name;
      prop.receiveShadow = true;
      return prop;
    },
    dispose(): void {
      // Extras may have been seated elsewhere since.
      for (const mesh of meshes) mesh.geometry.dispose();
      disposeMaterials(finishes);
    },
  };
}
