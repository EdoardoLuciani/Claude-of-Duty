import * as THREE from 'three';

import { type ArmAsset, bindArmAsset } from './arm-asset.ts';
import { createArmControls } from './arm-controls.ts';
import { HAND_POSE_EASE, HAND_POSES } from './hand-poses.ts';

// Gameplay owns contact/IK; Blender owns the skin and authored contact poses.
const THUMB = { l0: 0.05, l1: 0.032, r1: 0.0102, r2: 0.0078 };
// Weapon data names poses by string, so a lookup can miss.
const POSES: Partial<Record<string, HandPoseData>> = HAND_POSES;
const CLAMP: HandPoseData = HAND_POSES.clamp;
const WRAP: HandPoseData = HAND_POSES.wrap;
const _t = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _perp = new THREE.Vector3();
const _elbow = new THREE.Vector3();
const _up = new THREE.Vector3();
const _pole = new THREE.Vector3();
const _hp = new THREE.Vector3();
const _upperDir = new THREE.Vector3();
const _foreDir = new THREE.Vector3();
const _transport = new THREE.Quaternion();
const _circleSide = new THREE.Vector3();
const _idealElbow = new THREE.Vector3();
const ELBOW_SAMPLES = 64;
const _circleCost = new Float64Array(ELBOW_SAMPLES);
const _circleCos = new Float64Array(ELBOW_SAMPLES);
const _circleSin = new Float64Array(ELBOW_SAMPLES);
for (let i = 0; i < ELBOW_SAMPLES; i++) {
  _circleCos[i] = Math.cos((i * Math.PI * 2) / ELBOW_SAMPLES);
  _circleSin[i] = Math.sin((i * Math.PI * 2) / ELBOW_SAMPLES);
}
const _bx = new THREE.Vector3();
const _by = new THREE.Vector3();
const _bz = new THREE.Vector3();
const _bm = new THREE.Matrix4();
// Reused cylinder-fit scratch; fitting runs only at build time.
const _fitInv = new THREE.Matrix4();
const _fitP = new THREE.Vector3();
const _fitD = new THREE.Vector3();
const _fitAxis = new THREE.Vector3();
const _fitAx0 = new THREE.Vector3();

type Vec3 = [number, number, number];
export interface HandPoseData {
  fingers: number[][];
  thumb: number[];
  thumbBase?: number[];
  fingerSpread?: number[];
}
interface ArmOptions {
  scale?: number;
  shoulderX?: number;
  shoulderY?: number;
  shoulderZ?: number;
  pose?: string;
}
interface FitCylinderOptions {
  clearance?: number;
  poseName?: string;
}
interface FitGripOptions {
  thumb?: Vec3;
  thumbPole?: Vec3;
  index?: Vec3;
  fingers?: number[][] | undefined;
  spread?: number[] | undefined;
}

/** Aim local -Z along `dir`, with +Y toward `up`, all in rig space.
 * Object3D.lookAt instead aims +Z in world space. */
function aimBone(quat: THREE.Quaternion, dir: THREE.Vector3, up: THREE.Vector3): THREE.Quaternion {
  _bz.copy(dir).multiplyScalar(-1).normalize(); // local +Z is opposite the bone
  _by.copy(up);
  _by.addScaledVector(_bz, -_by.dot(_bz));
  if (_by.lengthSq() < 1e-9) {
    // Degenerate roll reference: pick any axis that is not parallel to the bone.
    _by.set(0, 1, 0).addScaledVector(_bz, -_bz.y);
    if (_by.lengthSq() < 1e-9) _by.set(1, 0, 0).addScaledVector(_bz, -_bz.x);
  }
  _by.normalize();
  _bx.crossVectors(_by, _bz).normalize();
  _bm.makeBasis(_bx, _by, _bz);
  return quat.setFromRotationMatrix(_bm);
}

/** Authored blend of one digit (index finger to thumb): each closes in its own time. */
function digitEase(digit: number, t: number): number {
  const curve = HAND_POSE_EASE[digit];
  const sample = t * (curve.length - 1);
  const i = Math.floor(sample);
  return THREE.MathUtils.lerp(curve[i], curve[Math.min(i + 1, curve.length - 1)], sample - i);
}

