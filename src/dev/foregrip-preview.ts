import * as THREE from 'three';

import fits from '../../tools/blender/foregrips/fit-review.json' with { type: 'json' };
import { disposeMaterials } from '../core/dispose-materials.ts';
import { hasOwn } from '../core/guards.ts';
import { isMesh } from '../core/three-guards.ts';
import { loadWeaponGLTF } from '../weapons/asset-loader.ts';
import { convertWeaponScene } from '../weapons/asset-material.ts';
import { PICATINNY_PITCH } from '../weapons/attachments.ts';
import { requiredNode } from '../weapons/authored-model.ts';
import type { WeaponId } from '../weapons/defs.ts';
import type { WeaponEntry } from '../weapons/runtime-types.ts';

const FIT_MODELS = {
  rifle: 'm4',
  shotgun: 'm590',
  lmg: 'evolys',
  mcx: 'mcx',
  smg: 'mpx',
  sniper: 'ax338',
} as const satisfies Partial<Record<WeaponId, keyof typeof fits>>;

/** Capture-only: preview the verified held poses without adding a purchasable fit.
 * Unreviewed transitions still show the stock hand path for clearance diagnosis. */
export async function mountForegripPreview(
  entry: WeaponEntry,
  viewRig: THREE.Object3D,
  renderer: Parameters<typeof loadWeaponGLTF>[0]
): Promise<void> {
  const id = entry.id;
  if (!hasOwn(FIT_MODELS, id)) throw new Error(`[capture] ${id} has no DD Vertical seat`);
  const candidate = fits[FIT_MODELS[id]].dd_vertical;
  if ('poseFrom' in candidate && candidate.poseFrom !== 'm4') {
    throw new Error(`[capture] unknown foregrip pose source for ${id}: ${candidate.poseFrom}`);
  }
  const fit = 'poseFrom' in candidate ? { ...fits.m4.dd_vertical, ...candidate } : candidate;
  const { pose } = fit;
  const mount = requiredNode(entry.model.root, 'MOUNT_foregrip');
  if (mount.getObjectByName('dd-vertical-preview')) return;

  const { scene } = await loadWeaponGLTF(renderer, 'models/attachments/dd_vertical.runtime.glb');
  const socket = requiredNode(scene, 'SOCKET_mount').getWorldPosition(new THREE.Vector3());
  const materials = convertWeaponScene(scene, undefined, true);
  const release = (): void => {
    scene.removeFromParent();
    scene.traverse((object): void => {
      if (isMesh(object)) object.geometry.dispose();
      object.dispose();
    });
    disposeMaterials(materials);
  };
  if (entry.group.parent !== viewRig || mount.getObjectByName('dd-vertical-preview')) {
    release();
    return;
  }
  scene.name = 'dd-vertical-preview';
  scene.position.set(0, fit.inset, -fit.slot * PICATINNY_PITCH).sub(socket);
  mount.add(scene);

  const animation = entry.animation;
  animation.reset();
  // Convert the authored rig-space hand into the seat's rest frame. The seat
  // follows the M590 forend under Pump, independently of the receiver and laser.
  const toView = new THREE.Matrix4();
  const wrist = mount.worldToLocal(
    entry.model.root.localToWorld(new THREE.Vector3().fromArray(fit.position))
  );
  const rotation = mount
    .getWorldQuaternion(new THREE.Quaternion())
    .invert()
    .multiply(entry.model.root.getWorldQuaternion(new THREE.Quaternion()))
    .multiply(new THREE.Quaternion().fromArray(fit.quaternion));

  const update = animation.update.bind(animation);
  const handTarget = animation.handTarget.bind(animation);
  const applyHands = animation.applyHands.bind(animation);
  const dispose = animation.dispose.bind(animation);
  let held = true;
  animation.update = (...args): void => {
    update(...args);
    const clip = args[1];
    held =
      clip === null ||
      (clip === 'pump' && fit.clips.includes('Pump')) ||
      (clip === 'cycle' && fit.clips.includes('Bolt_Cycle'));
  };
  animation.handTarget = (side, pos, quat): void => {
    if (side !== 'left' || !held) {
      handTarget(side, pos, quat);
      return;
    }
    mount.updateWorldMatrix(true, false);
    toView.copy(viewRig.matrixWorld).invert().multiply(mount.matrixWorld);
    pos.copy(wrist).applyMatrix4(toView);
    quat.setFromRotationMatrix(toView).multiply(rotation).normalize();
  };
  animation.applyHands = (left, right): void => {
    applyHands(left, right);
    if (!held) return;
    for (let i = 0; i < 4; i++) {
      left.fingers[i].root.rotation.set(0, pose.fingerSpread[i], 0);
      for (let j = 0; j < 3; j++) left.fingers[i].joints[j].rotation.set(-pose.fingers[i][j], 0, 0);
    }
    left.thumb.root.rotation.set(pose.thumbBase[0], pose.thumbBase[1], pose.thumbBase[2]);
    for (let j = 0; j < 2; j++) left.thumb.joints[j].rotation.set(-pose.thumb[j], 0, 0);
    left.updateFlex();
  };
  animation.dispose = (): void => {
    release();
    dispose();
  };
}
