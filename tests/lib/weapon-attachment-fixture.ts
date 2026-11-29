import * as THREE from 'three';

import type { AttachmentAssets } from '../../src/weapons/attachments.ts';
import { requiredNode } from '../../src/weapons/authored-model.ts';
import { WEAPON_DEFS, type WeaponId } from '../../src/weapons/defs.ts';
import type { WeaponEntry, WeaponModelRecord } from '../../src/weapons/runtime-types.ts';
import { fixture } from './fixture.ts';

type Assets = Required<AttachmentAssets>;

/** Named empty datums, as authored in attachment and weapon GLBs. */
export function datums(...names: string[]): THREE.Group {
  const scene = new THREE.Group();
  for (const name of names) scene.add(Object.assign(new THREE.Object3D(), { name }));
  return scene;
}

function datum(scene: THREE.Object3D, name: string): THREE.Vector3 {
  scene.updateMatrixWorld(true);
  return requiredNode(scene, name).getWorldPosition(new THREE.Vector3());
}

/** Owned optic record without a GLB: `MOUNT_base` and `SOCKET_sight` datums. */
export function opticAsset(scene = datums('MOUNT_base', 'SOCKET_sight')): Assets['railway'] {
  const mount = datum(scene, 'MOUNT_base');
  return { scene, mount, sight: datum(scene, 'SOCKET_sight'), output: null, dispose(): void {} };
}

/** Owned rigid record: `SOCKET_mount` plus any gameplay output socket. */
export function rigidAsset(
  output?: 'SOCKET_laser' | 'SOCKET_muzzle',
  scene = output ? datums('SOCKET_mount', output) : datums('SOCKET_mount')
): Assets['laser'] {
  return {
    scene,
    mount: datum(scene, 'SOCKET_mount'),
    output: output ?? null,
    dispose(): void {},
  };
}

/** Rail module with both laser and flashlight emitters, like the TLR RM1. */
export function laserLightAsset(): Assets['tlr_rm1'] {
  return rigidAsset('SOCKET_laser', datums('SOCKET_mount', 'SOCKET_laser', 'SOCKET_flashlight'));
}

/** Attachment fields of a weapon entry whose scene has every mount and removable part. */
export function mountableWeapon(
  id: WeaponId
): Pick<
  WeaponEntry,
  | 'model'
  | 'eyeRelief'
  | 'opticGroup'
  | 'railGroup'
  | 'muzzleGroup'
  | 'foregripGroup'
  | 'foregripMotion'
  | 'foregripMotions'
  | 'baseMuzzleSocket'
  | 'muzzleSocket'
  | 'laserEmitter'
  | 'flashlightEmitter'
  | 'mountedOptic'
  | 'sight'
> {
  const scene = datums(
    'IRON_sights',
    'MUZZLE_device',
    'MOUNT_optic',
    'MOUNT_rail',
    'MOUNT_muzzle',
    'MOUNT_foregrip',
    'SOCKET_muzzle'
  );
  const model = fixture<WeaponModelRecord>({
    scene,
    root: scene,
    opticMountRest: new THREE.Matrix4(),
    nodes: fixture<WeaponModelRecord['nodes']>({ sight: [0, 0.14, 0.03] }),
  });
  const muzzleSocket = requiredNode(scene, 'SOCKET_muzzle');
  // The record union rejects a WeaponId-typed literal; assign it on the fixture instead.
  model.id = id;
  return {
    model,
    eyeRelief: WEAPON_DEFS[id].eyeRelief,
    opticGroup: new THREE.Group(),
    railGroup: new THREE.Group(),
    muzzleGroup: new THREE.Group(),
    foregripGroup: new THREE.Group(),
    foregripMotion: null,
    foregripMotions: {},
    baseMuzzleSocket: muzzleSocket,
    muzzleSocket,
    laserEmitter: null,
    flashlightEmitter: null,
    mountedOptic: null,
    sight: new THREE.Vector3(),
  };
}
