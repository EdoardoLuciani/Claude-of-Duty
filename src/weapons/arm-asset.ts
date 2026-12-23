import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

import { isClosable } from '../core/guards.ts';
import { isSkinnedMesh, isTexture } from '../core/three-guards.ts';
import { addArmBloodCoordinates, createArmBlood } from './arm-blood.ts';
import { createArmSurfaceMaterial } from './arm-surfaces.ts';
import { loadWeaponGLTF } from './asset-loader.ts';
import type { Arm } from './hands.ts';

type ArmSkinnedMesh = THREE.SkinnedMesh<THREE.BufferGeometry, THREE.Material | THREE.Material[]>;
export interface ArmAsset {
  meshes: ArmSkinnedMesh[];
  blood: ReturnType<typeof createArmBlood>;
  dispose(): void;
}

export const ARMS_URL = 'models/player/arms.glb';

/** Owned by a Viewmodel, never a global cache: disposal/restart stays local. */
export async function loadArmAsset(
  renderer: Parameters<typeof loadWeaponGLTF>[0]
): Promise<ArmAsset> {
  const gltf = await loadWeaponGLTF(renderer, ARMS_URL);
  gltf.scene.updateMatrixWorld(true);
  const meshes: ArmSkinnedMesh[] = [];
  const blood = createArmBlood();
  gltf.scene.traverse((object): void => {
    if (isSkinnedMesh(object)) meshes.push(object);
  });
  const first = meshes.at(0);
  if (!first) throw new Error('Player arms: no deformation meshes in arms.glb');
  const names = first.skeleton.bones.map((bone): string => bone.name);
  const sources: THREE.MeshPhysicalMaterial[] = [];
  const pieces: THREE.BufferGeometry[] = [];
  for (const mesh of meshes) {
    if (
      mesh.skeleton.bones.some((bone, i): boolean => bone.name !== names[i]) ||
      mesh.skeleton.bones.length !== names.length
    )
      throw new Error('Player arms: inconsistent exported bone order');
    const index = mesh.geometry.index;
    if (!index) throw new Error('Player arms: expected indexed Blender geometry');
    for (const name of ['skinWeight', 'skinIndex', 'tangent'])
      if (!mesh.geometry.hasAttribute(name))
        throw new Error(`Player arms: missing ${name} on ${mesh.name}`);
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    // Match native submissions: arrays select indexed groups; a single material
    // ignores groups. Both are clipped by the geometry's authored draw range.
    const groups = Array.isArray(mesh.material)
      ? mesh.geometry.groups
      : [{ start: 0, count: index.count, materialIndex: 0 }];
    const range = mesh.geometry.drawRange;
    for (const group of groups) {
      const source = materials[group.materialIndex ?? 0] as THREE.Material | undefined;
      if (!source) throw new Error(`Player arms: missing group material on ${mesh.name}`);
      const start = Math.max(0, range.start, group.start);
      const end = Math.min(index.count, range.start + range.count, group.start + group.count);
      if (!source.visible || end <= start) continue;
      const surface = sources.length;
      if (!(source instanceof THREE.MeshPhysicalMaterial))
        throw new Error('Player arms: expected physical material');
      sources.push(source);
      const geometry = mesh.geometry.clone();
      geometry.setIndex(new THREE.BufferAttribute(index.array.slice(start, end), 1));
      geometry.clearGroups();
      geometry.setDrawRange(0, Infinity);
      geometry.applyMatrix4(mesh.matrixWorld);
      // Atlas UVs are UDIM tiles: whole U steps name the texture layer. A separate
      // attribute would exceed WebGPU's eight vertex buffers.
      const atlas = geometry.getAttribute('uv');
      for (let i = 0; i < atlas.count; i++) atlas.setX(i, atlas.getX(i) + surface);
      pieces.push(geometry);
    }
  }
  if (!pieces.length) throw new Error('Player arms: no rendered deformation surfaces');
  const material = createArmSurfaceMaterial(sources, blood);
  // three returns null for incompatible attribute sets; its types omit that.
  const geometry = mergeGeometries(pieces, false) as THREE.BufferGeometry | null;
  for (const piece of pieces) piece.dispose();
  if (!geometry) throw new Error('Player arms: incompatible deformation geometry');
  const merged = new THREE.SkinnedMesh(geometry, material);
  merged.name = 'Player_arm';
  merged.skeleton = first.skeleton;
  const skeletons = new Set(meshes.map((mesh): THREE.Skeleton => mesh.skeleton));
  // The merged source retains just one skeleton for bone-name validation. Each
  // gameplay hand still creates its own skeleton and transformed geometry below.
  skeletons.delete(merged.skeleton);
  for (const skeleton of skeletons) skeleton.dispose();
  const textures = new Set<THREE.Texture>();
  const sourceMaterials = new Set(
    meshes.flatMap((mesh): THREE.Material[] =>
      Array.isArray(mesh.material) ? mesh.material : [mesh.material]
    )
  );
  for (const source of sourceMaterials) {
    for (const value of Object.values(source)) if (isTexture(value)) textures.add(value);
    source.dispose();
  }
  const images = new Set<{ close(): void }>();
  for (const texture of textures) {
    if (isClosable(texture.source.data)) images.add(texture.source.data);
    texture.dispose();
  }
  for (const image of images) image.close();
  for (const mesh of meshes) mesh.geometry.dispose();
  meshes.splice(0, meshes.length, merged);
  return {
    meshes,
    blood,
    dispose(): void {
      const geometries = new Set<THREE.BufferGeometry>();
      const materials = new Set<THREE.Material>();
      const textures = new Set<THREE.Texture>();
      const skeletons = new Set<THREE.Skeleton>();
      for (const mesh of meshes) {
        geometries.add(mesh.geometry);
        skeletons.add(mesh.skeleton);
        for (const mat of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
          materials.add(mat);
          for (const value of Object.values(mat as object)) {
            if (isTexture(value)) textures.add(value);
          }
        }
      }
      blood.texture.dispose();
      for (const g of geometries) g.dispose();
      for (const s of skeletons) s.dispose();
      for (const m of materials) m.dispose();
      const images = new Set<{ close(): void }>();
      for (const t of textures) {
        if (isClosable(t.source.data)) images.add(t.source.data);
        t.dispose();
      }
      // Texture clones can share decoded ImageBitmaps. GPU disposal does not
      // release them, and each owned bitmap must be closed only once.
      for (const image of images) image.close();
      meshes.length = 0;
    },
  };
}