export class Arm {
  side!: number;
  scale!: number;
  l1!: number;
  l2!: number;
  root: THREE.Object3D = new THREE.Object3D();
  shoulder!: THREE.Vector3;
  pole!: THREE.Vector3;
  pose!: string;
  controls!: Record<string, THREE.Bone>;
  skeleton!: THREE.Skeleton | null;
  skins!: THREE.SkinnedMesh[];
  hand!: THREE.Object3D;
  handInner!: THREE.Object3D;
  upperPivot!: THREE.Object3D;
  forePivot!: THREE.Object3D;
  elbowFlex!: THREE.Object3D;
  wristFlex!: THREE.Object3D;
  fingers!: { root: THREE.Object3D; joints: THREE.Object3D[] }[];
  thumb!: { root: THREE.Object3D; joints: THREE.Object3D[] };
  thumbWeb!: THREE.Object3D;
  thumbRest!: THREE.Quaternion;
  flexJoints!: { bone: THREE.Object3D; source: THREE.Object3D }[];
  fingerSpread!: number[];
  _segRadius!: number[][];
  _segLength!: number[][];
  _spreadFrom!: Float32Array;
  _spreadTo!: Float32Array;
  _poseFrom!: Float32Array;
  _poseTo!: Float32Array;
  _thumbFrom!: THREE.Quaternion;
  _thumbTo!: THREE.Quaternion;
  _poseTime!: number;
  _poseDuration!: number;
  bodyUp: THREE.Vector3 = new THREE.Vector3(0, 1, 0);
  bodyRight: THREE.Vector3 = new THREE.Vector3(1, 0, 0);
  poses: Partial<Record<string, HandPoseData>> = {};

  constructor(side: number, opts: ArmOptions = {}) {
    this.side = side;
    this.scale = opts.scale ?? 1;
    this.l1 = 0.33 * this.scale;
    this.l2 = 0.3 * this.scale;
    this.root.name = side < 0 ? 'arm-left' : 'arm-right';
    this.shoulder = new THREE.Vector3(
      side * (opts.shoulderX ?? 0.19),
      opts.shoulderY ?? -0.19,
      opts.shoulderZ ?? 0.12
    );
    this.pole = new THREE.Vector3(side * 0.46, -0.86, 0.22).normalize();
    createArmControls(this);
    this.setPose(opts.pose ?? 'wrap');
  }

  attachAsset(asset: Pick<ArmAsset, 'meshes'>): void {
    bindArmAsset(this, asset);
  }

