import * as THREE from 'three';

import transitions from '../../tools/blender/foregrips/dd-vertical-transitions.json' with { type: 'json' };
import fits from '../../tools/blender/foregrips/fit-review.json' with { type: 'json' };
import { hasOwn } from '../core/guards.ts';
import { loadWeaponGLTF } from '../weapons/asset-loader.ts';
import { convertWeaponScene } from '../weapons/asset-material.ts';
import { disposeAttachmentAsset, PICATINNY_PITCH } from '../weapons/attachments.ts';
import { requiredNode } from '../weapons/authored-model.ts';
import type { WeaponId } from '../weapons/defs.ts';
import type { WeaponEntry } from '../weapons/runtime-types.ts';

const PREVIEW_NODE = 'dd-vertical-preview';
const FIT_MODELS = {
  rifle: 'm4',
  shotgun: 'm590',
  lmg: 'evolys',
  mcx: 'mcx',
  smg: 'mpx',
  sniper: 'ax338',
} as const satisfies Partial<Record<WeaponId, keyof typeof fits>>;

const smoothstep = THREE.MathUtils.smoothstep;

/** Capture-only: use reviewed grip motion without adding a purchasable fit. */
export async function mountForegripPreview(
  entry: WeaponEntry,
  viewRig: THREE.Object3D,
  renderer: Parameters<typeof loadWeaponGLTF>[0],
  isCurrent: () => boolean
): Promise<void> {
  const id = entry.id;
  if (!hasOwn(FIT_MODELS, id)) throw new Error(`[capture] ${id} has no DD Vertical seat`);
  const weapon = FIT_MODELS[id];
  const candidate = fits[weapon].dd_vertical;
  const profile: {
    peelOffset?: number[];
    bow?: number[];
    parkOffset?: number[];
    returnLead?: Partial<Record<string, number>>;
    clips: Partial<Record<string, number[]>>;
  } = transitions.weapons[weapon];
  let fit: typeof fits.m4.dd_vertical;
  if ('poseFrom' in candidate) {
    if (candidate.poseFrom !== 'm4') {
      throw new Error(`[capture] unknown foregrip pose source for ${id}: ${candidate.poseFrom}`);
    }
    fit = { ...fits.m4.dd_vertical, ...candidate };
  } else {
    fit = candidate;
  }
  const { pose } = fit;
  const mount = requiredNode(entry.model.root, 'MOUNT_foregrip');
  if (mount.getObjectByName(PREVIEW_NODE)) return;

  const { scene } = await loadWeaponGLTF(renderer, 'models/attachments/dd_vertical.runtime.glb');
  const socket = requiredNode(scene, 'SOCKET_mount').getWorldPosition(new THREE.Vector3());
  const materials = convertWeaponScene(scene, undefined, true);
  const release = (): void => disposeAttachmentAsset(scene, materials);
  if (!isCurrent() || mount.getObjectByName(PREVIEW_NODE)) {
    release();
    return;
  }
  scene.name = PREVIEW_NODE;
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

  const handTarget = animation.handTarget.bind(animation);
  const applyHands = animation.applyHands.bind(animation);
  const dispose = animation.dispose.bind(animation);
  const stockPos = new THREE.Vector3();
  const stockRotation = new THREE.Quaternion();
  const offset = new THREE.Vector3();
  const peelOffset = new THREE.Vector3().fromArray(profile.peelOffset ?? transitions.peelOffset);
  const bow = new THREE.Vector3().fromArray(profile.bow ?? transitions.bow);
  const park = profile.parkOffset && new THREE.Vector3().fromArray(profile.parkOffset);
  const wristSpace = entry.model.root.quaternion;
  const progress = (): number => {
    const { name, time } = animation;
    if (name === null) return 1;
    if (fit.clips.includes(name)) return 0;
    const times = profile.clips[name];
    if (!times) return 1;
    const [start, clear, resume, seated] = times;
    return time < resume ? (time - start) / (clear - start) : (seated - time) / (seated - resume);
  };

  animation.handTarget = (side, pos, quat): void => {
    const u = side === 'left' ? progress() : 1;
    const parked = side === 'left' && animation.name === 'Stock_Fold' ? park : undefined;
    if (u >= 1 && !parked) {
      handTarget(side, pos, quat);
      return;
    }
    const open = smoothstep(u, 0, transitions.peelPhase);
    const away = smoothstep(u, transitions.peelPhase, 1);
    mount.updateWorldMatrix(true, false);
    toView.copy(viewRig.matrixWorld).invert().multiply(mount.matrixWorld);
    pos.copy(wrist).applyMatrix4(toView);
    quat.setFromRotationMatrix(toView).multiply(rotation).normalize();
    if (u <= 0) return;
    handTarget(side, stockPos, stockRotation);
    if (parked) stockPos.copy(pos).add(offset.copy(parked).applyQuaternion(wristSpace));
    const name = animation.name;
    const handoff = name === null ? undefined : profile.clips[name];
    // Give tight stock-contact exits an earlier outboard lead on the return arc.
    const lead =
      name !== null && handoff && animation.time >= handoff[2]
        ? (profile.returnLead?.[name] ?? 0)
        : 0;
    const arc = 4 * away * (1 - away);
    const boost = arc * lead * away ** 16;
    const cap = transitions.returnLeadCap;
    const swing = arc + (cap * boost) / (cap + boost);
    pos
      .addScaledVector(offset.copy(peelOffset).applyQuaternion(wristSpace), open)
      .lerp(stockPos, away)
      .addScaledVector(offset.copy(bow).applyQuaternion(wristSpace), swing);
    quat.slerp(stockRotation, away);
  };
  const euler = new THREE.Euler();
  const joint = new THREE.Quaternion();
  const blendJoint = (
    target: THREE.Quaternion,
    x: number,
    y: number,
    z: number,
    away: number
  ): void => {
    joint.setFromEuler(euler.set(x, y, z)).slerp(target, away);
    target.copy(joint);
  };
  animation.applyHands = (left, right): void => {
    applyHands(left, right);
    const u = progress();
    if (u >= 1) return;
    const open = smoothstep(u, 0, transitions.peelPhase);
    const away = smoothstep(u, transitions.peelPhase, 1);
    const fingers = THREE.MathUtils.lerp(1, transitions.openFingers, open);
    const thumbTip = THREE.MathUtils.lerp(1, transitions.openThumbTip, open);
    for (let i = 0; i < 4; i++) {
      blendJoint(left.fingers[i].root.quaternion, 0, pose.fingerSpread[i], 0, away);
      for (let j = 0; j < 3; j++) {
        blendJoint(left.fingers[i].joints[j].quaternion, -pose.fingers[i][j] * fingers, 0, 0, away);
      }
    }
    blendJoint(
      left.thumb.root.quaternion,
      pose.thumbBase[0],
      pose.thumbBase[1],
      pose.thumbBase[2],
      away
    );
    blendJoint(left.thumb.joints[0].quaternion, -pose.thumb[0], 0, 0, away);
    blendJoint(left.thumb.joints[1].quaternion, -pose.thumb[1] * thumbTip, 0, 0, away);
    left.updateFlex();
  };
  animation.dispose = (): void => {
    release();
    dispose();
  };
}
