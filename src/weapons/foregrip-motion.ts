import * as THREE from 'three';

import { clamp, lerp, smoothstep } from '../core/math.ts';
import { requiredNode } from './authored-model.ts';
import type { ForegripFit } from './foregrip-fit.ts';
import type { Arm } from './hands.ts';
import type { WeaponAnimation } from './runtime-types.ts';

const INTERRUPTED_REGRIP = 0.16;

export interface ForegripMotion {
  readonly inspectPullback: number;
  target(
    animation: WeaponAnimation,
    viewRig: THREE.Object3D,
    pos: THREE.Vector3,
    quat: THREE.Quaternion,
    dt?: number
  ): void;
  beginRegrip(animation: WeaponAnimation, left: Arm, right: Arm): void;
  cancelRegrip(): void;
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
  const peelOffset = new THREE.Vector3().fromArray(transition.peelOffset);
  const roll = transition.peelRotation;
  const peelRotation =
    roll && new THREE.Quaternion().setFromEuler(new THREE.Euler(roll[0], roll[1], roll[2]));
  const turn = new THREE.Quaternion();
  const rootInverse = new THREE.Quaternion();
  const bow = new THREE.Vector3().fromArray(transition.bow);
  const toView = new THREE.Matrix4();
  const fittedPos = new THREE.Vector3();
  const fittedRotation = new THREE.Quaternion();
  const offset = new THREE.Vector3();
  const euler = new THREE.Euler();
  const joint = new THREE.Quaternion();
  let regrip: {
    pos: THREE.Vector3;
    quat: THREE.Quaternion;
    joints: { target: THREE.Quaternion; from: THREE.Quaternion }[];
    release: number;
    duration: number;
    elapsed: number;
  } | null = null;

  const progress = ({ name, time }: WeaponAnimation): number => {
    if (name === null) return 1;
    if (fit.clips.includes(name)) return 0;
    const times = transition.clips[name];
    if (!times) return 1;
    const [start, clear, resume, seated] = times;
    return time < resume ? (time - start) / (clear - start) : (seated - time) / (seated - resume);
  };
  const handProgress = (animation: WeaponAnimation): number =>
    regrip ? regrip.release * (1 - regrip.elapsed / regrip.duration) : progress(animation);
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
    inspectPullback: fit.inspectPullback ?? 0,
    beginRegrip(animation: WeaponAnimation, left: Arm, right: Arm): void {
      const release = clamp(progress(animation), 0, 1);
      if (release === 0) return;
      // Reverse the released portion of the reviewed arc. Keep its stock endpoint
      // in weapon space so the hand comes back with the receiver when Fire starts.
      const pos = new THREE.Vector3();
      const quat = new THREE.Quaternion();
      animation.handTarget('left', pos, quat);
      pos.applyMatrix4(toView.copy(root.matrix).invert());
      quat.premultiply(fittedRotation.copy(root.quaternion).invert());
      const joints = left.fingers.flatMap(({ root, joints }): THREE.Object3D[] => [
        root,
        ...joints,
      ]);
      joints.push(left.thumb.root, ...left.thumb.joints);
      const displayed = joints.map(({ quaternion }): THREE.Quaternion => quaternion.clone());
      animation.applyHands(left, right);
      const sources = joints.map(
        ({ quaternion }, i): { target: THREE.Quaternion; from: THREE.Quaternion } => {
          const from = quaternion.clone();
          quaternion.copy(displayed[i]);
          return { target: quaternion, from };
        }
      );
      left.updateFlex();
      regrip = {
        pos,
        quat,
        joints: sources,
        release,
        duration: INTERRUPTED_REGRIP * lerp(0.6, 1, release),
        elapsed: 0,
      };
    },
    cancelRegrip(): void {
      regrip = null;
    },
    target(
      animation: WeaponAnimation,
      viewRig: THREE.Object3D,
      pos: THREE.Vector3,
      quat: THREE.Quaternion,
      dt = 0
    ): void {
      if (regrip) {
        regrip.elapsed += dt;
        if (regrip.elapsed >= regrip.duration) regrip = null;
        else {
          pos.copy(regrip.pos).applyMatrix4(root.matrix);
          quat.copy(root.quaternion).multiply(regrip.quat);
        }
      }
      const u = handProgress(animation);
      if (u >= 1) return;
      // Follow the live mount: a seat on a sliding forend rides it through the clip.
      mount.updateWorldMatrix(true, false);
      toView.copy(viewRig.matrixWorld).invert().multiply(mount.matrixWorld);
      fittedPos.copy(wrist).applyMatrix4(toView);
      fittedRotation.setFromRotationMatrix(toView).multiply(rotation).normalize();
      if (u > 0) {
        const open = smoothstep(0, transition.peelPhase, u);
        const away = smoothstep(transition.peelPhase, 1, u);
        const name = animation.name;
        const timing = name === null ? undefined : transition.clips[name];
        const lead =
          name !== null && timing && animation.time >= timing[2]
            ? (transition.returnLead?.[name] ?? 0)
            : 0;
        const arc = 4 * away * (1 - away);
        const boost = arc * lead * away ** 16;
        const cap = transition.returnLeadCap;
        fittedPos
          .addScaledVector(offset.copy(peelOffset).applyQuaternion(root.quaternion), open)
          .lerp(pos, away)
          .addScaledVector(
            offset.copy(bow).applyQuaternion(root.quaternion),
            arc + (cap * boost) / (cap + boost)
          );
        if (peelRotation) {
          // Unhook the angled grip in weapon space before rotating into the stock path.
          turn
            .identity()
            .slerp(peelRotation, open)
            .premultiply(root.quaternion)
            .multiply(rootInverse.copy(root.quaternion).invert());
          fittedRotation.premultiply(turn);
        }
        fittedRotation.slerp(quat, away);
      }
      pos.copy(fittedPos);
      quat.copy(fittedRotation);
    },
    apply(animation: WeaponAnimation, left: Arm): void {
      const u = handProgress(animation);
      if (regrip) for (const { target, from } of regrip.joints) target.copy(from);
      if (u >= 1) {
        if (regrip) left.updateFlex();
        return;
      }
      const open = smoothstep(0, transition.peelPhase, u);
      const away = smoothstep(transition.peelPhase, 1, u);
      const fingers = lerp(1, transition.openFingers, open);
      const thumbTip = lerp(1, transition.openThumbTip, open);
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
