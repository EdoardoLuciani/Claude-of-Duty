import * as THREE from 'three';
import type { CompressedTextureMipmap } from 'three';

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

/** One material for glove and sleeve; whole steps of U pick the layer. */
export function createArmSurfaceMaterial(
  sources: THREE.MeshPhysicalMaterial[]
): THREE.MeshPhysicalMaterial {
  const first = sources.at(0);
  if (!first) throw new Error('Player arms: no authored surfaces');
  const layers = (slot: 'map' | 'normalMap' | 'roughnessMap', srgb = false): THREE.Texture =>
    armTextureArray(
      sources.map((source): THREE.Texture => source[slot]!),
      srgb
    );
  return new THREE.MeshPhysicalMaterial({
    name: 'Player_arm_surfaces',
    side: first.side,
    specularIntensity: first.specularIntensity,
    map: layers('map', true),
    normalMap: layers('normalMap'),
    roughnessMap: layers('roughnessMap'),
  });
}
