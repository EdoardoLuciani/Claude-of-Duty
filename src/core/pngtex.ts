import * as THREE from 'three';

/** Load a clamped, mipmapped atlas PNG. */
export async function loadPngTexture(
  url: string,
  colorSpace: THREE.ColorSpace
): Promise<THREE.Texture> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`[pngtex] ${url}: HTTP ${response.status}`);
  const bitmap = await createImageBitmap(await response.blob(), {
    premultiplyAlpha: 'none',
    colorSpaceConversion: 'none',
  });
  const texture = new THREE.Texture(bitmap);
  texture.colorSpace = colorSpace;
  texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.anisotropy = 4;
  texture.flipY = false;
  texture.needsUpdate = true;
  return texture;
}