  fitToCylinder(
    handPos: THREE.Vector3,
    handQuat: THREE.Quaternion,
    axisPoint: Vec3,
    axisDir: Vec3,
    radius: number,
    opts: FitCylinderOptions = {}
  ): THREE.Vector3[] {
    const clearance = opts.clearance ?? 0.001;
    const poseName = opts.poseName ?? this.pose;
    const base = this._lookupPose(poseName) ?? CLAMP;

    this.hand.position.copy(handPos);
    this.hand.quaternion.copy(handQuat);
    this.root.updateMatrixWorld(true);
    // Everything is measured in the ARM ROOT's space, so the result is
    // independent of wherever the rig happens to be this frame.
    _fitInv.copy(this.root.matrixWorld).invert();
    _fitAxis.set(axisDir[0], axisDir[1], axisDir[2]).normalize();
    const ax0 = _fitAx0.set(axisPoint[0], axisPoint[1], axisPoint[2]);

    /** Signed distance from a joint-local point to the cylinder surface. */
    const gapAt = (
      joint: THREE.Object3D,
      lx: number,
      ly: number,
      lz: number,
      out?: THREE.Vector3
    ): number => {
      joint.updateWorldMatrix(true, true);
      _fitP.set(lx, ly, lz).applyMatrix4(joint.matrixWorld).applyMatrix4(_fitInv);
      if (out) out.copy(_fitP);
      _fitD.copy(_fitP).sub(ax0);
      _fitD.addScaledVector(_fitAxis, -_fitD.dot(_fitAxis));
      return _fitD.length() - radius;
    };

    // Scan rather than bisect: the gap is not monotonic in curl once the tip
    // starts coming back out of the tube. Preserve the burial penalty.
    const fitJoint = (
      joint: THREE.Object3D,
      local: Vec3,
      lo: number,
      hi: number,
      standoff = 0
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
      const f = this.fingers[i];
      const curl = base.fingers[i].slice();
      for (let j = 0; j < 3; j++) f.joints[j].rotation.x = -curl[j];
      const rr = this._segRadius[i];
      const ll = this._segLength[i];
      for (let j = 0; j < 2; j++) {
        // The next joint's origin sits ON the finger's own axis, so it wants to
        // be one segment-radius clear of the surface, not on it.
        const a = fitJoint(f.joints[j], [0, 0, -ll[j]], -1.75, -0.05, rr[j + 1] * 0.92);
        curl[j] = -a;
      }
      // Palmar contact patch, halfway along the distal segment.
      const local: Vec3 = [0, -rr[3] * 1.05, -ll[2] * 0.5];
      const a2 = fitJoint(f.joints[2], local, -1.95, -0.1, 0);
      curl[2] = -a2;
      fingers.push(curl);
      const p = new THREE.Vector3();
      gapAt(f.joints[2], local[0], local[1], local[2], p);
      contacts.push(p);
    }

    // Fit thumb abduction and roll before flexion. This cylinder contact still
    // contributes weapon AO, even though fitGrip later refines the thumb pose.
    const thumbBase = (base.thumbBase ?? [0, 0, 0]).slice();
    this.thumb.root.rotation.set(thumbBase[0], thumbBase[1], thumbBase[2]);
    const tr = THUMB.r2 * this.scale;
    const tlen = THUMB.l1 * this.scale;
    const tLocal: Vec3 = [0, -tr * 1.05, -tlen * 0.55];
    {
      // Mid-flex the two hinges while the base is searched, so the scan measures
      // where a naturally curled thumb would land rather than where a straight
      // one would.
      this.thumb.joints[0].rotation.x = -0.55;
      this.thumb.joints[1].rotation.x = -0.45;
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
          this.thumb.root.rotation.y = yy;
          this.thumb.root.rotation.z = zz;
          const g = gapAt(this.thumb.joints[1], tLocal[0], tLocal[1], tLocal[2]);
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
      this.thumb.root.rotation.y = bestY;
      this.thumb.root.rotation.z = bestZ;
      thumbBase[1] = bestY;
      thumbBase[2] = bestZ;
    }
    const a0 = fitJoint(
      this.thumb.joints[0],
      [0, 0, -THUMB.l0 * this.scale] as Vec3,
      -1.45,
      -0.02,
      THUMB.r1 * this.scale
    );
    const a1 = fitJoint(this.thumb.joints[1], tLocal, -1.6, -0.05, 0);
    const tp = new THREE.Vector3();
    gapAt(this.thumb.joints[1], tLocal[0], tLocal[1], tLocal[2], tp);
    contacts.push(tp);

    this.poses[poseName] = { fingers, thumb: [-a0, -a1], thumbBase };
    this.pose = poseName;
    return contacts;
  }

