import type { Material } from 'three';
import { texture } from 'three/tsl';
import { MeshStandardNodeMaterial } from 'three/webgpu';

/** Read a glTF occlusion/roughness/metalness map once. Three binds it once per use, which
 * costs samples and overruns the texture limit on Ultra. */
export function samplePackedSurface(material: MeshStandardNodeMaterial): void {
  if (!material.roughnessMap) return;
  const packed = texture(material.roughnessMap);
  material.aoNode = packed.r;
  material.roughnessNode = packed.g;
  material.metalnessNode = packed.b;
}

/** Replace a loaded glTF material with a node material that takes over its textures. */
export function adoptSurface(
  source: Material,
  material = new MeshStandardNodeMaterial()
): MeshStandardNodeMaterial {
  material.copy(source);
  source.dispose();
  samplePackedSurface(material);
  return material;
}
