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

/** Replace a loaded glTF material with the node material every authored asset renders with,
 * taking over its textures. Textured recipes bake occlusion into the packed map, and none
 * exports glTF's physical extensions. */
export function adoptSurface(source: Material): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial().copy(source);
  source.dispose();
  samplePackedSurface(material);
  return material;
}
