import type { Material } from 'three';
import { materialColor, materialOpacity } from 'three/tsl';
import {
  CustomBlending,
  SrcAlphaFactor,
  OneFactor,
  ZeroFactor,
  Color,
  DoubleSide,
  MeshBasicNodeMaterial,
  type Node,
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

  /** Additive illuminated reticle at a fixed on-screen level, whatever the camera gain;
   * `coverage` (0..1 per fragment) masks it, e.g. to the optic's clear window. */
  reticle(color: number, intensity: number, coverage: Node<'float'>): Material {
    const key = `reticle:${color}:${intensity}:${coverage.id}`;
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
    material.opacityNode = materialOpacity.mul(coverage);
    return this.own(key, material);
  }

  dispose(): void {
    for (const material of this.cache.values()) material.dispose();
    this.cache.clear();
  }
}
