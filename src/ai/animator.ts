/** Allocation-free soldier animation: locomotion, additive layers, then one-shots.
 * After writing bones, normal-path IK runs feet, aim, look-at, then support hand, subject to guards.
 * Locomotion phase follows measured ground travel; aim residual is clamped across the spine.
 */

import * as THREE from 'three';

import { DEG } from '../core/math.ts';
import * as C from './clips.ts';
import type { LadderDirection, LadderPhase } from './ladder.ts';
import { BORE_DIR, Rig } from './rig.ts';
import type { SoldierWeapon } from './soldier.ts';

const _dp = new THREE.Vector3();
const _ds = new THREE.Vector3();

/** World rotation from a current matrixWorld. `update()` refreshes the actor's
 * skeleton before IK and every IK edit refreshes the edited subtree, so the
 * ancestor walk in getWorldQuaternion() would only recompute the same matrices. */
function worldQuat(object: THREE.Object3D, out: THREE.Quaternion): THREE.Quaternion {
  object.matrixWorld.decompose(_dp, out, _ds);
  return out;
}

/** Pose accumulator handed to clip functions. */
class Poser {
  readonly rig: Rig;
  readonly d3: Float32Array;
  hipOff: THREE.Vector3 = new THREE.Vector3();
  w: number = 1;

  constructor(rig: Rig) {
    this.rig = rig;
    this.d3 = new Float32Array(rig.count * 3);
  }

  reset(): void {
    this.d3.fill(0);
    this.hipOff.set(0, 0, 0);
    this.w = 1;
  }

  /** additive euler delta in degrees */
  d(name: string, x: number, y: number, z: number): void {
    const i = this.rig.index(name);
    const w = this.w;
    this.d3[i * 3] += x * w;
    this.d3[i * 3 + 1] += y * w;
    this.d3[i * 3 + 2] += z * w;
  }

  hip(dx: number, dy: number, dz: number): void {
    const w = this.w;
    this.hipOff.x += dx * w;
    this.hipOff.y += dy * w;
    this.hipOff.z += dz * w;
  }
}

