import * as THREE from 'three';
import type { Material } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { MeshPhysicalNodeMaterial } from 'three/webgpu';

import { isClosable } from '../core/guards.ts';
import { samplePackedSurface } from '../core/packed-surface.ts';
import { isSingleMaterialMesh, isTexture } from '../core/three-guards.ts';
import { createWeaponMaterial } from './asset-material.ts';
import {
  BANDAGE_SEGMENT_INDICES,
  BANDAGE_SEGMENTS,
  BANDAGE_STRIP_U,
  BANDAGE_TILE,
} from './bandage-path.ts';

type BandageMesh = THREE.Mesh<THREE.BufferGeometry, Material>;

/** Authored with the player arms in .cache/blender/player/arms/player-arms.blend. */
export async function loadBandage(): Promise<{
  wrap: BandageMesh;
  roll: THREE.Group;
  body: BandageMesh;
  tail: BandageMesh;
  dispose(): void;
}> {
  const gltf = await new GLTFLoader().loadAsync('models/player/bandage.glb');

  const wrap = gltf.scene.getObjectByName('Bandage_wrap');
  const body = gltf.scene.getObjectByName('Bandage_roll');
  if (
    !isSingleMaterialMesh(wrap) ||
    Array.isArray(wrap.material) ||
    !isSingleMaterialMesh(body) ||
    Array.isArray(body.material) ||
    wrap.geometry.index?.count !== BANDAGE_SEGMENTS * BANDAGE_SEGMENT_INDICES
  ) {
    throw new Error('Bandage: stale Blender export (run tools/blender/player_arms/bandage.py)');
  }
  const replacements = new Map<Material, MeshPhysicalNodeMaterial>();
  for (const mesh of [wrap, body]) {
    const source = mesh.material;
    if (Array.isArray(source)) throw new Error('Bandage: expected single material');
    mesh.material = replacements.getOrInsertComputed(source, createWeaponMaterial);
  }
  for (const [source, material] of replacements) {
    samplePackedSurface(material);
    source.dispose();
  }
  wrap.material.side = THREE.DoubleSide;
  wrap.geometry.setDrawRange(0, 0);
  wrap.frustumCulled = false;
  body.frustumCulled = false;
  const roll = new THREE.Group();
  roll.position.copy(body.position);
  body.position.set(0, 0, 0);
  roll.add(body);
  // Keep the authored axle aligned with the gripping fingers and the strip's
  // width. Spin the body about its own X axle at runtime.
  roll.visible = false;
  // Twelve curved sections: a tensioned free span, then a sleeve-hugging
  // arc. No diagonal polygon cutting straight through the other arm.
  const geometry = new THREE.BufferGeometry();
  const uv = new Float32Array(26 * 2);
  const index: number[] = [];
  for (let i = 0; i <= 12; i++) {
    uv[i * 4 + 1] = uv[i * 4 + 3] = (i / 12) * (0.2 / BANDAGE_TILE); // about 20 cm of free cloth
    uv[i * 4 + 2] = BANDAGE_STRIP_U;
    if (i < 12) {
      const k = i * 2;
      index.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    }
  }
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(26 * 3), 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(26 * 3), 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geometry.setIndex(index);
  const tail = new THREE.Mesh(geometry, wrap.material);
  tail.frustumCulled = false;
  tail.visible = false;
  return {
    wrap,
    roll,
    body,
    tail,
    dispose(): void {
      const textures = new Set<THREE.Texture>();
      for (const mat of new Set([wrap.material, body.material])) {
        for (const value of Object.values(mat as object)) if (isTexture(value)) textures.add(value);
        mat.dispose();
      }
      for (const tex of textures) {
        const image: unknown = tex.source.data;
        if (isClosable(image)) image.close();
        tex.dispose();
      }
      wrap.geometry.dispose();
      body.geometry.dispose();
      geometry.dispose();
    },
  };
}
