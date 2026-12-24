/**
 * Enemy soldier assets. tools/blender/soldiers/ authors one GLB per variant: a skinned mesh
 * per level of detail over one baked material, plus empties marking the rifle's working points.
 */
import * as THREE from 'three';
import { texture } from 'three/tsl';
import { MeshStandardNodeMaterial } from 'three/webgpu';

import type { EngineContext, SystemId } from '../core/context.ts';
import { disposeMaterials } from '../core/dispose-materials.ts';
import { loadGLTF, prefetchGLTFs } from '../core/gltf-loader.ts';
import { hasOwn } from '../core/guards.ts';
import { isSkinnedMesh, isTexture } from '../core/three-guards.ts';
import { RIG } from './rig.ts';

/** Actor scale per variant; every variant shares the rig. */
export const VARIANTS = { vanguard: 1, irregular: 0.985, breacher: 1.025 };
export type VariantName = keyof typeof VARIANTS;
export const VARIANT_NAMES = Object.keys(VARIANTS).filter((name): name is VariantName =>
  hasOwn(VARIANTS, name)
);
export function resolveVariantName(name: string): VariantName {
  return hasOwn(VARIANTS, name) ? name : 'vanguard';
}

const soldierUrl = (name: VariantName): string => `models/soldiers/${name}.glb`;
/** Boot-only: start the downloads the soldier system claims in init. */
export function prefetchSoldiers(): void {
  prefetchGLTFs(VARIANT_NAMES.map(soldierUrl));
}

type Vec3 = [number, number, number];
/** Working points of the carried rifle, in actor bind space. */
interface SoldierWeapon {
  muzzle: Vec3;
  foregrip: Vec3;
  magBottom: Vec3;
  ejection: Vec3;
}
export interface SoldierModel {
  /** Finest first; all share vertex layout, skin and material. */
  levels: THREE.BufferGeometry[];
  material: THREE.Material;
  weapon: SoldierWeapon;
  scale: number;
}

/** Screen height in pixels below which the next level takes over. */
const LEVEL_PIXELS = [420, 150];
/** A level is kept until the actor is this far past its threshold, so it never flickers. */
const LEVEL_SLACK = 1.12;

/** Level for an actor `pixels` tall that currently shows level `current`. */
export function soldierLevel(pixels: number, current: number): number {
  let level = 0;
  for (let i = 0; i < LEVEL_PIXELS.length; i++) {
    const limit = current > i ? LEVEL_PIXELS[i] * LEVEL_SLACK : LEVEL_PIXELS[i];
    if (pixels < limit) level = i + 1;
  }
  return level;
}

async function loadSoldier(
  renderer: Parameters<typeof loadGLTF>[0],
  name: VariantName,
  anisotropy: number
): Promise<SoldierModel> {
  const { scene } = await loadGLTF(renderer, soldierUrl(name));
  const point = (socket: string): Vec3 => {
    const node = scene.getObjectByName(socket);
    if (!node) throw new Error(`[ai] ${name}: missing socket ${socket}`);
    return node.position.toArray();
  };
  const levels: THREE.BufferGeometry[] = [];
  let material: MeshStandardNodeMaterial | null = null;
  for (let mesh; (mesh = scene.getObjectByName(`LOD${levels.length}`));) {
    if (!isSkinnedMesh(mesh) || Array.isArray(mesh.material))
      throw new Error(`[ai] ${name}: expected one skinned draw per level`);
    // The exporter orders joints its own way; the runtime skeleton follows RIG.
    const joints = mesh.skeleton.bones.map((bone): number => RIG.names.indexOf(bone.name));
    const skin = mesh.geometry.getAttribute('skinIndex');
    for (let i = 0; i < skin.array.length; i++) skin.array[i] = joints[skin.array[i]];
    mesh.skeleton.dispose();
    levels.push(mesh.geometry);
    if (!material) {
      material = new MeshStandardNodeMaterial().copy(mesh.material);
      material.name = `ai_${name}`;
      for (const value of Object.values(material))
        if (isTexture(value)) value.anisotropy = anisotropy;
      // Three binds a packed map once per use, which overruns the texture limit on Ultra.
      const packed = texture(material.roughnessMap!);
      material.aoNode = packed.r;
      material.roughnessNode = packed.g;
      material.metalnessNode = packed.b;
    }
    mesh.material.dispose();
  }
  if (!material) throw new Error(`[ai] ${name}: no levels of detail`);
  return {
    levels,
    material,
    weapon: {
      muzzle: point('muzzle'),
      foregrip: point('foregrip'),
      magBottom: point('magBottom'),
      ejection: point('ejection'),
    },
    scale: VARIANTS[name],
  };
}

/** Queues the soldier parses behind the world's props, which hold up boot, and ahead of the
 * weapons, which close the shared loader. */
export class SoldierSystem {
  readonly models: Map<VariantName, Promise<SoldierModel>> = new Map();

  static readonly id = 'soldiers';
  static readonly deps: SystemId[] = ['render', 'world'];

  init(ctx: EngineContext): void {
    const { renderer } = ctx.get('render');
    for (const name of VARIANT_NAMES) {
      const model = loadSoldier(renderer, name, ctx.config.q.anisotropy);
      model.catch((): void => {}); // The AI system awaits it later and reports the failure.
      this.models.set(name, model);
    }
  }

  async dispose(): Promise<void> {
    for (const result of await Promise.allSettled(this.models.values())) {
      if (result.status === 'rejected') continue;
      const { levels, material } = result.value;
      for (const geometry of levels) geometry.dispose();
      disposeMaterials({
        materials: new Set([material]),
        textures: new Set(Object.values(material).filter(isTexture)),
      });
    }
    this.models.clear();
  }
}
