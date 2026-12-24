import * as THREE from 'three';

import { clamp01, smootherstep } from '../core/math.ts';
import { handBasis } from './hands.ts';
import type { ViewPoseKey } from './runtime-types.ts';
import type { Viewmodel } from './viewmodel.ts';

/** Duration of the arm throw, and the beat where the grenade leaves. The
 *  long throw is the big overhead heave; the short throw is a faster, more
 *  compact toss with a much earlier release. */
const GRENADE_THROW_T = 0.52;
const GRENADE_RELEASE_AT = 0.3;
const GRENADE_SHORT_THROW_T = 0.4;
const GRENADE_SHORT_RELEASE_AT = 0.22;
const GRENADE_COOK_BLEND_T = 0.16;

/** Idle hold at chest height, the left index hooked through the pull ring. The
 *  left wrist follows from `MESH_pin`: its middle phalanx crosses the ring's
 *  plane and pulls on the far rim. */
const GRENADE_HOLD = {
  hand: [0.07, 0.04, -0.13],
  finger: [0.06, 0.6, -0.8],
  back: [0.58, 0.38, -0.72],
  lhand: [-0.1613, -0.0199, -0.1693],
  lfinger: [0.3626, 0.9288, -0.0766],
  lback: [-0.6345, 0.3062, 0.7097],
};

/** Left-hand directions shared by both throws: clear with the pin, then swing down and out. */
const LEFT_COOK = { lfinger: [0.42, 0.9, -0.12], lback: [-0.58, 0.36, 0.73] };
const LEFT_WIND_UP = { lfinger: [0.44, 0.87, -0.2], lback: [-0.56, 0.4, 0.72] };
const LEFT_RELEASE = { lfinger: [0.44, 0.82, -0.36], lback: [-0.54, 0.48, 0.69] };
const LEFT_FALL = { lfinger: [0.42, 0.76, -0.5], lback: [-0.52, 0.56, 0.65] };

/** Long cook: cocked high-right, palm toward the eye. */
const GRENADE_COOK_LONG = {
  t: 0,
  hand: [0.0131, 0.2084, 0.0136],
  finger: [0.05, 0.67, -0.74],
  back: [0.61, 0.4, -0.68],
  lhand: [-0.225, -0.075, -0.14],
  ...LEFT_COOK,
};

/** Short cook: same palm, mid-right chest. */
const GRENADE_COOK_SHORT = {
  t: 0,
  hand: [0.06, 0.12, -0.06],
  finger: [0.08, 0.58, -0.81],
  back: [0.58, 0.4, -0.71],
  lhand: [-0.225, -0.065, -0.145],
  ...LEFT_COOK,
};

/** Both throws end with the empty hand falling out of frame, clear of the draw. */
const GRENADE_FOLLOW_THROUGH = {
  t: 1,
  hand: [0.0, -0.08, -0.12],
  finger: [-0.12, -0.3, -0.95],
  back: [0.3, 0.86, -0.42],
  lhand: [-0.26, -0.3, -0.05],
  ...LEFT_FALL,
  rpose: 'relaxed',
};

/** Long throw: wind up above the cook, then heave forward. */
const GRENADE_THROW_KEYS = [
  GRENADE_COOK_LONG,
  {
    t: 0.28,
    hand: [0.05, 0.26, 0.02],
    finger: [0.02, 0.78, -0.63],
    back: [0.64, 0.32, -0.7],
    lhand: [-0.24, -0.09, -0.13],
    ...LEFT_WIND_UP,
  },
  {
    t: 0.58,
    hand: [0.05, 0.2, -0.08],
    finger: [0.04, 0.48, -0.88],
    back: [0.54, 0.48, -0.69],
    lhand: [-0.25, -0.13, -0.1],
    ...LEFT_RELEASE,
    rpose: 'release',
  },
  {
    t: 0.78,
    hand: [0.04, 0.12, -0.16],
    finger: [0.05, 0.12, -0.99],
    back: [0.42, 0.66, -0.62],
    lhand: [-0.26, -0.2, -0.07],
    ...LEFT_FALL,
    rpose: 'release',
  },
  GRENADE_FOLLOW_THROUGH,
];

/** Short throw: snap from the chest cock, no overhead. */
const GRENADE_THROW_SHORT_KEYS = [
  GRENADE_COOK_SHORT,
  {
    t: 0.26,
    hand: [0.08, 0.14, -0.02],
    finger: [0.08, 0.52, -0.85],
    back: [0.56, 0.42, -0.71],
    lhand: [-0.23, -0.08, -0.13],
    ...LEFT_WIND_UP,
  },
  {
    t: 0.55,
    hand: [0.07, 0.15, -0.1],
    finger: [0.08, 0.38, -0.92],
    back: [0.5, 0.52, -0.69],
    lhand: [-0.24, -0.12, -0.1],
    ...LEFT_RELEASE,
    rpose: 'release',
  },
  {
    t: 0.76,
    hand: [0.05, 0.08, -0.14],
    finger: [0.08, 0.1, -0.99],
    back: [0.4, 0.68, -0.62],
    lhand: [-0.25, -0.18, -0.07],
    ...LEFT_FALL,
    rpose: 'release',
  },
  GRENADE_FOLLOW_THROUGH,
];

