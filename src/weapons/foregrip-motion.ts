import * as THREE from 'three';

import transitions from '../../tools/blender/foregrips/dd-vertical-transitions.json' with { type: 'json' };
import { requiredNode } from './authored-model.ts';
import type { ForegripFit } from './foregrip-fit.ts';
import type { Arm } from './hands.ts';
import type { WeaponAnimation } from './runtime-types.ts';

const { smoothstep, lerp } = THREE.MathUtils;

export interface ForegripMotion {
  target(
    animation: WeaponAnimation,
    viewRig: THREE.Object3D,
    pos: THREE.Vector3,
    quat: THREE.Quaternion
  ): void;
  apply(animation: WeaponAnimation, left: Arm): void;
}

/** The stock animation still owns weapon motion and contact beats. Only the
 * fitted support hand is layered on top, from the same data as Blender. */
export function createForegripMotion(fit: ForegripFit, root: THREE.Object3D): ForegripMotion {
  const mount = requiredNode(root, 'MOUNT_foregrip');
  // Called at the adapter's initial Idle, never when equipping mid-clip.
  mount.updateWorldMatrix(true, false);
  const toSeat = new THREE.Matrix4().copy(mount.matrixWorld).invert().multiply(root.matrixWorld);
  const wrist = new THREE.Vector3().fromArray(fit.position).applyMatrix4(toSeat);
  const rotation = new THREE.Quaternion()
    .setFromRotationMatrix(toSeat)
    .multiply(new THREE.Quaternion().fromArray(fit.quaternion));
  const { transition, pose } = fit;
  const peelOffset = new THREE.Vector3().fromArray(transition.peelOffset ?? transitions.peelOffset);
  const bow = new THREE.Vector3().fromArray(transition.bow ?? transitions.bow);
  const toView = new THREE.Matrix4();
  const fittedPos = new THREE.Vector3();
  const fittedRotation = new THREE.Quaternion();
  const offset = new THREE.Vector3();
  const euler = new THREE.Euler();
  const joint = new THREE.Quaternion();

  const progress = ({ name, time }: WeaponAnimation): number => {
    if (name === null) return 1;
    if (fit.clips.includes(name)) return 0;
    const times = transition.clips[name];
    if (!times) return 1;
    const [start, clear, resume, seated] = times;
    return time < resume ? (time - start) / (clear - start) : (seated - time) / (seated - resume);
  };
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

  return {
    target(
      animation: WeaponAnimation,
      viewRig: THREE.Object3D,
      pos: THREE.Vector3,
      quat: THREE.Quaternion
    ): void {
      const u = progress(animation);
      if (u >= 1) return;
      // The M590 seat rides the forend during both Pump and empty reload.
      mount.updateWorldMatrix(true, false);
      toView.copy(viewRig.matrixWorld).invert().multiply(mount.matrixWorld);
      fittedPos.copy(wrist).applyMatrix4(toView);
      fittedRotation.setFromRotationMatrix(toView).multiply(rotation).normalize();
      if (u > 0) {
        const open = smoothstep(u, 0, transitions.peelPhase);
        const away = smoothstep(u, transitions.peelPhase, 1);
        const name = animation.name;
        const timing = name === null ? undefined : transition.clips[name];
        const lead =
          name !== null && timing && animation.time >= timing[2]
            ? (transition.returnLead?.[name] ?? 0)
            : 0;
        const arc = 4 * away * (1 - away);
        const boost = arc * lead * away ** 16;
        const cap = transitions.returnLeadCap;
        fittedPos
          .addScaledVector(offset.copy(peelOffset).applyQuaternion(root.quaternion), open)
          .lerp(pos, away)
          .addScaledVector(
            offset.copy(bow).applyQuaternion(root.quaternion),
            arc + (cap * boost) / (cap + boost)
          );
        fittedRotation.slerp(quat, away);
      }
      pos.copy(fittedPos);
      quat.copy(fittedRotation);
    },
    apply(animation: WeaponAnimation, left: Arm): void {
      const u = progress(animation);
      if (u >= 1) return;
      const open = smoothstep(u, 0, transitions.peelPhase);
      const away = smoothstep(u, transitions.peelPhase, 1);
      const fingers = lerp(1, transitions.openFingers, open);
      const thumbTip = lerp(1, transitions.openThumbTip, open);
      for (let i = 0; i < 4; i++) {
        blendJoint(left.fingers[i].root.quaternion, 0, pose.fingerSpread[i], 0, away);
        for (let j = 0; j < 3; j++) {
          blendJoint(
            left.fingers[i].joints[j].quaternion,
            -pose.fingers[i][j] * fingers,
            0,
            0,
            away
          );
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
    },
  };
}
