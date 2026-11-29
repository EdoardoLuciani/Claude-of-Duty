import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { Renderer } from 'three/webgpu';

import { disposeMaterials } from '../core/dispose-materials.ts';
import { isGroup, isMesh } from '../core/three-guards.ts';
import { loadWeaponGLTF } from './asset-loader.ts';
import { convertWeaponScene, type WeaponSceneMaterials } from './asset-material.ts';
import {
  fittedMuzzleModel,
  FOREGRIP_IDS,
  isAttachmentConfig,
  MUZZLE_MODELS,
  OPTIC_IDS,
  OPTICS,
  RAIL_IDS,
  RAIL_MODULES,
  SLOTS,
  type AttachmentConfig,
  type ForegripId,
  type MuzzleModel,
  type OpticId,
  type RailId,
} from './attachment-rules.ts';
import { requiredNode } from './authored-model.ts';
import { WEAPON_DEFS, type WeaponId } from './defs.ts';
import { railOffset } from './rail-slots.ts';
import type { WeaponEntry, WeaponModelRecord } from './runtime-types.ts';

/** The owned asset releases shared geometry and finishes; instances never do. */
function disposeAttachmentAsset(scene: THREE.Group, finishes: WeaponSceneMaterials): void {
  scene.removeFromParent();
  const geometries = new Set<THREE.BufferGeometry>();
  scene.traverse((node): void => {
    node.dispose();
    if (isMesh(node)) geometries.add(node.geometry);
  });
  for (const geometry of geometries) geometry.dispose();
  disposeMaterials(finishes);
}

/** One owned asset; mounted/inspection instances borrow its geometry and finishes. */
function makeOpticModel(
  gltf: GLTF,
  id: OpticId
): {
  scene: THREE.Group;
  mount: THREE.Vector3;
  sight: THREE.Vector3;
  dispose(): void;
} {
  const scene = gltf.scene;
  scene.updateMatrixWorld(true);
  const mount = requiredNode(scene, 'MOUNT_base').getWorldPosition(new THREE.Vector3());
  const sight = requiredNode(scene, 'SOCKET_sight').getWorldPosition(new THREE.Vector3());
  const { glass } = OPTICS[id];
  const finishes = convertWeaponScene(scene, (source, material): void => {
    if (!source.name.startsWith(glass.prefix)) return;
    material.transmission = 0;
    material.transparent = true;
    material.opacity = glass.opacity;
    material.depthWrite = false;
    material.side = THREE.DoubleSide;
    if (glass.tint) {
      material.color.setRGB(...glass.tint.rgb);
      material.metalness = 0;
      material.roughness = glass.tint.roughness;
      material.specularIntensity = glass.tint.specularIntensity;
    }
  });
  return { scene, mount, sight, dispose: (): void => disposeAttachmentAsset(scene, finishes) };
}
type OpticModel = ReturnType<typeof makeOpticModel>;

/** Owned rigid attachment with an authored `SOCKET_mount` and primary output socket. */
function makeRigidAttachment(
  gltf: GLTF,
  output: string | null = null
): {
  scene: THREE.Group;
  mount: THREE.Vector3;
  output: string | null;
  dispose(): void;
} {
  const scene = gltf.scene;
  scene.updateMatrixWorld(true);
  const mount = requiredNode(scene, 'SOCKET_mount').getWorldPosition(new THREE.Vector3());
  if (output !== null) requiredNode(scene, output);
  const finishes = convertWeaponScene(scene);
  return {
    scene,
    mount,
    output,
    dispose: (): void => disposeAttachmentAsset(scene, finishes),
  };
}
type RigidAttachmentModel = ReturnType<typeof makeRigidAttachment>;

/** Loaded assets keyed by attachment id (or muzzle model). Missing assets are unavailable. */
export type AttachmentAssets = Partial<
  Record<OpticId, OpticModel> & Record<RailId | MuzzleModel | ForegripId, RigidAttachmentModel>
>;

/** Load every attachment in parallel; a failure only makes that attachment unavailable. */
export async function loadAttachments(
  renderer: Pick<Renderer, 'hasFeature'>
): Promise<AttachmentAssets> {
  const assets: AttachmentAssets = {};
  const load = async <K extends keyof AttachmentAssets>(
    id: K,
    make: (gltf: GLTF) => Required<AttachmentAssets>[K]
  ): Promise<void> => {
    try {
      assets[id] = make(await loadWeaponGLTF(renderer, `models/attachments/${id}.runtime.glb`));
    } catch (err: unknown) {
      console.error(`[weapons] ${id} attachment load failed`, err);
    }
  };
  await Promise.all([
    ...OPTIC_IDS.map((id): Promise<void> =>
      load(id, (gltf): OpticModel => makeOpticModel(gltf, id))
    ),
    ...RAIL_IDS.map((id): Promise<void> =>
      load(id, (gltf): RigidAttachmentModel => {
        if (RAIL_MODULES[id].flashlight) requiredNode(gltf.scene, 'SOCKET_flashlight');
        return makeRigidAttachment(gltf, 'SOCKET_laser');
      })
    ),
    ...FOREGRIP_IDS.map((id): Promise<void> =>
      load(id, (gltf): RigidAttachmentModel => makeRigidAttachment(gltf))
    ),
    ...MUZZLE_MODELS.map((id): Promise<void> =>
      load(id, (gltf): RigidAttachmentModel => makeRigidAttachment(gltf, 'SOCKET_muzzle'))
    ),
  ]);
  return assets;
}

