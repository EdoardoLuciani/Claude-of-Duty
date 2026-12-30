import assert from 'node:assert/strict';

import {
  Euler,
  MathUtils,
  Matrix4,
  type Object3D,
  Quaternion,
  type QuaternionTuple,
  Vector3,
  type Vector3Tuple,
} from 'three';

import { HAND_POSES } from '../../src/weapons/hand-poses.ts';
import { type Arm, handBasis, type HandPoseData } from '../../src/weapons/hands.ts';

const THUMB = { l0: 0.05, l1: 0.032, r1: 0.0102, r2: 0.0078 };

export type Side = 'right' | 'left';
export type HandPose = HandPoseData;
export interface GripOptions {
  thumb?: Vector3Tuple;
  thumbPole?: Vector3Tuple;
  index?: Vector3Tuple;
  fingers?: number[][] | undefined;
  spread?: number[] | undefined;
}
interface CylinderOptions {
  clearance?: number;
  poseName?: string;
}
export interface GripFrame {
  pos: Vector3Tuple;
  finger: Vector3Tuple;
  back: Vector3Tuple;
}
export interface HandSideReference {
  quaternion: QuaternionTuple;
  grip: HandPose;
}
export interface HandContact {
  pos: Vector3Tuple;
  quaternion: QuaternionTuple;
  pose: HandPose;
}
export function basis(finger: Vector3Tuple, back: Vector3Tuple): Quaternion {
  const z = new Vector3(...finger).negate().normalize();
  const y = new Vector3(...back).addScaledVector(z, -new Vector3(...back).dot(z)).normalize();
  return new Quaternion().setFromRotationMatrix(
    new Matrix4().makeBasis(new Vector3().crossVectors(y, z), y, z)
  );
}
export function handPose(arm: Arm, name: string): HandPose {
  const pose = arm.poses.get(name);
  assert(pose, `missing fitted hand pose ${name}`);
  return pose;
}

export function snapshotFingers(arm: Arm): Pick<HandPose, 'fingers' | 'fingerSpread'> {
  return {
    fingers: arm.fingers.map((f): number[] => f.joints.map((j): number => -j.rotation.x)),
    fingerSpread: arm.fingers.map((f): number => f.root.rotation.y),
  };
}

