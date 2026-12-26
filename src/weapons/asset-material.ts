import type * as THREE from 'three';
import type { Material, Texture } from 'three';
import type { MeshStandardNodeMaterial } from 'three/webgpu';

import { adoptSurface } from '../core/packed-surface.ts';
import { isMesh, isTexture } from '../core/three-guards.ts';

export interface WeaponSceneMaterials {
  materials: Set<Material>;
  textures: Set<Texture>;
}

/** Convert one shared adapter material per authored GLTF material. */
export function convertWeaponScene(
  scene: THREE.Object3D,
  configure?: (material: MeshStandardNodeMaterial) => void
): WeaponSceneMaterials {
  const result: WeaponSceneMaterials = { materials: new Set(), textures: new Set() };
  const replacements = new Map<Material, MeshStandardNodeMaterial>();
  scene.traverse((object): void => {
    if (!isMesh(object)) return;
    const mesh = object;
    const source = mesh.material;
    if (Array.isArray(source))
      throw new Error('Weapon GLB: expected single-material mesh primitives');
    let replacement = replacements.get(source);
    if (!replacement) {
      replacement = adoptSurface(source);
      configure?.(replacement);
      for (const value of Object.values(replacement as object)) {
        if (isTexture(value)) result.textures.add(value);
      }
      result.materials.add(replacement);
      replacements.set(source, replacement);
    }
    mesh.material = replacement;
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
  });
  return result;
}