type SlotAsset = keyof AttachmentAssets;

/** The asset a slot mounts: a muzzle id mounts its weapon's fitted model. Null keeps the
 * base weapon; undefined means no verified fit. */
function slotAsset(
  id: WeaponId,
  slot: (typeof SLOTS)[number],
  config: AttachmentConfig
): SlotAsset | null | undefined {
  return slot === 'muzzle' ? fittedMuzzleModel(id, config.muzzle) : config[slot];
}

/** Whether every installed slot's asset loaded; fit validity is `isAttachmentConfig`. */
export function hasAttachmentAssets(
  id: WeaponId,
  config: AttachmentConfig,
  assets: AttachmentAssets
): boolean {
  for (const slot of SLOTS) {
    const asset = slotAsset(id, slot, config);
    if (asset !== null && (asset === undefined || assets[asset] === undefined)) return false;
  }
  return true;
}

/** Mounted instance groups, one per slot; an empty group has no parent. */
interface AttachmentMounts {
  opticGroup: THREE.Group;
  railGroup: THREE.Group;
  muzzleGroup: THREE.Group;
  foregripGroup: THREE.Group;
}

function releaseAttachmentMount(group: THREE.Group): void {
  group.removeFromParent();
  group.traverse((node): void => node.dispose());
  group.clear();
}

/** Release instance transforms only; geometry/finishes stay with the owned assets. */
export function releaseAttachmentMounts(mounts: AttachmentMounts): void {
  for (const slot of SLOTS) releaseAttachmentMount(mounts[`${slot}Group`]);
}

/** Release the mounts copied along with a configured weapon scene clone. */
export function releaseClonedMounts(root: THREE.Object3D): void {
  for (const slot of SLOTS) {
    const group = root.getObjectByName(`${slot}_attachment`);
    if (isGroup(group)) releaseAttachmentMount(group);
  }
}

/** Slots whose fit can swap authored hardware, with the def flag that enables it. */
const REPLACED: Partial<
  Record<keyof AttachmentConfig, readonly ['removableIrons' | 'removableMuzzleDevice', string]>
> = {
  optic: ['removableIrons', 'IRON_sights'],
  muzzle: ['removableMuzzleDevice', 'MUZZLE_device'],
};

/** Attachments that also replace the authored `<part>_removed` hardware left when the bare
 * part comes off: the brake threads on in place of the suppressor adapter. */
const REPLACES_REMOVED_PART: Partial<Record<SlotAsset, true>> = { m4_72: true };

type SlotVisuals = { bare: THREE.Object3D; fitted: THREE.Object3D | undefined };

/** Authored hardware whose visibility follows the slot, excluding permanent parts. */
export function slotVisuals(
  model: WeaponModelRecord,
  slot: (typeof SLOTS)[number]
): SlotVisuals | undefined {
  const replaced = REPLACED[slot];
  if (!replaced) return;
  const [flag, name] = replaced;
  if (!WEAPON_DEFS[model.id][flag]) return;
  return {
    bare: requiredNode(model.scene, name),
    fitted: model.scene.getObjectByName(`${name}_removed`),
  };
}

/** Stage one slot's instance on the weapon's authored `MOUNT_<slot>`, with the asset's
 * mount datum on its rail slot (`railOffset`), and resolve its output socket (if any).
 * Every slot seats the same way: physical grooves, never a seating correction.
 * Mount-local instances keep slide/cover/bone animation authoritative. Nothing is attached here. */
function stageMount(
  model: WeaponModelRecord,
  slot: (typeof SLOTS)[number],
  id: SlotAsset | null,
  assets: AttachmentAssets
): { group: THREE.Group; parent: THREE.Object3D | null; socket: THREE.Object3D | null } {
  const group = new THREE.Group();
  group.name = `${slot}_attachment`;
  if (id === null) return { group, parent: null, socket: null };
  const asset = assets[id];
  if (!asset) throw new Error(`[weapons] ${id} asset unavailable`);
  // Look the node up under this rig, not the source: inspection mounts on a clone.
  const parent = requiredNode(model.root, `MOUNT_${slot}`);
  group.position.z = -railOffset(model.id, id);
  const instance = asset.scene.clone(true);
  instance.position.sub(asset.mount);
  group.add(instance);
  const socket = 'output' in asset && asset.output ? requiredNode(instance, asset.output) : null;
  return { group, parent, socket };
}

