import type * as THREE from 'three';
import type { Material } from 'three';
import { MeshPhysicalNodeMaterial, type MeshStandardNodeMaterial } from 'three/webgpu';

import { adoptSurface } from '../core/packed-surface.ts';
import { isMesh } from '../core/three-guards.ts';

/** Dielectric reflectance against a real coating's. At full strength, sun and sky on the surface
 * outshine black paint and every black gun reads grey. */
const COATING_SPECULAR = 0.5;

/** Replace each authored material once, shared by its meshes. */
export function convertWeaponScene(
  scene: THREE.Object3D,
  configure?: (material: MeshStandardNodeMaterial) => void
): void {
  const replacements = new Map<Material, MeshPhysicalNodeMaterial>();
  scene.traverse((object): void => {
    if (!isMesh(object)) return;
    const mesh = object;
    const source = mesh.material;
    if (Array.isArray(source))
      throw new Error('Weapon GLB: expected single-material mesh primitives');
    let replacement = replacements.get(source);
    if (!replacement) {
      replacement = new MeshPhysicalNodeMaterial();
      adoptSurface(source, replacement);
      // Glass is all reflection.
      if (!replacement.transparent) replacement.specularIntensity = COATING_SPECULAR;
      configure?.(replacement);
      replacements.set(source, replacement);
    }
    mesh.material = replacement;
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
  });
}