/** Wrap the fingers and thumb around a cylinder, in arm-root space. Returns the contacts. */
export function fitToCylinder(
  arm: Arm,
  handPos: Vector3,
  handQuat: Quaternion,
  axisPoint: Vector3Tuple,
  axisDir: Vector3Tuple,
  radius: number,
  opts: CylinderOptions
): Vector3[] {
  const clearance = opts.clearance ?? 0.001;
  const poseName = opts.poseName ?? arm.pose;
  const base = arm._lookupPose(poseName) ?? HAND_POSES.clamp;

  arm.hand.position.copy(handPos);
  arm.hand.quaternion.copy(handQuat);
  arm.root.updateMatrixWorld(true);
  // Everything is measured in the ARM ROOT's space, so the result is
  // independent of wherever the rig happens to be this frame.
  const inverse = new Matrix4().copy(arm.root.matrixWorld).invert();
  const axis = new Vector3(...axisDir).normalize();
  const point = new Vector3();
  const offset = new Vector3();
  const ax0 = new Vector3(...axisPoint);

  /** Signed distance from a joint-local point to the cylinder surface. */
  const gapAt = (joint: Object3D, lx: number, ly: number, lz: number, out?: Vector3): number => {
    joint.updateWorldMatrix(true, true);
    point.set(lx, ly, lz).applyMatrix4(joint.matrixWorld).applyMatrix4(inverse);
    if (out) out.copy(point);
    offset.copy(point).sub(ax0);
    offset.addScaledVector(axis, -offset.dot(axis));
    return offset.length() - radius;
  };

  // Scan rather than bisect: the gap is not monotonic in curl once the tip
  // starts coming back out of the tube. Preserve the burial penalty.
  const fitJoint = (
    joint: Object3D,
    local: Vector3Tuple,
    lo: number,
    hi: number,
    standoff: number
  ): number => {
    let best = joint.rotation.x;
    let bestCost = Infinity;
    for (let i = 0; i <= 48; i++) {
      const a = lo + ((hi - lo) * i) / 48;
      joint.rotation.x = a;
      const g = gapAt(joint, local[0], local[1], local[2]) - standoff;
      // Target: on the surface, up to `clearance` proud, at most 1.5 mm buried.
      const cost = Math.abs(g - clearance * 0.5) + (g < -0.0015 ? (-g - 0.0015) * 8 : 0);
      if (cost < bestCost) {
        bestCost = cost;
        best = a;
      }
    }
    joint.rotation.x = best;
    return best;
  };

  // Fit proximal-first: place each next joint one radius off the cylinder,
  // then seat the distal pad. A distal-only solve cannot repair a bad wrap.
  const fingers = [];
  const contacts = [];
  for (let i = 0; i < 4; i++) {
    const f = arm.fingers[i];
    const curl = base.fingers[i].slice();
    for (let j = 0; j < 3; j++) f.joints[j].rotation.x = -curl[j];
    const rr = arm._segRadius[i];
    const ll = arm._segLength[i];
    for (let j = 0; j < 2; j++) {
      // The next joint's origin sits ON the finger's own axis, so it wants to
      // be one segment-radius clear of the surface, not on it.
      const a = fitJoint(f.joints[j], [0, 0, -ll[j]], -1.75, -0.05, rr[j + 1] * 0.92);
      curl[j] = -a;
    }
    // Palmar contact patch, halfway along the distal segment.
    const local: Vector3Tuple = [0, -rr[3] * 1.05, -ll[2] * 0.5];
    const a2 = fitJoint(f.joints[2], local, -1.95, -0.1, 0);
    curl[2] = -a2;
    fingers.push(curl);
    const p = new Vector3();
    gapAt(f.joints[2], local[0], local[1], local[2], p);
    contacts.push(p);
  }

  // Fit thumb abduction and roll before flexion. This cylinder contact still
  // contributes weapon AO, even though fitGrip later refines the thumb pose.
  const thumbBase = (base.thumbBase ?? [0, 0, 0]).slice();
  arm.thumb.root.rotation.set(thumbBase[0], thumbBase[1], thumbBase[2]);
  const tr = THUMB.r2 * arm.scale;
  const tlen = THUMB.l1 * arm.scale;
  const tLocal: Vector3Tuple = [0, -tr * 1.05, -tlen * 0.55];
  {
    // Mid-flex the two hinges while the base is searched, so the scan measures
    // where a naturally curled thumb would land rather than where a straight
    // one would.
    arm.thumb.joints[0].rotation.x = -0.55;
    arm.thumb.joints[1].rotation.x = -0.45;
    const y0 = thumbBase[1];
    const z0 = thumbBase[2];
    let bestY = y0;
    let bestZ = z0;
    let bestCost = Infinity;
    // Both saddle axes are needed to reach the surface.
    for (let i = 0; i <= 20; i++) {
      const yy = y0 - 1.3 + (2.6 * i) / 20;
      for (let k = 0; k <= 14; k++) {
        const zz = z0 - 0.9 + (1.8 * k) / 14;
        arm.thumb.root.rotation.y = yy;
        arm.thumb.root.rotation.z = zz;
        const g = gapAt(arm.thumb.joints[1], tLocal[0], tLocal[1], tLocal[2]);
        // Prefer just-touching; punish burying much harder than standing off, and
        // add a small pull toward the authored pose so the solve stays plausible.
        const cost =
          Math.abs(g - clearance) +
          (g < -0.002 ? (-g - 0.002) * 10 : 0) +
          (Math.abs(yy - y0) + Math.abs(zz - z0)) * 0.0009;
        if (cost < bestCost) {
          bestCost = cost;
          bestY = yy;
          bestZ = zz;
        }
      }
    }
    arm.thumb.root.rotation.y = bestY;
    arm.thumb.root.rotation.z = bestZ;
    thumbBase[1] = bestY;
    thumbBase[2] = bestZ;
  }
  const a0 = fitJoint(
    arm.thumb.joints[0],
    [0, 0, -THUMB.l0 * arm.scale] as Vector3Tuple,
    -1.45,
    -0.02,
    THUMB.r1 * arm.scale
  );
  const a1 = fitJoint(arm.thumb.joints[1], tLocal, -1.6, -0.05, 0);
  const tp = new Vector3();
  gapAt(arm.thumb.joints[1], tLocal[0], tLocal[1], tLocal[2], tp);
  contacts.push(tp);

  arm.poses.set(poseName, { fingers, thumb: [-a0, -a1], thumbBase });
  arm.pose = poseName;
  return contacts;
}