export interface FloorHit {
  y: number;
  nx: number;
  ny: number;
  nz: number;
}
type FloorProbe = (x: number, z: number, y: number, out: FloorHit) => boolean;
type ClipName = keyof typeof C.CLIPS;
interface AnimatorState {
  clip: ClipName;
  speed: number;
  aimTarget: THREE.Vector3 | null;
  lookTarget: THREE.Vector3 | null;
  aimWeight: number;
  suppress: number;
}
interface AnimatorOptions {
  weapon?: SoldierWeapon;
  probe?: FloorProbe;
  scale?: number;
}
export class Animator {
  rig!: Rig;
  bones!: THREE.Bone[];
  probe!: FloorProbe | undefined;
  scale!: number;
  P!: Poser;
  iHandR!: number;
  armL!: [number, number, number];
  legs!: [[number, number, number], [number, number, number]];
  /** [bone, share of the correction] for aim twist and head look; built once. */
  aimSpread!: ReadonlyArray<readonly [number, number]>;
  lookSpread!: ReadonlyArray<readonly [number, number]>;
  boreLocal!: THREE.Vector3;
  muzzleLocal!: THREE.Vector3;
  foregripLocal!: THREE.Vector3;
  magLocal!: THREE.Vector3;
  ejectLocal!: THREE.Vector3;
  climbing = false;
  climbTravel = 0;
  climbDirection: LadderDirection = 'up';
  climbPhase: LadderPhase = 'align';
  /**
   * @param rig    the shared Rig
   * @param bones  this instance's THREE.Bone array (same order as the rig)
   * @param opts   { weapon, probe, scale }
   */
  state: AnimatorState = {
    clip: 'idle',
    speed: 0,
    aimTarget: null,
    lookTarget: null,
    aimWeight: 1,
    suppress: 0,
  };
  phase: number = 0;
  /** True for one `update()` when a boot lands; the agent turns it into `ai:footstep`. */
  footfall: boolean = false;
  _stepClock: number = 0;
  prevClip: ClipName = 'idle';
  blend: number = 1; // weight of the current clip vs the previous one
  // one-shot timers (negative = inactive)
  recoilT: number = -1;
  recoilK: number = 1;
  hitT: number = -1;
  hitRegion: string = 'torso';
  hitSide: number = 1;
  hitK: number = 1;
  reloadT: number = -1;
  reloadDur: number = 2.4;
  vaultT: number = -1;
  vaultDur: number = 0.85;
  turnT: number = -1;
  turnDir: number = 1;
  /* ---- scratch ---- */
  _q: THREE.Quaternion = new THREE.Quaternion();
  _q2: THREE.Quaternion = new THREE.Quaternion();
  _q3: THREE.Quaternion = new THREE.Quaternion();
  _qa: THREE.Quaternion = new THREE.Quaternion();
  _qb: THREE.Quaternion = new THREE.Quaternion();
  _qc: THREE.Quaternion = new THREE.Quaternion();
  _qd: THREE.Quaternion = new THREE.Quaternion();
  _e: THREE.Euler = new THREE.Euler();
  _v: THREE.Vector3 = new THREE.Vector3();
  _v2: THREE.Vector3 = new THREE.Vector3();
  _v3: THREE.Vector3 = new THREE.Vector3();
  _v4: THREE.Vector3 = new THREE.Vector3();
  _v5: THREE.Vector3 = new THREE.Vector3();
  _pole: THREE.Vector3 = new THREE.Vector3();
  _elbow: THREE.Vector3 = new THREE.Vector3();
  _target: THREE.Vector3 = new THREE.Vector3();
  _front: THREE.Vector3 = new THREE.Vector3();
  _probeOut: FloorHit = { y: 0, nx: 0, ny: 1, nz: 0 };
  _footY: [number, number] = [0, 0];
  _footN: [THREE.Vector3, THREE.Vector3] = [new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 1, 0)];
  muzzleWorld: THREE.Vector3 = new THREE.Vector3();
  muzzleDir: THREE.Vector3 = new THREE.Vector3(0, 0, 1);
  ejectWorld: THREE.Vector3 = new THREE.Vector3();

  constructor(rig: Rig, bones: THREE.Bone[], opts: AnimatorOptions = {}) {
    this.rig = rig;
    this.bones = bones;
    this.probe = opts.probe;
    this.scale = opts.scale ?? 1;

    this.P = new Poser(rig);

    /* ---- indices we touch often ---- */
    this.iHandR = rig.index('HandR');
    this.armL = [rig.index('UpperArmL'), rig.index('ForearmL'), rig.index('HandL')];
    this.legs = [
      [rig.index('UpLegR'), rig.index('LegR'), rig.index('FootR')],
      [rig.index('UpLegL'), rig.index('LegL'), rig.index('FootL')],
    ];
    this.aimSpread = [
      [rig.index('Spine'), 0.12],
      [rig.index('Spine1'), 0.34],
      [rig.index('Spine2'), 0.54],
    ];
    this.lookSpread = [
      [rig.index('Neck'), 0.4],
      [rig.index('Head'), 0.6],
    ];

    /* ---- weapon anchors, expressed in HandR bind-local space ---- */
    const qInv = rig.bindQuat[this.iHandR].clone().invert();
    const handPos = rig.bindPos[this.iHandR];
    const toLocal = (p: [number, number, number]): THREE.Vector3 =>
      new THREE.Vector3(p[0] - handPos.x, p[1] - handPos.y, p[2] - handPos.z).applyQuaternion(qInv);
    this.boreLocal = new THREE.Vector3(...BORE_DIR).applyQuaternion(qInv).normalize();
    const { weapon } = opts;
    this.muzzleLocal = weapon ? toLocal(weapon.muzzle) : new THREE.Vector3(0, 0, 0.4);
    this.foregripLocal = weapon ? toLocal(weapon.foregrip) : new THREE.Vector3(0, 0, 0.2);
    this.magLocal = weapon ? toLocal(weapon.magBottom) : new THREE.Vector3(0, -0.2, 0);
    this.ejectLocal = weapon ? toLocal(weapon.ejection) : new THREE.Vector3(0, 0, 0);
  }

  setState(s: Partial<AnimatorState>): void {
    const st = this.state;
    if (s.clip !== undefined && s.clip !== st.clip) {
      this.prevClip = st.clip;
      this.blend = 0;
    }
    Object.assign(st, s);
  }

  /** Actual cumulative absolute vertical metres from the motor, never elapsed time.
   * Call with active=false on exit/reset; the live owner supplies wall facing.
   * Existing one-shots are cancelled, not resumed from a stale climbing pose.
   */
  setClimb(active: boolean, travel: number, direction: LadderDirection, phase: LadderPhase): void {
    this.climbing = active;
    this.climbTravel = active ? travel : 0;
    this.climbDirection = active ? direction : 'up';
    this.climbPhase = active ? phase : 'align';
    if (active) {
      this.footfall = false;
      this.recoilT = this.hitT = this.reloadT = this.vaultT = this.turnT = -1;
    }
  }

  fire(strength = 1): void {
    if (this.climbing) return;
    this.recoilT = 0;
    this.recoilK = strength;
  }

  hit(region = 'torso', side = 1, strength = 1): void {
    if (this.climbing) return;
    this.hitT = 0;
    this.hitRegion = region;
    this.hitSide = side;
    this.hitK = strength;
  }

  reload(duration = 2.4): void {
    if (this.climbing) return;
    this.reloadT = 0;
    this.reloadDur = duration;
  }

  get reloading(): boolean {
    return this.reloadT >= 0;
  }

  vault(duration = 0.85): void {
    if (this.climbing) return;
    this.vaultT = 0;
    this.vaultDur = duration;
  }

  get vaulting(): boolean {
    return this.vaultT >= 0;
  }

  turn(dir: number): void {
    if (this.climbing || this.turnT >= 0) return;
    this.turnT = 0;
    this.turnDir = dir >= 0 ? 1 : -1;
  }

  update(dt: number): void {
    this.footfall = false;
    const st = this.state;
    const P = this.P;

    // Exclusive travel-driven pose: no gait clock, additives or ground/weapon IK.
    // Keep the normal LOD gate and refresh outputs for hitboxes and FX.
    if (this.climbing) {
      P.reset();
      C.climb(P, this.climbTravel, this.climbDirection, this.climbPhase);
      this._writePose();
      this.bones[0].updateMatrixWorld(true);
      this._updateMuzzle();
      return;
    }

    /* --- phase advance: stride length keeps the feet stuck to the ground --- */
    const clip = st.clip;
    const strideHz =
      clip === 'run'
        ? Math.max(1.1, st.speed / 2.05)
        : clip === 'walk'
          ? Math.max(0.55, st.speed / 1.42)
          : clip === 'crouchWalk'
            ? Math.max(0.4, st.speed / 0.95)
            : 0.19; // idle breathing rate
    const advance = dt * strideHz;
    this.phase = (this.phase + advance) % 1;
    if (this.blend < 1) this.blend = Math.min(1, this.blend + dt / 0.18);

    /* --- foot plant: two contacts per gait cycle ------------------------- */
    // Half a cycle apart, which is where the gait clips plant their feet (measured
    // off the rig). A clock in cycles, not a bucket index: one update holds more
    // than one half cycle when the animation LOD skipped evaluations, and an index
    // compared mod 2 counts those contacts as nothing. It advances with the phase
    // the feet are drawn from — idle included — so the two cannot drift.
    const gaiting = clip === 'walk' || clip === 'run' || clip === 'crouchWalk';
    this._stepClock += advance;
    if (this._stepClock >= 0.5) {
      this._stepClock %= 0.5;
      this.footfall = gaiting;
    }

    /* --- layer 1: locomotion, crossfaded --- */
    P.reset();
    const fn = C.CLIPS[clip];
    const prev = C.CLIPS[this.prevClip];
    if (this.blend < 1) {
      P.w = 1 - this.blend;
      prev(P, this.phase);
      P.w = this.blend;
      fn(P, this.phase);
    } else {
      P.w = 1;
      fn(P, this.phase);
    }

    /* --- layer 2: additives --- */
    P.w = 1;
    if (st.aimWeight > 0 && !this.vaulting)
      C.aimAdd(P, st.aimWeight * (1 - (this.reloadT >= 0 ? 0.6 : 0)));
    if (st.suppress > 0) C.suppressAdd(P, Math.min(1, st.suppress));
    if (this.recoilT >= 0) {
      C.recoilAdd(P, this.recoilT, this.recoilK);
      this.recoilT += dt;
      if (this.recoilT > 0.3) this.recoilT = -1;
    }
    if (this.hitT >= 0) {
      C.hitAdd(P, this.hitRegion, this.hitT, this.hitSide, this.hitK);
      this.hitT += dt;
      if (this.hitT > 0.55) this.hitT = -1;
    }
    if (this.reloadT >= 0) {
      C.reloadAdd(P, this.reloadT / this.reloadDur);
      this.reloadT += dt;
      if (this.reloadT > this.reloadDur) this.reloadT = -1;
    }
    if (this.turnT >= 0) {
      C.turnStep(P, this.turnT / 0.42, this.turnDir);
      this.turnT += dt;
      if (this.turnT > 0.42) this.turnT = -1;
    }
    if (this.vaultT >= 0) {
      const t = this.vaultT / this.vaultDur;
      P.w = 1;
      C.vault(P, t);
      this.vaultT += dt;
      if (this.vaultT > this.vaultDur) this.vaultT = -1;
    }

    /* --- write the pose --- */
    this._writePose();

    /* --- IK --- */
    const root = this.bones[0];
    root.updateMatrixWorld(true);

    if (!this.vaulting) this._footIk();
    if (st.aimTarget && st.aimWeight > 0.01 && !this.vaulting)
      this._aimIk(this._ahead(st.aimTarget), st.aimWeight);
    if (st.lookTarget) this._lookAt(this._ahead(st.lookTarget), Math.max(0.35, st.aimWeight));
    this._supportHandIk();
    this._updateMuzzle();
  }

  _writePose(): void {
    const rig = this.rig;
    const bones = this.bones;
    const d3 = this.P.d3;
    const e = this._e;
    const q = this._q;
    for (let i = 0; i < rig.count; i++) {
      const x = d3[i * 3],
        y = d3[i * 3 + 1],
        z = d3[i * 3 + 2];
      const b = bones[i];
      if (x || y || z) {
        e.set(x * DEG, y * DEG, z * DEG, 'XYZ');
        q.setFromEuler(e);
        b.quaternion.copy(rig.localQuat[i]).multiply(q);
      } else {
        b.quaternion.copy(rig.localQuat[i]);
      }
      if (i === 0) {
        b.position.copy(rig.localPos[i]).add(this.P.hipOff);
      } else {
        b.position.copy(rig.localPos[i]);
      }
      b.updateMatrix();
    }
  }

  _wp(i: number, out: THREE.Vector3): THREE.Vector3 {
    const m = this.bones[i].matrixWorld.elements;
    return out.set(m[12], m[13], m[14]);
  }

  _wq(i: number, out: THREE.Quaternion): THREE.Quaternion {
    return worldQuat(this.bones[i], out);
  }

  /** Rotate bone `i` in world space by quaternion `dq`, keeping its position. */
  _applyWorld(i: number, dq: THREE.Quaternion): void {
    const b = this.bones[i];
    const parent = b.parent;
    // NOTE: private scratch — callers pass their own quaternions in as `dq`,
    // so this must never reuse the shared _q/_q2/_q3 slots.
    const q = this._qa;
    if (parent) worldQuat(parent, q);
    else q.identity();
    const cur = this._qb.copy(q).multiply(b.quaternion); // current world
    cur.premultiply(dq);
    b.quaternion.copy(q.invert()).multiply(cur);
    b.updateMatrix();
    b.updateMatrixWorld(true);
  }

  /** Point bone `i`'s +Y axis along `dir` (world, unit), preserving twist. */
  _aimBone(i: number, dir: THREE.Vector3): void {
    const wq = this._wq(i, this._qc);
    const cur = this._v5.set(0, 1, 0).applyQuaternion(wq);
    const dq = this._qd.setFromUnitVectors(cur, dir);
    this._applyWorld(i, dq);
  }

  /** A target behind the body, mirrored to the front: the shortest turn to it would dip the
   * head and gun through the floor. Level with the shoulders both agree, so nothing snaps. */
  _ahead(target: THREE.Vector3): THREE.Vector3 {
    const body = this.bones[0].parent;
    if (!body) return target;
    const m = body.matrixWorld.elements;
    const length = Math.hypot(m[8], m[10]);
    const x = m[8] / length,
      z = m[10] / length;
    const behind = (target.x - m[12]) * x + (target.z - m[14]) * z;
    if (behind >= 0) return target;
    return this._front.set(target.x - 2 * behind * x, target.y, target.z - 2 * behind * z);
  }

  _aimIk(target: THREE.Vector3, weight: number): void {
    for (let iter = 0; iter < 2; iter++) {
      const hand = this.bones[this.iHandR];
      const bore = this._v
        .copy(this.boreLocal)
        .applyQuaternion(this._wq(this.iHandR, this._q2))
        .normalize();
      const muzzle = this._v2.copy(this.muzzleLocal).applyMatrix4(hand.matrixWorld);
      const want = this._v3.copy(target).sub(muzzle);
      if (want.lengthSq() < 1e-6) return;
      want.normalize();
      const dot = Math.min(1, Math.max(-1, bore.dot(want)));
      let ang = Math.acos(dot) * weight;
      if (ang < 0.0015) return;
      // clamp how far the spine will twist before the body has to turn
      const maxThisIter = iter === 0 ? 0.9 : 0.35;
      if (ang > maxThisIter) ang = maxThisIter;
      const axis = this._v4.crossVectors(bore, want);
      if (axis.lengthSq() < 1e-10) return;
      axis.normalize();
      for (const [bi, f] of this.aimSpread) {
        this._q3.setFromAxisAngle(axis, ang * f);
        this._applyWorld(bi, this._q3);
      }
    }
  }

  _lookAt(target: THREE.Vector3, weight: number): void {
    // the head's forward is its local +Z
    for (const [bi, f] of this.lookSpread) {
      const wq = this._wq(bi, this._q2);
      const fwd = this._v.set(0, 0, 1).applyQuaternion(wq);
      const want = this._v2.copy(target).sub(this._wp(bi, this._v3));
      if (want.lengthSq() < 1e-6) return;
      want.normalize();
      const dot = Math.min(1, Math.max(-1, fwd.dot(want)));
      let ang = Math.acos(dot) * weight * f;
      if (ang < 0.002) continue;
      if (ang > 0.5) ang = 0.5; // ~29 deg per bone per frame cap
      const axis = this._v4.crossVectors(fwd, want);
      if (axis.lengthSq() < 1e-10) continue;
      axis.normalize();
      this._q3.setFromAxisAngle(axis, ang);
      this._applyWorld(bi, this._q3);
    }
  }

  _supportHandIk(): void {
    const bodyRoot = this.bones[0].parent;
    if (!bodyRoot) return;
    const hand = this.bones[this.iHandR];
    const t = this._target;
    if (this.vaulting) return;
    if (this.reloadT >= 0) {
      const p = this.reloadT / this.reloadDur;
      // magwell -> chest pouch -> magwell -> slap -> back to the handguard
      const mag = this._v.copy(this.magLocal).applyMatrix4(hand.matrixWorld);
      const grip = this._v2.copy(this.foregripLocal).applyMatrix4(hand.matrixWorld);
      // chest pouch in world space, from the actor root
      const chest = this._v3.set(0.02, 1.19, 0.17).applyMatrix4(bodyRoot.matrixWorld);
      if (p < 0.18) t.copy(grip).lerp(mag, p / 0.18);
      else if (p < 0.42) t.copy(mag).lerp(chest, (p - 0.18) / 0.24);
      else if (p < 0.62) t.copy(chest).lerp(mag, (p - 0.42) / 0.2);
      else if (p < 0.78) t.copy(mag);
      else t.copy(mag).lerp(grip, (p - 0.78) / 0.22);
    } else {
      t.copy(this.foregripLocal).applyMatrix4(hand.matrixWorld);
    }
    // pole: elbow down and out to the character's left
    this._pole.set(0.6, -1, -0.25).applyQuaternion(worldQuat(bodyRoot, this._q2));
    this._twoBone(this.armL, t, this._pole);
  }

  _footIk(): void {
    if (!this.probe) return;
    const bodyRoot = this.bones[0].parent;
    if (!bodyRoot) return;
    const s = this.scale;
    const ankleH = 0.088 * s;
    let drop = 0;
    for (let k = 0; k < 2; k++) {
      const ankle = this._wp(this.legs[k][2], this._v);
      const ok = this.probe(ankle.x, ankle.z, ankle.y + 0.55 * s, this._probeOut);
      if (!ok) {
        this._footY[k] = ankle.y;
        this._footN[k].set(0, 1, 0);
        continue;
      }
      const want = this._probeOut.y + ankleH;
      this._footY[k] = want;
      this._footN[k].set(this._probeOut.nx, this._probeOut.ny, this._probeOut.nz);
      const d = want - ankle.y;
      if (d < drop) drop = d;
    }
    drop = Math.max(-0.32 * s, drop);
    if (drop < -0.002) {
      const b = this.bones[0];
      b.position.y += drop / s; // hips offset is in the actor's local space
      b.updateMatrix();
      b.updateMatrixWorld(true);
    }
    for (let k = 0; k < 2; k++) {
      const leg = this.legs[k];
      const ankle = this._wp(leg[2], this._v);
      const target = this._target.set(ankle.x, Math.max(this._footY[k], ankle.y - 0.001), ankle.z);
      // knee pole: forward, in the actor's facing
      this._pole
        .set(k === 0 ? -0.12 : 0.12, 0.05, 1)
        .applyQuaternion(worldQuat(bodyRoot, this._q2));
      this._twoBone(leg, target, this._pole);
      // roll the sole onto the ground plane
      const n = this._footN[k];
      if (n.y < 0.999) {
        const foot = leg[2];
        const up = this._v2.set(0, 0, 1).applyQuaternion(this._wq(foot, this._q2));
        const dot = Math.min(1, Math.max(-1, up.dot(n)));
        let ang = Math.acos(dot);
        if (ang > 0.35) ang = 0.35;
        const axis = this._v4.crossVectors(up, n);
        if (axis.lengthSq() > 1e-10) {
          axis.normalize();
          this._q3.setFromAxisAngle(axis, ang);
          this._applyWorld(foot, this._q3);
        }
      }
    }
  }

  /**
   * Classic analytic two-bone IK. `chain` = [upper, lower, end] bone indices.
   * Preserves the bones' twist and never over-extends.
   */
  _twoBone(chain: [number, number, number], target: THREE.Vector3, pole: THREE.Vector3): void {
    const [iu, il, ie] = chain;
    const A = this._wp(iu, this._v);
    const B = this._wp(il, this._v2);
    const Cp = this._wp(ie, this._v3);
    const l1 = A.distanceTo(B);
    const l2 = B.distanceTo(Cp);
    if (l1 < 1e-5 || l2 < 1e-5) return;
    const dir = this._v4.copy(target).sub(A);
    let d = dir.length();
    if (d < 1e-5) return;
    dir.multiplyScalar(1 / d);
    const min = Math.abs(l1 - l2) + 1e-4;
    const max = l1 + l2 - 1e-4;
    d = Math.min(max, Math.max(min, d));
    const a = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
    // pole component perpendicular to the limb axis
    const perp = this._elbow.copy(pole).addScaledVector(dir, -pole.dot(dir));
    if (perp.lengthSq() < 1e-8) perp.set(0, 1, 0).addScaledVector(dir, -dir.y);
    perp.normalize();
    // elbow/knee position
    const ex = A.x + dir.x * a + perp.x * h;
    const ey = A.y + dir.y * a + perp.y * h;
    const ez = A.z + dir.z * a + perp.z * h;
    // upper segment
    const toE = this._elbow.set(ex - A.x, ey - A.y, ez - A.z);
    if (toE.lengthSq() < 1e-10) return;
    this._aimBone(iu, toE.normalize());
    // lower segment (world matrices refreshed by _aimBone)
    const B2 = this._wp(il, this._v2);
    const toT = this._elbow.set(target.x - B2.x, target.y - B2.y, target.z - B2.z);
    if (toT.lengthSq() < 1e-10) return;
    this._aimBone(il, toT.normalize());
  }

  _updateMuzzle(): void {
    const hand = this.bones[this.iHandR];
    this.muzzleWorld.copy(this.muzzleLocal).applyMatrix4(hand.matrixWorld);
    this.ejectWorld.copy(this.ejectLocal).applyMatrix4(hand.matrixWorld);
    this.muzzleDir.copy(this.boreLocal).applyQuaternion(worldQuat(hand, this._q2)).normalize();
  }

  /** World position of a bone, for hitboxes and FX. */
  bonePos(name: string, out: THREE.Vector3): THREE.Vector3 {
    return this._wp(this.rig.index(name), out);
  }
}
