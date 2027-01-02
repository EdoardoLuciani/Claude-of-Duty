/** The soldiers' meshes, one file per variant, and the clips they share; see tools/blender/soldiers. */
import * as THREE from 'three';

import type { EngineContext, SystemId } from '../core/context.ts';
import { loadGLTF, prefetchAssets } from '../core/gltf-loader.ts';
import { adoptSurface } from '../core/packed-surface.ts';
import { isSkinnedMesh, isTexture } from '../core/three-guards.ts';
import { type Motion, readMotion } from './puppet.ts';

/** Actor scale per variant. A wave takes them in turn. */
export const VARIANTS = { vanguard: 1, irregular: 0.985, breacher: 1.025 } as const;
export type VariantName = keyof typeof VARIANTS;
export const VARIANT_NAMES = ['vanguard', 'irregular', 'breacher'] as const;
const MOTION = 'models/soldiers/motion.glb';
const url = (name: VariantName): string => `models/soldiers/${name}.glb`;
/** Screen height in pixels below which the next level of detail takes over. */
const LEVEL_PIXELS = [420, 150];

export function prefetchSoldiers(): void {
  prefetchAssets([MOTION, ...VARIANT_NAMES.map(url)]);
}

export interface SoldierModel {
  /** Finest first; all share one skin and material. */
  levels: THREE.BufferGeometry[];
  material: THREE.Material;
  joints: string[];
  inverses: THREE.Matrix4[];
  /** Points of the rifle, in the firing hand's own space. */
  sockets: Map<string, THREE.Vector3>;
}

async function loadSoldier(
  renderer: Parameters<typeof loadGLTF>[0],
  name: VariantName,
  anisotropy: number
): Promise<SoldierModel> {
  const { scene } = await loadGLTF(renderer, url(name)),
    meshes: THREE.SkinnedMesh[] = [];
  for (let mesh; (mesh = scene.getObjectByName(`LOD${meshes.length}`)); meshes.push(mesh))
    if (!isSkinnedMesh(mesh)) throw new Error(`[soldiers] ${name}: expected skinned meshes`);
  const [{ skeleton, material: source }] = meshes;
  if (Array.isArray(source)) throw new Error(`[soldiers] ${name}: expected one material`);
  const material = adoptSurface(source);
  material.name = `ai_${name}`;
  for (const value of Object.values(material)) if (isTexture(value)) value.anisotropy = anisotropy;
  const joints = skeleton.bones.map((bone): string => bone.name),
    hand = skeleton.boneInverses[joints.indexOf('HandR')];
  return {
    levels: meshes.map((m): THREE.BufferGeometry => m.geometry),
    material,
    joints,
    inverses: skeleton.boneInverses,
    sockets: new Map(
      ['muzzle', 'ejection'].map((socket): [string, THREE.Vector3] => {
        const node = scene.getObjectByName(socket);
        if (!node) throw new Error(`[soldiers] ${name}: missing ${socket}`);
        return [socket, node.position.clone().applyMatrix4(hand)];
      })
    ),
  };
}

/** A soldier's look on a set of bones. */
export function dress(
  model: SoldierModel,
  bones: ReadonlyMap<string, THREE.Bone>
): THREE.SkinnedMesh {
  const mesh = new THREE.SkinnedMesh(model.levels[0], model.material);
  mesh.castShadow = mesh.receiveShadow = true;
  // Clips and ragdolls leave the bounds of the bind pose.
  mesh.frustumCulled = false;
  mesh.bind(
    new THREE.Skeleton(
      model.joints.map((name): THREE.Bone => bones.get(name)!),
      model.inverses
    ),
    new THREE.Matrix4()
  );
  return mesh;
}
/** Level of detail for a body `pixels` tall. */
export const levelFor = (pixels: number): number =>
  LEVEL_PIXELS.filter((least): boolean => pixels < least).length;

/** Loads behind the world's props, which hold up boot, and ahead of the weapons. */
export class SoldierSystem {
  readonly models = new Map<VariantName, Promise<SoldierModel>>();
  declare motion: Promise<Motion>;

  static readonly id = 'soldiers';
  static readonly deps: SystemId[] = ['render', 'world'];

  init(ctx: EngineContext): void {
    const { renderer } = ctx.get('render');
    this.motion = loadGLTF(renderer, MOTION).then(readMotion);
    for (const name of VARIANT_NAMES)
      this.models.set(name, loadSoldier(renderer, name, ctx.config.q.anisotropy));
    // The AI awaits these later and reports the failure.
    for (const load of [this.motion, ...this.models.values()]) load.catch((): void => {});
  }
}