/** Refine contacts on top of the current pose; the resulting curls are ordinary pose data. */
export function fitGrip(
  arm: Arm,
  name: string,
  { thumb, thumbPole = [0, 0, 1], index, fingers, spread }: GripOptions
): void {
  const base = arm._lookupPose(arm.pose);
  if (!base) throw new Error(`[hands] unknown pose ${arm.pose}`);
  const pose = {
    ...base,
    fingers: (fingers ?? base.fingers).map((a): number[] => a.slice()),
    fingerSpread: (spread ?? base.fingerSpread ?? arm.fingerSpread).slice(),
  };
  arm.poses.set(name, pose);
  arm.setPose(name);
  arm.root.updateWorldMatrix(true, true);
  const local = new Matrix4()
    .copy(arm.handInner.matrixWorld)
    .invert()
    .multiply(arm.root.matrixWorld);
  if (index) {
    const target = new Vector3().fromArray(index).applyMatrix4(local);
    const point = new Vector3();
    const inv = new Matrix4().copy(arm.handInner.matrixWorld).invert();
    const joints = arm.fingers[0].joints;
    for (let pass = 0; pass < 12; pass++)
      for (let j = 0; j < 4; j++) {
        const rotation = j < 3 ? joints[j].rotation : arm.fingers[0].root.rotation;
        const axis = j < 3 ? 'x' : 'y';
        let best = rotation[axis];
        let cost = Infinity;
        const centre = best;
        const steps = pass < 8 ? 64 : 16;
        const radius = 0.05 * Math.pow(0.4, pass - 8);
        for (let step = 0; step <= steps; step++) {
          const angle =
            pass < 8
              ? j < 3
                ? 0.2 - (step * 1.95) / steps
                : -0.75 + (step * 1.8) / steps
              : MathUtils.clamp(
                  centre + ((2 * step) / steps - 1) * radius,
                  j < 3 ? -1.75 : -0.75,
                  j < 3 ? 0.2 : 1.05
                );
          rotation[axis] = angle;
          joints[2].updateWorldMatrix(true, false);
          point
            .set(0, -0.006 * arm.scale, -0.013 * arm.scale)
            .applyMatrix4(joints[2].matrixWorld)
            .applyMatrix4(inv);
          const c = point.distanceToSquared(target);
          if (c < cost) {
            cost = c;
            best = angle;
          }
        }
        rotation[axis] = best;
        if (j < 3) pose.fingers[0][j] = -best;
        else pose.fingerSpread[0] = best;
      }
  }
  if (thumb) {
    const root = arm.thumb.root.position;
    const target = new Vector3().fromArray(thumb).applyMatrix4(local);
    const dir = target.clone().sub(root);
    const l0 = THUMB.l0 * arm.scale;
    const l1 = 0.026 * arm.scale; // centre of the distal contact pad
    const d = MathUtils.clamp(dir.length(), Math.abs(l0 - l1) + 0.0001, (l0 + l1) * 0.999);
    dir.normalize();
    const pole = new Vector3().fromArray(thumbPole).transformDirection(local);
    pole.addScaledVector(dir, -pole.dot(dir));
    if (pole.lengthSq() < 1e-8) pole.set(0, 1, 0).addScaledVector(dir, -dir.y);
    pole.normalize();
    const a = (l0 * l0 + d * d - l1 * l1) / (2 * d);
    const elbow = root
      .clone()
      .addScaledVector(dir, a)
      .addScaledVector(pole, Math.sqrt(Math.max(0, l0 * l0 - a * a)));
    const first = elbow.clone().sub(root).normalize();
    const second = root.clone().addScaledVector(dir, d).sub(elbow).normalize();
    const dorsal = second.clone().addScaledVector(first, -second.dot(first)).negate().normalize();
    const q = handBasis(new Quaternion(), first.toArray(), dorsal.toArray());
    const euler = new Euler().setFromQuaternion(q);
    pose.thumbBase = [euler.x, euler.y, euler.z];
    pose.thumb = [0, Math.acos(MathUtils.clamp(first.dot(second), -1, 1))];
  }
  arm.setPose(name);
}

// Fit a palmar patch, not just a wrist or an infinite cylinder. Joint bounds
// keep the solution out of hyper-flexed DIP and folded-back MCP configurations.
export function fitFinger(
  arm: Arm,
  i: number,
  target: Vector3Tuple,
  label: string,
  index = false,
  surface?: (point: Vector3) => number
): void {
  const f = arm.fingers[i],
    point = new Vector3(),
    goal = new Vector3(...target);
  const patch = index
    ? [0, -0.006 * arm.scale, -0.013 * arm.scale]
    : [0, -arm._segRadius[i][3] * 1.05, -arm._segLength[i][2] * 0.5];
  const limits = [
    [-1.5, 0.2],
    [-1.65, 0.1],
    [-1.35, 0.1],
    [-0.6, 0.6],
  ];
  arm.root.updateMatrixWorld(true);
  for (let pass = 0; pass < 12; pass++)
    for (let j = 0; j < 4; j++) {
      const rotation = j < 3 ? f.joints[j].rotation : f.root.rotation,
        axis = j < 3 ? 'x' : 'y';
      const [lo, hi] = limits[j],
        centre = rotation[axis],
        radius = 0.1 * 2 ** (7 - pass);
      let best = centre,
        cost = Infinity;
      for (let n = 0; n <= 48; n++) {
        const angle =
          pass < 7
            ? lo + ((hi - lo) * n) / 48
            : MathUtils.clamp(centre + radius * ((2 * n) / 48 - 1), lo, hi);
        rotation[axis] = angle;
        f.joints[2].updateWorldMatrix(true, false);
        point.fromArray(patch).applyMatrix4(f.joints[2].matrixWorld);
        const c = surface
          ? surface(point) ** 2 + 0.015 * point.distanceToSquared(goal)
          : point.distanceToSquared(goal);
        if (c < cost) {
          cost = c;
          best = angle;
        }
      }
      rotation[axis] = best;
    }
  f.joints[2].updateWorldMatrix(true, false);
  point.fromArray(patch).applyMatrix4(f.joints[2].matrixWorld);
  assert(
    surface
      ? surface(point) < 0.002 && point.distanceTo(goal) < 0.04
      : point.distanceTo(goal) < 0.002,
    `${label} finger ${i}: unreachable patch ${point.distanceTo(goal)}; got ${point.toArray().join(',')}, target ${target.join(',')}`
  );
}
