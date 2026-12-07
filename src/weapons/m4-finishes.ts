import { attribute, normalMap, texture, uv, varying, vec2 } from 'three/tsl';
import type { MeshPhysicalNodeMaterial } from 'three/webgpu';

/** UV1/UV2 carry constant finish factors; UV0 samples the surface detail. */
export function configureM4Finishes(material: MeshPhysicalNodeMaterial): void {
  if (!material.normalMap || !material.roughnessMap)
    throw new Error('M4: missing unified finish maps');
  const factors = varying(attribute('uv1', 'vec2')).setInterpolation('flat');
  const detail = varying(attribute('uv2', 'vec2')).setInterpolation('flat');
  material.roughnessNode = detail.y
    .equal(1)
    .select(factors.x, texture(material.roughnessMap, uv(0)).g.mul(factors.x));
  material.metalnessNode = factors.y;
  // GLTFLoader flips normal Y for derivative tangents; retain its orientation
  // while replacing only the per-finish strength, just as the original maps did.
  material.normalNode = normalMap(
    texture(material.normalMap, uv(0)).rgb,
    vec2(Math.sign(material.normalScale.x), Math.sign(material.normalScale.y)).mul(detail.x)
  );
}
