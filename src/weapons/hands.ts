import * as THREE from 'three';

import { type ArmAsset, bindArmAsset } from './arm-asset.ts';
import { createArmControls } from './arm-controls.ts';
import { HAND_POSE_EASE, HAND_POSES } from './hand-poses.ts';

// Gameplay owns contact/IK; Blender owns the skin and authored contact poses.
// Weapon data names poses by string, so a lookup can miss.
const POSES: Partial<Record<string, HandPoseData>> = HAND_POSES;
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
  poses: Map<string, HandPoseData> = new Map();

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

  _lookupPose(name: string): HandPoseData | undefined {
    return this.poses.get(name) ?? POSES[name];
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

const _finger = new THREE.Vector3();
const _back = new THREE.Vector3();

/** Right-handed hand basis from a finger direction and a back-of-hand direction. */
export function handBasis(
  out: THREE.Quaternion,
  finger: ArrayLike<number>,
  back: ArrayLike<number>
): THREE.Quaternion {
  return aimBone(out, _finger.fromArray(finger), _back.fromArray(back));
}
