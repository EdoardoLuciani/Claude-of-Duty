import type { Material } from 'three';
import { materialColor } from 'three/tsl';
import {
  CustomBlending,
  SrcAlphaFactor,
  OneFactor,
  ZeroFactor,
  Color,
  DoubleSide,
  MeshBasicNodeMaterial,
} from 'three/webgpu';

import { displayReferred } from '../render/pre-gain.ts';

/** Cached reticle finishes. Weapon surfaces belong to their authored GLBs. */
export class ReticleMaterials {
  private cache = new Map<string, Material>();

  private own(key: string, material: Material): Material {
    material.name = `ow-${key}`;
    this.cache.set(key, material);
    return material;
  }

  /** Additive illuminated reticle at a fixed on-screen level, whatever the camera gain. */
  reticle(color = 0xff2a12, intensity = 6.5): Material {
    const key = `reticle:${color}:${intensity}`;
    const cached = this.cache.get(key);
    if (cached) return cached;
    const material = new MeshBasicNodeMaterial({
      color: new Color(color).multiplyScalar(intensity),
      transparent: true,
      opacity: 1,
      blending: CustomBlending,
      depthWrite: false,
      blendSrc: SrcAlphaFactor,
      blendDst: OneFactor,
      blendSrcAlpha: ZeroFactor,
      blendDstAlpha: OneFactor,
      depthTest: true,
      side: DoubleSide,
      toneMapped: true,
    });
    material.colorNode = materialColor.mul(displayReferred);
    return this.own(key, material);
  }

  dispose(): void {
    for (const material of this.cache.values()) material.dispose();
    this.cache.clear();
  }
}
