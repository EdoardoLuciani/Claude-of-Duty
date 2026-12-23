import * as THREE from 'three';
import type { CompressedTextureMipmap } from 'three';
import { mix, normalMap, texture, uv, varying, vec3 } from 'three/tsl';
import { MeshPhysicalNodeMaterial } from 'three/webgpu';
import type { TextureNode } from 'three/webgpu';

import type { createArmBlood } from './arm-blood.ts';

const RELIEF_STRENGTH = 0.75;
const RELIEF_CAVITY = 0.45;

/** Equal-sized authored tiles stay separate layers: no atlas seams or UV remapping.
 * Transcoded KTX2 layers share one format, so each mip level is their bytes back to back. */
function armTextureArray(maps: THREE.Texture[], srgb: boolean): THREE.CompressedArrayTexture {
  if (!maps.every((map): map is THREE.CompressedTexture => map instanceof THREE.CompressedTexture))
    throw new Error('Player arms: expected KTX2 texture layers');
  const mipmaps = maps[0].mipmaps.map(({ data, width, height }, level): CompressedTextureMipmap => {
    const bytes = new Uint8Array(data.byteLength * maps.length);
    for (const [i, layer] of maps.entries()) {
      const mip = layer.mipmaps[level].data;
      bytes.set(new Uint8Array(mip.buffer, mip.byteOffset, mip.byteLength), i * data.byteLength);
    }
    return { data: bytes, width, height };
  });
  const array = new THREE.CompressedArrayTexture(
    mipmaps,
    mipmaps[0].width,
    mipmaps[0].height,
    maps.length,
    maps[0].format,
    maps[0].type
  );
  array.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  array.wrapS = array.wrapT = THREE.RepeatWrapping;
  array.magFilter = THREE.LinearFilter;
  array.minFilter = THREE.LinearMipmapLinearFilter;
  array.anisotropy = 8;
  array.needsUpdate = true;
  return array;
}

/** One physical graph for glove and sleeve: baked maps on the atlas, fabric relief on the second UVs. */
export function createArmSurfaceMaterial(
  sources: THREE.MeshPhysicalMaterial[],
  blood: ReturnType<typeof createArmBlood>
): MeshPhysicalNodeMaterial {
  const first = sources.at(0);
  if (!first) throw new Error('Player arms: no authored surfaces');
  for (const source of sources) {
    if (
      !source.isMeshPhysicalMaterial ||
      source.transparent ||
      source.specularIntensity !== first.specularIntensity ||
      source.side !== first.side ||
      !source.map ||
      !source.normalMap ||
      !source.roughnessMap ||
      !source.clearcoatNormalMap ||
      source.roughnessMap.source !== source.aoMap?.source ||
      source.map.channel !== 0 ||
      source.normalMap.channel !== 0 ||
      source.roughnessMap.channel !== 0 ||
      source.clearcoatNormalMap.channel !== 1
    )
      throw new Error(`Player arms: incompatible authored surface ${source.name}`);
  }
  const material = new MeshPhysicalNodeMaterial();
  material.name = 'Player_arm_surfaces';
  material.side = first.side;
  material.specularIntensity = first.specularIntensity;
  material.metalness = 0;
  const layers = (
    map: (source: THREE.MeshPhysicalMaterial) => THREE.Texture | null,
    srgb = false
  ): THREE.Texture =>
    armTextureArray(
      sources.map((source): THREE.Texture => map(source)!),
      srgb
    );
  material.map = layers((m): THREE.Texture | null => m.map, true);
  material.normalMap = layers((m): THREE.Texture | null => m.normalMap);
  material.roughnessMap = material.aoMap = layers((m): THREE.Texture | null => m.roughnessMap);
  // The export's coat slot only carries the fabric tiles; no coat is shaded.
  const relief = layers((m): THREE.Texture | null => m.clearcoatNormalMap);
  material.clearcoatNormalMap = relief;
  const surface = varying(uv().x.floor()).setInterpolation('flat');
  const sample = (map: THREE.Texture, channel = 0): TextureNode =>
    texture(map, uv(channel)).depth(surface);
  // Occlusion, roughness, and which of the layer's two fabrics is showing.
  const packed = sample(material.roughnessMap).toVar('armPacked');
  const tile = sample(relief, 1).toVar('armRelief');
  const slope = mix(tile.rg, tile.ba, packed.b).mul(2).sub(1).toVar('armSlope');
  const baked = sample(material.normalMap);
  // Still encoded, so the slope is halved.
  material.normalNode = normalMap(vec3(baked.xy.add(slope.mul(RELIEF_STRENGTH / 2)), baked.z));
  // Yarn gaps and leather pores trap light the slope alone cannot remove.
  const cavity = slope.dot(slope).mul(RELIEF_CAVITY).oneMinus();
  material.aoNode = packed.r;
  blood.decorate(
    material,
    sample(material.map).rgb.mul(cavity),
    packed.g,
    surface.equal(sources.findIndex((m): boolean => m.name === 'Sleeve')).select(1, 0)
  );
  return material;
}
