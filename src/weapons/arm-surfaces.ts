import * as THREE from 'three';
import type { CompressedTextureMipmap } from 'three';
import { attribute, float, normalMap, texture, uv, varying, vec2, vec3 } from 'three/tsl';
import { MeshPhysicalNodeMaterial } from 'three/webgpu';
import type { Node } from 'three/webgpu';
import type { ConstNode, TextureNode } from 'three/webgpu';

import type { createArmBlood } from './arm-blood.ts';

/** Equal-sized authored tiles stay separate layers: no atlas seams or UV remapping.
 * Transcoded KTX2 layers share one format, so each mip level is their bytes back to back. */
function armTextureArray(maps: THREE.Texture[], srgb: boolean): THREE.CompressedArrayTexture {
  const format = maps.at(0)?.format;
  const isLayer = (map: THREE.Texture): map is THREE.CompressedTexture =>
    map instanceof THREE.CompressedTexture && map.format === format;
  if (!maps.length || !maps.every(isLayer))
    throw new Error('Player arms: incompatible KTX2 texture layer');
  const mipmaps = maps[0].mipmaps.map(({ data, width, height }, level): CompressedTextureMipmap => {
    const bytes = new Uint8Array(data.byteLength * maps.length);
    for (const [i, layer] of maps.entries()) {
      const mip = layer.mipmaps.at(level);
      if (mip?.data.byteLength !== data.byteLength)
        throw new Error('Player arms: incompatible texture layer');
      bytes.set(
        new Uint8Array(mip.data.buffer, mip.data.byteOffset, mip.data.byteLength),
        i * data.byteLength
      );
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

/** One physical finish graph, with immutable per-surface authored factors. */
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
      !source.aoMap ||
      source.roughnessMap.source !== source.aoMap.source ||
      source.map.channel !== 1 ||
      source.normalMap.channel !== 1 ||
      source.roughnessMap.channel !== 1 ||
      source.aoMap.channel !== 0
    )
      throw new Error(`Player arms: incompatible authored surface ${source.name}`);
  }
  const material = new MeshPhysicalNodeMaterial();
  material.copy(first);
  material.name = 'Player_arm_surfaces';
  material.map = armTextureArray(
    sources.map((m): THREE.Texture => m.map!),
    true
  );
  material.normalMap = armTextureArray(
    sources.map((m): THREE.Texture => m.normalMap!),
    false
  );
  material.roughnessMap = armTextureArray(
    sources.map((m): THREE.Texture => m.roughnessMap!),
    false
  );
  material.aoMap = material.roughnessMap;
  material.metalnessMap = null;
  const surface = varying(attribute('armSurface', 'float')).setInterpolation('flat');
  const choose = <T extends 'float' | 'vec2' | 'vec3'>(values: Node<T>[]): Node<T> => {
    let result = values.at(0);
    if (!result) throw new Error('Player arms: no authored surface factors');
    for (const [i, value] of values.entries())
      if (i > 0) result = surface.equal(i).select(value, result);
    return result;
  };
  const sample = (map: THREE.Texture, channel: number): TextureNode =>
    texture(map, uv(channel)).depth(surface);
  const base = sample(material.map, 1).rgb.mul(
    choose(
      sources.map((m): ConstNode<'vec3', THREE.Vector3> => vec3(m.color.r, m.color.g, m.color.b))
    )
  );
  const roughness = sample(material.roughnessMap, 1).g.mul(
    choose(sources.map((m): ConstNode<'float', number> => float(m.roughness)))
  );
  material.metalnessNode = choose(
    sources.map((m): ConstNode<'float', number> => float(m.metalness))
  );
  material.aoNode = sample(material.aoMap, 0)
    .r.sub(1)
    .mul(choose(sources.map((m): ConstNode<'float', number> => float(m.aoMapIntensity))))
    .add(1);
  // Retain the native derivative tangent frame (including mirrored/back-face handling).
  material.normalNode = normalMap(
    sample(material.normalMap, 1).rgb,
    choose(sources.map((m): ConstNode<'vec2', THREE.Vector2> => vec2(m.normalScale)))
  );
  blood.decorate(
    material,
    base,
    roughness,
    choose(
      sources.map((m): ConstNode<'float', number> =>
        float(m.name === 'Olive_ripstop' || m.name === 'Olive_stitch' ? 1 : 0)
      )
    )
  );
  return material;
}