const _handR = new THREE.Vector3();
const _handQuatR = new THREE.Quaternion();
const _handL = new THREE.Vector3();
const _handQuatL = new THREE.Quaternion();

/** The grenade in hand: its idle hold, cook and throw animation. */
export class HeldGrenade {
  // ---- grenade (held in the right hand while cooking / throwing) --------
  // The shared world mesh, slightly enlarged so it reads at arm's length;
  // parented to the hand so it rides the arm through the throw.
  group: THREE.Group = new THREE.Group();
  /** Seated in `group` until the cook, then carried off by the left hand. */
  private pin: THREE.Object3D | null = null;
  // 0 = none, 1 = held / cooking, 2 = throwing. The throw is a short
  // hand-rolled timeline (the clip system animates the weapon, not the arms)
  // that fires `onClipEvent('grenade:release')` at the release beat. The
  // active timeline is chosen by throw(type): 'long' is the big
  // overhead heave, 'short' the compact toss.
  state: 0 | 1 | 2 = 0;
  throwT: number = 0;
  private released: boolean = false;
  private keys: (ViewPoseKey & { t: number })[] = GRENADE_THROW_KEYS;
  private duration: number = GRENADE_THROW_T;
  releaseAt: number = GRENADE_RELEASE_AT;
  private cookType: string | null = null;
  cookBlend: number = 0;
  private fingerR: Float32Array = new Float32Array(3);
  private backR: Float32Array = new Float32Array(3);
  private fingerL: Float32Array = new Float32Array(3);
  private backL: Float32Array = new Float32Array(3);

  constructor(private readonly vm: Viewmodel) {
    this.group.name = 'ow-grenade';
    this.group.scale.setScalar(1.35);
    // Palm-local: fingers -Z, palm -Y. Fuze on camera, spoon on the 3/4.
    this.group.position.set(0.0, -0.032, -0.068);
    this.group.rotation.set(Math.PI + 0.28, 0.78, 0.1);
    this.group.visible = false;
    vm.armR.hand.add(this.group);
  }

  /** Arm a grenade: stow the weapon, grenade in the right hand. */
  hold(): void {
    const { vm } = this;
    if (this.state === 1) return;
    // The radio and the grenade are exclusive holds — one ends the other.
    if (vm.heldRadio.state === 1) vm.heldRadio.end();
    if (vm.heldBandage.state === 1) vm.heldBandage.end();
    this.state = 1;
    this.throwT = 0;
    this.released = false;
    this.cookType = null;
    this.cookBlend = 0;
    this.group.visible = true;
    const w = vm.active;
    if (w) w.group.visible = false;
  }

  /** Pin pulled: blend from the idle hold into the cook pose for `type`. */
  cook(type: string = 'long'): void {
    const { vm } = this;
    if (this.state !== 1) return;
    this.cookType = type === 'short' ? 'short' : 'long';
    if (!this.pin) return;
    // Hand over from the exact hold: the hands may not have been solved there yet.
    this.applyPose(GRENADE_HOLD, GRENADE_HOLD, 1);
    vm.armL.hand.attach(this.pin);
  }

  /** Return the pin to the next grenade, hidden along with it. */
  seatPin(pin: THREE.Object3D): void {
    this.pin = pin;
    pin.position.set(0, 0, 0);
    pin.quaternion.identity();
    pin.scale.setScalar(1);
    this.group.add(pin);
  }

  /** Release: the arm throws; fires `grenade:release` at the release beat.
   *  `type` selects the animation: 'long' (overhead heave) or 'short'
   *  (compact toss) — each has its own keyframes and release timing. */
  throw(type: string = 'long'): void {
    if (this.state !== 1) return;
    this.state = 2;
    this.throwT = 0;
    this.released = false;
    this.cookType = type === 'short' ? 'short' : 'long';
    this.cookBlend = 1;
    if (type === 'short') {
      this.keys = GRENADE_THROW_SHORT_KEYS;
      this.duration = GRENADE_SHORT_THROW_T;
      this.releaseAt = GRENADE_SHORT_RELEASE_AT;
    } else {
      this.keys = GRENADE_THROW_KEYS;
      this.duration = GRENADE_THROW_T;
      this.releaseAt = GRENADE_RELEASE_AT;
    }
  }

  /** Leave the grenade state: thrown, overcooked, dead or reset. */
  end(): void {
    const { vm } = this;
    if (this.state === 0) return;
    this.state = 0;
    this.throwT = 0;
    this.released = false;
    this.cookType = null;
    this.cookBlend = 0;
    this.group.visible = false;
    if (this.pin) this.seatPin(this.pin);
    const w = vm.active;
    if (w) w.group.visible = true;
  }

