import { float, uv, vec2, vec3 } from 'three/tsl';
import {
  HalfFloatType,
  LinearFilter,
  LinearMipmapLinearFilter,
  MeshBasicNodeMaterial,
  NoBlending,
  NoColorSpace,
  QuadMesh,
  RenderTarget,
  RepeatWrapping,
} from 'three/webgpu';
import type { Renderer } from 'three/webgpu';

import { normalFromHeight } from './normal-tsl.ts';
import { detailSurface, macroSurface } from './surfaces-tsl.ts';

const targetOptions = {
  depthBuffer: false,
  generateMipmaps: true,
  minFilter: LinearMipmapLinearFilter,
  magFilter: LinearFilter,
  wrapS: RepeatWrapping,
  wrapT: RepeatWrapping,
  colorSpace: NoColorSpace,
};

/** Layers of the shared map: linear micro albedo/height, its tangent-space Sobel normal and the
 * RGBA macro variation. One texture, because every material samples all three and WebGPU
 * guarantees only sixteen per stage. */
export const DETAIL = 0,
  DETAIL_NORMAL = 1,
  MACRO = 2;

export function bakeShared(renderer: Renderer, size: number): RenderTarget {
  const shared = new RenderTarget(size, size, { ...targetOptions, depth: 3 });
  const height = new RenderTarget(size, size, {
    depthBuffer: false,
    type: HalfFloatType,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    wrapS: RepeatWrapping,
    wrapT: RepeatWrapping,
  });
  const material = new MeshBasicNodeMaterial({
    transparent: true,
    blending: NoBlending,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const quad = new QuadMesh(material);
  const surface = detailSurface(uv(), float(1)),
    macro = macroSurface(uv(), float(2));
  const previous = renderer.getRenderTarget();
  try {
    material.colorNode = vec3(surface.a);
    renderer.setRenderTarget(height);
    quad.render(renderer);

    material.colorNode = surface.rgb;
    material.opacityNode = surface.a;
    material.needsUpdate = true;
    renderer.setRenderTarget(shared, DETAIL);
    quad.render(renderer);

    material.colorNode = normalFromHeight(
      height.texture,
      vec2(1 / size, 1 / size),
      float(0.0034 / 0.25)
    ); // 0.25 m tile, 3.4 mm relief
    material.opacityNode = float(1);
    material.needsUpdate = true;
    renderer.setRenderTarget(shared, DETAIL_NORMAL);
    quad.render(renderer);

    // Data, not colour: blending would premultiply the fine band kept in alpha.
    material.colorNode = macro.rgb;
    material.opacityNode = macro.a;
    material.needsUpdate = true;
    renderer.setRenderTarget(shared, MACRO);
    quad.render(renderer);
  } catch (error) {
    shared.dispose();
    throw error;
  } finally {
    renderer.setRenderTarget(previous);
    height.dispose();
    material.dispose();
  }
  return shared;
}