/** Shared gameplay/inspection mount solver, run only when configuration changes.
 * Every asset/datum is validated before anything is attached or hidden. */
export function mountAttachments(
  model: WeaponModelRecord,
  config: AttachmentConfig,
  assets: AttachmentAssets
): AttachmentMounts & {
  laserEmitter: THREE.Object3D | null;
  flashlightEmitter: THREE.Object3D | null;
  muzzleSocket: THREE.Object3D | null;
  mountedOptic: WeaponEntry['mountedOptic'];
  sight: THREE.Vector3;
} {
  const opticId = config.optic;
  if (!isAttachmentConfig(config, model.id))
    throw new Error(`[weapons] incompatible attachments: ${model.id} ${JSON.stringify(config)}`);
  // isAttachmentConfig guarantees a fitted model for any installed muzzle attachment.
  const assetOf = (slot: (typeof SLOTS)[number]): SlotAsset | null =>
    slotAsset(model.id, slot, config) ?? null;
  const opticSlot = stageMount(model, 'optic', assetOf('optic'), assets);
  const rail = stageMount(model, 'rail', assetOf('rail'), assets);
  const muzzle = stageMount(model, 'muzzle', assetOf('muzzle'), assets);
  const grip = stageMount(model, 'foregrip', assetOf('foregrip'), assets);
  const flashlightEmitter =
    config.rail !== null && RAIL_MODULES[config.rail].flashlight
      ? requiredNode(rail.group, 'SOCKET_flashlight')
      : null;
  const opticAsset = opticId && assets[opticId];
  const visuals = SLOTS.map((slot): SlotVisuals | undefined => slotVisuals(model, slot));
  let mountedOptic: WeaponEntry['mountedOptic'] = null;
  const sight = new THREE.Vector3().fromArray(model.nodes.sight);
  if (opticId !== null && opticAsset && opticSlot.parent) {
    // Only the ADS datum is resolved in the weapon frame, from the rest-pose mount transform
    // (including orientation). Never the live pose: a slide or bolt may be mid-animation.
    const transform = model.opticMountRest;
    if (!transform) throw new Error(`[weapons] ${model.id} has no optic mount`);
    mountedOptic = {
      mount: opticSlot.parent,
      sight: opticAsset.sight.clone().sub(opticAsset.mount).add(opticSlot.group.position),
      optic: OPTICS[opticId].optic,
    };
    sight.copy(mountedOptic.sight).applyMatrix4(transform);
  }
  // Staging succeeded: attach instances and switch the slot hardware.
  opticSlot.parent?.add(opticSlot.group);
  rail.parent?.add(rail.group);
  muzzle.parent?.add(muzzle.group);
  grip.parent?.add(grip.group);
  for (const [i, slot] of SLOTS.entries()) {
    const nodes = visuals[i];
    if (!nodes) continue;
    const asset = assetOf(slot);
    nodes.bare.visible = asset === null;
    if (nodes.fitted) nodes.fitted.visible = asset !== null && !REPLACES_REMOVED_PART[asset];
  }
  return {
    opticGroup: opticSlot.group,
    railGroup: rail.group,
    muzzleGroup: muzzle.group,
    foregripGroup: grip.group,
    laserEmitter: rail.socket,
    flashlightEmitter,
    muzzleSocket: muzzle.socket,
    mountedOptic,
    sight,
  };
}

/** Commit a fully staged mount atomically: instances, sockets and the ADS datum. */
export function configureWeaponAttachments(
  entry: WeaponEntry,
  config: AttachmentConfig,
  assets: AttachmentAssets
): void {
  const mounted = mountAttachments(entry.model, config, assets);
  releaseAttachmentMounts(entry);
  entry.opticGroup = mounted.opticGroup;
  entry.railGroup = mounted.railGroup;
  entry.muzzleGroup = mounted.muzzleGroup;
  entry.foregripGroup = mounted.foregripGroup;
  const motion = config.foregrip === null ? null : (entry.foregripMotions[config.foregrip] ?? null);
  if (motion !== entry.foregripMotion) entry.foregripMotion?.cancelRegrip();
  entry.foregripMotion = motion;
  entry.laserEmitter = mounted.laserEmitter;
  entry.flashlightEmitter = mounted.flashlightEmitter;
  entry.muzzleSocket = mounted.muzzleSocket ?? entry.baseMuzzleSocket;
  entry.mountedOptic = mounted.mountedOptic;
  entry.sight.copy(mounted.sight);
  const { def } = entry;
  entry.eyeRelief = (config.optic && def.fits?.optic?.[config.optic]?.eyeRelief) ?? def.eyeRelief;
}
