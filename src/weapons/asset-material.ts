import { type Material, MeshPhysicalMaterial, MeshStandardMaterial, type Object3D } from 'three';

import { isMesh } from '../core/three-guards.ts';

/** Dielectric reflectance against a real coating's. At full strength, sun and sky on the surface
 * outshine black paint and every black gun reads grey. */
const COATING_SPECULAR = 0.5;

/** Replace each authored material once, shared by its meshes. */
export function convertWeaponScene(
  scene: Object3D,
  configure?: (material: MeshStandardMaterial) => void
): void {
  const replacements = new Map<Material, MeshPhysicalMaterial>();
  scene.traverse((mesh): void => {
    if (!isMesh(mesh)) return;
    const source = mesh.material;
    if (!(source instanceof MeshStandardMaterial))
      throw new Error('Weapon GLB: expected single-material PBR mesh primitives');
    mesh.material = replacements.getOrInsertComputed(source, (): MeshPhysicalMaterial => {
      const material = new MeshPhysicalMaterial();
      MeshStandardMaterial.prototype.copy.call(material, source);
      // Glass is all reflection.
      if (!material.transparent) material.specularIntensity = COATING_SPECULAR;
      configure?.(material);
      return material;
    });
  });
}