  /**
   * World position the thrown grenade leaves from: the grenade mesh's
   * position at the release beat, in viewScene space (= world space because
   * the anchor tracks the camera).
   */
  releasePoint(out: THREE.Vector3): THREE.Vector3 {
    const { vm } = this;
    vm.armR.root.updateMatrixWorld();
    out.setFromMatrixPosition(this.group.matrixWorld);
    return out;
  }

  /** Lerp two grenade pose keys into the shared hand targets. */
  private applyPose(a: ViewPoseKey, b: ViewPoseKey, w: number): void {
    const { vm } = this;
    _handR.set(
      a.hand[0] + (b.hand[0] - a.hand[0]) * w,
      a.hand[1] + (b.hand[1] - a.hand[1]) * w,
      a.hand[2] + (b.hand[2] - a.hand[2]) * w
    );
    const finger = this.fingerR;
    finger[0] = a.finger[0] + (b.finger[0] - a.finger[0]) * w;
    finger[1] = a.finger[1] + (b.finger[1] - a.finger[1]) * w;
    finger[2] = a.finger[2] + (b.finger[2] - a.finger[2]) * w;
    const back = this.backR;
    back[0] = a.back[0] + (b.back[0] - a.back[0]) * w;
    back[1] = a.back[1] + (b.back[1] - a.back[1]) * w;
    back[2] = a.back[2] + (b.back[2] - a.back[2]) * w;
    handBasis(_handQuatR, finger, back);
    const rpose = w < 0.45 ? (a.rpose ?? 'grenade') : (b.rpose ?? 'grenade');
    if (vm.armR.pose !== rpose) vm.armR.setPose(rpose, 0.1);
    vm.armR.solve(_handR, _handQuatR);
    _handL.set(
      a.lhand[0] + (b.lhand[0] - a.lhand[0]) * w,
      a.lhand[1] + (b.lhand[1] - a.lhand[1]) * w,
      a.lhand[2] + (b.lhand[2] - a.lhand[2]) * w
    );
    const lfinger = this.fingerL;
    lfinger[0] = a.lfinger[0] + (b.lfinger[0] - a.lfinger[0]) * w;
    lfinger[1] = a.lfinger[1] + (b.lfinger[1] - a.lfinger[1]) * w;
    lfinger[2] = a.lfinger[2] + (b.lfinger[2] - a.lfinger[2]) * w;
    const lback = this.backL;
    lback[0] = a.lback[0] + (b.lback[0] - a.lback[0]) * w;
    lback[1] = a.lback[1] + (b.lback[1] - a.lback[1]) * w;
    lback[2] = a.lback[2] + (b.lback[2] - a.lback[2]) * w;
    handBasis(_handQuatL, lfinger, lback);
    if (vm.armL.pose !== 'pinHook') vm.armL.setPose('pinHook', 0.1);
    vm.armL.solve(_handL, _handQuatL);
  }

  /** Advance the cook blend and the throw, releasing the grenade on its beat. */
  update(dt: number): void {
    const { vm } = this;
    if (this.state === 1) {
      const k = dt / GRENADE_COOK_BLEND_T;
      this.cookBlend = clamp01(this.cookBlend + (this.cookType ? k : -k));
    }
    if (this.state === 2 && !vm.debugFrozen) {
      this.throwT += dt;
      if (!this.released && this.throwT >= this.releaseAt) {
        this.released = true;
        this.group.visible = false;
        vm.onClipEvent?.('grenade:release', 'grenadeThrow');
      }
      if (this.throwT >= this.duration) {
        this.end();
        vm.play('draw'); // the rifle comes back up
        vm.onClipEvent?.('grenade:done', 'grenadeThrow');
      }
    }
  }

  /** Sample the grenade hand pose into the shared hand targets. */
  solveHands(): void {
    if (this.state === 2) {
      const t = smootherstep(0, 1, clamp01(this.throwT / this.duration));
      const keys = this.keys;
      let a = keys[0];
      let b = keys[keys.length - 1];
      let w = 1;
      for (let i = 0; i < keys.length - 1; i++) {
        if (keys[i + 1].t > t) {
          a = keys[i];
          b = keys[i + 1];
          const span = b.t - a.t;
          w = span > 1e-6 ? clamp01((t - a.t) / span) : 1;
          w = smootherstep(0, 1, w);
          break;
        }
      }
      this.applyPose(a, b, w);
      return;
    }
    const cook =
      this.cookType === 'short'
        ? GRENADE_COOK_SHORT
        : this.cookType === 'long'
          ? GRENADE_COOK_LONG
          : GRENADE_HOLD;
    const w = smootherstep(0, 1, this.cookBlend);
    this.applyPose(GRENADE_HOLD, cook, w);
  }
}
