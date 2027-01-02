import * as THREE from 'three';

/** Load an atlas PNG. */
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
  texture.flipY = false;
  texture.needsUpdate = true;
  return texture;
}