/** Rebind Blender weights to the gameplay contact rig in its neutral pose. */
export function bindArmAsset(arm: Arm, asset: Pick<ArmAsset, 'meshes'>): void {
  const first = asset.meshes.at(0);
  if (!first) throw new Error('Player arms: no deformation meshes to bind');
  const controls = arm.controls;
  const oldPose = arm.pose;
  arm.upperPivot.position.set(0, 0, 0.63 * arm.scale);
  arm.forePivot.position.set(0, 0, 0.3 * arm.scale);
  arm.upperPivot.quaternion.identity();
  arm.forePivot.quaternion.identity();
  arm.hand.position.set(0, 0, 0);
  arm.hand.quaternion.identity();
  arm.elbowFlex.position.copy(arm.forePivot.position);
  arm.elbowFlex.quaternion.identity();
  arm.wristFlex.position.set(0, 0, 0);
  arm.wristFlex.quaternion.identity();
  for (const f of arm.fingers) for (const j of f.joints) j.rotation.set(0, 0, 0);
  arm.thumb.root.rotation.set(0, -0.95, 0);
  for (const j of arm.thumb.joints) j.rotation.set(0, 0, 0);
  arm.updateFlex();
  arm.root.updateWorldMatrix(true, true);
  // Source vertices are in authoring world space. Bring them into the arm's
  // bind space; reflecting positions also requires reversing triangle winding.
  const transform = new THREE.Matrix4();
  const scale = new THREE.Matrix4().makeScale(
    arm.side < 0 ? arm.scale : -arm.scale,
    arm.scale,
    arm.scale
  );
  const names = first.skeleton.bones.map((b): string => b.name);
  const bones = names.map((name: string): THREE.Bone => {
    const control = controls[name] as THREE.Bone | undefined;
    if (!control) throw new Error(`Player arms: unknown Blender bone ${name}`);
    return control;
  });
  const skeleton = new THREE.Skeleton(
    bones,
    bones.map((b): THREE.Matrix4 => b.matrixWorld.clone().invert())
  );
  arm.skeleton = skeleton;
  for (const source of asset.meshes) {
    if (
      source.skeleton.bones.length !== names.length ||
      source.skeleton.bones.some((b, i): boolean => b.name !== names[i])
    ) {
      throw new Error('Player arms: inconsistent exported bone order');
    }
    const geometry = source.geometry.clone();
    addArmBloodCoordinates(geometry, source, arm.side);
    transform.multiplyMatrices(scale, source.matrixWorld);
    geometry.applyMatrix4(transform);
    if (arm.side > 0) {
      const index = geometry.index;
      if (!index) throw new Error('Player arms: expected indexed Blender geometry');
      for (let i = 0; i < index.count; i += 3) {
        const a = index.getX(i);
        index.setX(i, index.getX(i + 2));
        index.setX(i + 2, a);
      }
      // The reflected frame keeps the baked normals only with its handedness reversed.
      const tangent = geometry.getAttribute('tangent');
      for (let i = 0; i < tangent.count; i++) tangent.setW(i, -tangent.getW(i));
    }
    const mesh = new THREE.SkinnedMesh(geometry, source.material);
    mesh.name = `${arm.root.name}-${source.name}`;
    mesh.frustumCulled = false;
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    arm.root.add(mesh);
    mesh.updateWorldMatrix(true, false);
    mesh.bind(skeleton, mesh.matrixWorld);
    arm.skins.push(mesh);
  }
  arm.setPose(oldPose);
}
