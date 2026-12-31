import type { Material } from 'three';
import { texture } from 'three/tsl';
import { MeshStandardNodeMaterial, type TextureNode } from 'three/webgpu';

/** Read a glTF occlusion/roughness/metalness map once. Three binds it once per use, which
 * costs samples and overruns the texture limit on Ultra. Returns the sample for further use. */
export function samplePackedSurface(material: MeshStandardNodeMaterial): TextureNode | null {
  if (!material.roughnessMap) return null;
  const packed = texture(material.roughnessMap);
  material.aoNode = packed.r;
  material.roughnessNode = packed.g;
  material.metalnessNode = packed.b;
  return packed;
}

/** Replace a loaded glTF material with a node material that takes over its textures. */
export function adoptSurface(
  source: Material,
  material = new MeshStandardNodeMaterial()
): MeshStandardNodeMaterial {
  material.copy(source);
  samplePackedSurface(material);
  return material;
}