  /** Build-time contact refinement on top of a Blender pose. No runtime IK
   * allocations: the resulting curls are ordinary cached pose data. */
  fitGrip(
    name: string,
    { thumb, thumbPole = [0, 0, 1], index, fingers, spread }: FitGripOptions = {}
  ): void {
    const base = this._lookupPose(this.pose);
    if (!base) throw new Error(`[hands] unknown pose ${this.pose}`);
    const pose = {
      ...base,
      fingers: (fingers ?? base.fingers).map((a): number[] => a.slice()),
      fingerSpread: (spread ?? base.fingerSpread ?? this.fingerSpread).slice(),
    };
    this.poses[name] = pose;
    this.setPose(name);
    this.root.updateWorldMatrix(true, true);
    const local = new THREE.Matrix4()
      .copy(this.handInner.matrixWorld)
      .invert()
      .multiply(this.root.matrixWorld);
    if (index) {
      const target = new THREE.Vector3().fromArray(index).applyMatrix4(local);
      const point = new THREE.Vector3();
      const inv = new THREE.Matrix4().copy(this.handInner.matrixWorld).invert();
      const joints = this.fingers[0].joints;
      for (let pass = 0; pass < 12; pass++)
        for (let j = 0; j < 4; j++) {
          const rotation = j < 3 ? joints[j].rotation : this.fingers[0].root.rotation;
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
                : THREE.MathUtils.clamp(
                    centre + ((2 * step) / steps - 1) * radius,
                    j < 3 ? -1.75 : -0.75,
                    j < 3 ? 0.2 : 1.05
                  );
            rotation[axis] = angle;
            joints[2].updateWorldMatrix(true, false);
            point
              .set(0, -0.006 * this.scale, -0.013 * this.scale)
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
      const root = this.thumb.root.position;
      const target = new THREE.Vector3().fromArray(thumb).applyMatrix4(local);
      const dir = target.clone().sub(root);
      const l0 = THUMB.l0 * this.scale;
      const l1 = 0.026 * this.scale; // centre of the distal contact pad
      const d = THREE.MathUtils.clamp(dir.length(), Math.abs(l0 - l1) + 0.0001, (l0 + l1) * 0.999);
      dir.normalize();
      const pole = new THREE.Vector3().fromArray(thumbPole).transformDirection(local);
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
      const q = aimBone(new THREE.Quaternion(), first, dorsal);
      const euler = new THREE.Euler().setFromQuaternion(q);
      pose.thumbBase = [euler.x, euler.y, euler.z];
      pose.thumb = [0, Math.acos(THREE.MathUtils.clamp(first.dot(second), -1, 1))];
    }
    this.setPose(name);
  }

  _lookupPose(name: string): HandPoseData | undefined {
    return this.poses[name] ?? POSES[name];
  }

  /** Immediate for build-time fitting; eased for live animation transitions. */
  setPose(name: string, duration = 0): void {
    const p = this._lookupPose(name) ?? WRAP;
    for (let i = 0; i < 4; i++) {
      this._spreadFrom[i] = this.fingers[i].root.rotation.y;
      this._spreadTo[i] = p.fingerSpread?.[i] ?? this.fingerSpread[i];
    }
    let n = 0;
    for (let i = 0; i < 4; i++)
      for (let j = 0; j < 3; j++) {
        const joint = this.fingers[i].joints[j];
        this._poseFrom[n] = joint.rotation.x;
        this._poseTo[n++] = -p.fingers[i][j];
      }
    for (let j = 0; j < 2; j++) {
      this._poseFrom[n] = this.thumb.joints[j].rotation.x;
      this._poseTo[n++] = -p.thumb[j];
    }
    this._thumbFrom.copy(this.thumb.root.quaternion);
    const thumbBase = p.thumbBase ?? [0, 0, 0];
    this.thumb.root.rotation.set(thumbBase[0], thumbBase[1], thumbBase[2]);
    this._thumbTo.copy(this.thumb.root.quaternion);
    this.thumb.root.quaternion.copy(this._thumbFrom);
    this._poseTime = 0;
    this._poseDuration = duration;
    this.pose = name;
    this.updatePose(0);
  }

  updatePose(dt: number): void {
    this._poseTime += dt;
    const t = this._poseDuration > 0 ? Math.min(1, this._poseTime / this._poseDuration) : 1;
    let n = 0;
    for (let i = 0; i < 4; i++) {
      const u = digitEase(i, t);
      this.fingers[i].root.rotation.y = THREE.MathUtils.lerp(
        this._spreadFrom[i],
        this._spreadTo[i],
        u
      );
      for (let j = 0; j < 3; j++) {
        this.fingers[i].joints[j].rotation.x = THREE.MathUtils.lerp(
          this._poseFrom[n],
          this._poseTo[n],
          u
        );
        n++;
      }
    }
    const u = digitEase(4, t);
    for (let j = 0; j < 2; j++) {
      this.thumb.joints[j].rotation.x = THREE.MathUtils.lerp(this._poseFrom[n], this._poseTo[n], u);
      n++;
    }
    this.thumb.root.quaternion.slerpQuaternions(this._thumbFrom, this._thumbTo, u);
    this.updateFlex();
  }

  // Half-angle skin controls preserve knuckle volume under linear skinning.
  // Blender authors these same controls; no dual-quaternion-only deformation.
  updateFlex(): void {
    // Half-angle saddle rotation keeps the web from collapsing under opposition.
    this.thumbWeb.quaternion.copy(this.thumbRest).slerp(this.thumb.root.quaternion, 0.5);
    for (const joint of this.flexJoints) joint.bone.rotation.x = joint.source.rotation.x * 0.5;
  }

  // An authored fixed elbow is authoritative, not a preference for the IK
  // search. Its caller must keep the wrist on the forearm's reach sphere.
  solve(
    targetPos: THREE.Vector3,
    targetQuat: THREE.Quaternion,
    fixedElbow: THREE.Vector3 | null = null
  ): void {
    if (fixedElbow) {
      this._applyPose(targetPos, targetQuat, fixedElbow, this.bodyUp);
      return;
    }

    _t.copy(targetPos).sub(this.shoulder);
    let d = _t.length();
    const maxD = (this.l1 + this.l2) * 0.995;
    const minD = Math.abs(this.l1 - this.l2) * 1.05 + 1e-4;
    if (d > maxD) {
      _t.multiplyScalar(maxD / d);
      d = maxD;
    } else if (d < minD) {
      if (d < 1e-5) _t.set(0, 0, -minD);
      else _t.multiplyScalar(minD / d);
      d = minD;
    }
    _dir.copy(_t).divideScalar(d);

    // Circle of reachable elbow positions; the pole supplies its reference axis.
    const a = (this.l1 * this.l1 - this.l2 * this.l2 + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(0, this.l1 * this.l1 - a * a));
    // Prefer an elbow behind the wrist, with a modest down/outward bias.
    // A fixed downward pole folded the firing wrist back by >100 degrees.
    _pole.set(0, 0, 1).applyQuaternion(targetQuat).addScaledVector(this.pole, 0.85);
    _perp.copy(_pole).addScaledVector(_dir, -_pole.dot(_dir));
    if (_perp.lengthSq() < 1e-8) {
      _perp.set(this.side, -1, 0);
      _perp.addScaledVector(_dir, -_perp.dot(_dir));
    }
    _perp.normalize();
    // Choose wrist alignment subject to body-space elbow clearance. Solving
    // wrist angle alone lifts sleeves across the sight; a downward pole alone
    // folds the wrist backwards. A small bounded circle search handles both
    // inequalities, including poses where exact clearance is unreachable.
    _elbow.copy(this.shoulder).addScaledVector(_dir, a);
    _circleSide.crossVectors(_dir, _perp).normalize();
    _idealElbow.set(0, 0, 1).applyQuaternion(targetQuat).multiplyScalar(this.l2).add(targetPos);
    const ceiling = targetPos.dot(this.bodyUp) - 0.12;
    const outside = targetPos.dot(this.bodyRight) * this.side + 0.045;
    let best = 0;
    for (let i = 0; i < ELBOW_SAMPLES; i++) {
      _hp
        .copy(_elbow)
        .addScaledVector(_perp, h * _circleCos[i])
        .addScaledVector(_circleSide, h * _circleSin[i]);
      const high = Math.max(0, _hp.dot(this.bodyUp) - ceiling);
      const crossed = Math.max(0, outside - _hp.dot(this.bodyRight) * this.side);
      _circleCost[i] = _hp.distanceToSquared(_idealElbow) + 100 * (high * high + crossed * crossed);
      if (_circleCost[i] < _circleCost[best]) best = i;
    }
    // Sub-sample the minimum, avoiding visible 64-step elbow snapping.
    const prev = _circleCost[(best + ELBOW_SAMPLES - 1) % ELBOW_SAMPLES];
    const next = _circleCost[(best + 1) % ELBOW_SAMPLES];
    const curvature = prev - 2 * _circleCost[best] + next;
    const offset =
      curvature > 1e-12 ? THREE.MathUtils.clamp((prev - next) / (2 * curvature), -0.5, 0.5) : 0;
    const angle = ((best + offset) * Math.PI * 2) / ELBOW_SAMPLES;
    _elbow
      .addScaledVector(_perp, h * Math.cos(angle))
      .addScaledVector(_circleSide, h * Math.sin(angle));

    this._applyPose(targetPos, targetQuat, _elbow);
  }

  _applyPose(
    targetPos: THREE.Vector3,
    targetQuat: THREE.Quaternion,
    elbow: THREE.Vector3,
    upperUp: THREE.Vector3 | null = null
  ): void {
    this.hand.position.copy(targetPos);
    this.hand.quaternion.copy(targetQuat);
    this.upperPivot.position.copy(this.shoulder);
    _upperDir.copy(elbow).sub(this.shoulder).normalize();

    // Forearm: elbow -> wrist, rolled with the back of the hand so the cuff and
    // the wrist line up with the glove.
    this.forePivot.position.copy(elbow);
    _up.set(0, 1, 0).applyQuaternion(targetQuat);
    _hp.copy(targetPos).sub(elbow);
    if (_hp.lengthSq() > 1e-12) aimBone(this.forePivot.quaternion, _hp, _up);
    this.forePivot.scale.z = _hp.length() / this.l2;
    // Parallel-transport the forearm's roll through the elbow. Independently
    // aiming the upper sleeve at the pole twisted the continuous skin inside
    // out at the elbow even though both bone positions were correct.
    if (upperUp) {
      // A planted elbow must not drag the upper sleeve around with wrist roll.
      _up.copy(upperUp);
    } else {
      _foreDir.copy(_hp).normalize();
      _transport.setFromUnitVectors(_foreDir, _upperDir);
      _up.set(0, 1, 0).applyQuaternion(this.forePivot.quaternion).applyQuaternion(_transport);
    }
    aimBone(this.upperPivot.quaternion, _upperDir, _up);
    this.updateLimbFlex();
  }

  /** Seat the elbow and wrist twins halfway between the bones they join. */
  updateLimbFlex(): void {
    this.elbowFlex.position.copy(this.forePivot.position);
    this.elbowFlex.quaternion.slerpQuaternions(
      this.upperPivot.quaternion,
      this.forePivot.quaternion,
      0.5
    );
    this.wristFlex.position.copy(this.hand.position);
    this.wristFlex.quaternion.slerpQuaternions(
      this.forePivot.quaternion,
      this.hand.quaternion,
      0.5
    );
  }

  dispose(): void {
    for (const mesh of this.skins) {
      mesh.geometry.dispose();
      mesh.removeFromParent();
    }
    this.skins.length = 0;
    this.skeleton?.dispose();
    this.skeleton = null;
  }
}

const _handX = new THREE.Vector3();
const _handY = new THREE.Vector3();
const _handZ = new THREE.Vector3();
const _handBasis = new THREE.Matrix4();

/** Right-handed hand basis from a finger direction and a back-of-hand direction. */
export function handBasis(
  out: THREE.Quaternion,
  finger: ArrayLike<number>,
  back: ArrayLike<number>
): THREE.Quaternion {
  _handZ.set(-finger[0], -finger[1], -finger[2]).normalize(); // hand +Z
  _handY.set(back[0], back[1], back[2]);
  _handY.addScaledVector(_handZ, -_handY.dot(_handZ));
  if (_handY.lengthSq() < 1e-8) _handY.set(0, 1, 0).addScaledVector(_handZ, -_handZ.y);
  _handY.normalize(); // hand +Y
  _handX.crossVectors(_handY, _handZ).normalize(); // hand +X
  _handBasis.makeBasis(_handX, _handY, _handZ);
  return out.setFromRotationMatrix(_handBasis);
}
