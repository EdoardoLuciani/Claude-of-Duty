import * as THREE from 'three';

import { clamp01, lerp, smoothstep, TAU } from '../core/math.ts';
import { loadBandage } from './bandage-mesh.ts';
import {
  BLEED,
  CINCH,
  FEED,
  GUN_DOWN,
  HAUL,
  HEAL_BEATS,
  HEAL_SECONDS,
  LEFT_AIM,
  LEFT_ELBOW,
  LEFT_POSES,
  LEFT_ROLL,
  LEFT_WRIST,
  LOOSE,
  PRESS,
  PRONATION,
  REACH,
  RIGHT_BACK,
  RIGHT_FINGERS,
  RIGHT_HAND,
  RIGHT_POSES,
  RIGHT_RIDE,
  RIP,
  SLAP,
  SOAK,
  TENSION,
  type Track,
} from './bandage-motion.ts';
import {
  BANDAGE_ROLL_RADIUS,
  BANDAGE_SEGMENTS,
  BANDAGE_TURNS,
  BANDAGE_WOUND,
} from './bandage-path.ts';
import { aimBone, type Arm } from './hands.ts';
import type { Viewmodel } from './viewmodel.ts';

/** Where the right hand holds the roll by its end, axle in line with the fingers. The fingers lie
 * on the cloth, so the roll climbs towards them as it thins. */
const GRIP = { x: 0.003, y: -0.024, z: -0.146 };
/** Radius left when the cloth is spent: the closure bar. */
const CORE_RADIUS = 0.0055;
/** The hand slants this much towards the arm, clearing the fist it circles. */
const SLANT = 0.12;
const PRONATE = 0.95;
/** Right elbow, off screen in line with the wound arm, and its share of the hand's motion. It swings
 * with the hand's side of the arm (m), so the forearm passes around the fist and not through it. */
const RIGHT_ELBOW = new THREE.Vector3(0.47, -0.1, -0.325);
const ELBOW_FOLLOW = 0.15;
const ELBOW_SWING = 0.115;
const SHOULDER_L = new THREE.Vector3(-0.2, -0.3, 0.02);
const SHOULDER_R = new THREE.Vector3(0.24, -0.3, 0.06);
/** Looser laps stand this much farther off the arm. */
const LOOSE_FIT = 0.045;
/** Arms fall out of view after a cancel (s, m), then the gun returns. */
const DROP_TIME = 0.12;
const DROP = 0.46;
const GUN_DROP = 0.3;
const RAISE_TIME = 0.26;
const HURRIED_RAISE_TIME = 0.1;
/** Fall of the discarded pouch and of blood, m/s². */
const GRAVITY = 6.5;
/** Seconds after a squeeze until its last droplet is gone. */
const SPATTER_TIME = 0.5;

const WOUND_STATION = BANDAGE_WOUND[2];
const UP = new THREE.Vector3(0, 1, 0);
const AXLE_ALONG_ARM = new THREE.Quaternion().setFromAxisAngle(UP, Math.PI / 2);
const AXLE_ALONG_HAND = new THREE.Quaternion().setFromAxisAngle(UP, -Math.PI / 2);

const _axis = new THREE.Vector3();
const _up = new THREE.Vector3();
const _near = new THREE.Vector3();
const _back = new THREE.Vector3();
const _finger = new THREE.Vector3();
const _elbow = new THREE.Vector3();
const _wrist = new THREE.Vector3();
const _hand = new THREE.Vector3();
const _outward = new THREE.Vector3();
const _radial = new THREE.Vector3();
const _end = new THREE.Vector3();
const _sag = new THREE.Vector3();
const _v = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _ride = new THREE.Quaternion();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler(0, 0, 0, 'XYZ');

function sample(track: Track, t: number, out: THREE.Vector3): THREE.Vector3 {
  return out.set(track.at(t, 0), track.at(t, 1), track.at(t, 2));
}

/** A hit at `at` ringing through the arm, about -1..1. */
function ring(t: number, at: number): number {
  const since = t - at;
  return since <= 0 ? 0 : Math.exp(-since * 15) * Math.sin(since * 74);
}

function activePose<T extends { at: number }>(poses: readonly T[], t: number): T {
  let current = poses[0];
  for (const pose of poses) if (pose.at <= t) current = pose;
  return current;
}

/** Solve an arm whose elbow is given; the shoulder, out of view, follows to keep its length. */
function placeArm(
  arm: Arm,
  wrist: THREE.Vector3,
  hand: THREE.Quaternion,
  elbow: THREE.Vector3,
  shoulder: THREE.Vector3
): void {
  arm.bodyUp.copy(UP);
  arm.shoulder.copy(shoulder).sub(elbow).setLength(arm.l1).add(elbow);
  arm.solve(wrist, hand, elbow);
}

/**
 * Dressing the forearm wound. `bandage-motion.ts` keys the performance; here the cloth leads: the
 * strip runs straight from the last laid row to the roll, and the right hand goes where the roll is.
 */
export class HeldBandage {
  asset: Awaited<ReturnType<typeof loadBandage>> | null = null;
  state: number = 0;
  progress: number = 0;
  /** The arms are bandaging, so they are not on the gun. */
  posing = false;
  /** Worn on the left forearm; survives the heal until the next one. */
  private readonly dressing: THREE.Group = new THREE.Group();
  /** Seconds since a cancelled heal let the arms drop; negative when they are not dropping. */
  private dropping = -1;
  /** How far the gun is lowered, 1 out of view, and how fast it returns. */
  private low = 0;
  private raiseTime = RAISE_TIME;
  private beat = 0;
  private poseL = '';
  private poseR = '';
  /** Roll centre in camera space, and the pad and pouch poses fixed by their hand-over. */
  private readonly roll: THREE.Vector3 = new THREE.Vector3();
  private readonly padGrip: THREE.Matrix4 = new THREE.Matrix4();
  private readonly pouchAt: THREE.Vector3 = new THREE.Vector3();
  private readonly pouchTurn: THREE.Quaternion = new THREE.Quaternion();
  private readonly matrix: THREE.Matrix4 = new THREE.Matrix4();
  private readonly matrix2: THREE.Matrix4 = new THREE.Matrix4();
  private readonly scale: THREE.Vector3 = new THREE.Vector3();

  constructor(private readonly vm: Viewmodel) {}

  async load(): Promise<void> {
    const { vm, dressing } = this;
    const asset = (this.asset = await loadBandage());
    // Authored on the full-size arm, like its skin.
    dressing.scale.setScalar(vm.armL.scale);
    dressing.add(asset.wrap, asset.ribbon.mesh, asset.wound);
    vm.armL.forePivot.add(dressing);
    vm.rig.add(asset.roll, asset.pad, asset.pouch, asset.drops);
    asset.pouch.visible = false;
    // Both hand-overs happen at fixed times, so their poses are too.
    this.solve(SLAP);
    this.matrix.compose(vm.armR.hand.position, vm.armR.hand.quaternion, _v.set(1, 1, 1)).invert();
    this.padGrip.multiplyMatrices(this.matrix, this.armMatrix());
    this.solve(RIP);
    this.pouchAt.copy(asset.roll.position);
    this.pouchTurn.copy(asset.roll.quaternion);
    this.undress();
  }

  /** Every object to compile before play. */
  get parts(): THREE.Object3D[] {
    const { asset } = this;
    if (!asset) return [];
    const { wrap, ribbon, wound, roll, pad, pouch, drops } = asset;
    return [wrap, ribbon.mesh, wound, roll, pad, pouch, drops];
  }

  hold(): void {
    if (this.state === 1) return;
    this.undress();
    this.state = 1;
    this.progress = 0;
    this.beat = 0;
    this.dropping = -1;
    this.poseL = this.poseR = '';
  }

  setProgress(p: number): void {
    this.progress = clamp01(p);
    const t = this.progress * HEAL_SECONDS;
    while (this.beat < HEAL_BEATS.length && HEAL_BEATS[this.beat].at <= t)
      this.vm.onClipEvent?.(HEAL_BEATS[this.beat++].name, 'heal');
  }

  /** Stop bandaging. A finished dressing stays on; an unfinished one goes with the falling arms. */
  end(): void {
    if (this.state === 0) return;
    this.state = 0;
    this.raiseTime = RAISE_TIME;
    if (this.progress >= 1) {
      this.wear();
      this.returnGun();
    } else if (this.posing) this.dropping = 0;
    else this.undress();
  }

  /** The gun is needed now: skip the fall and bring it up fast. */
  hurry(): void {
    if (this.dropping >= 0) this.returnGun();
    this.raiseTime = HURRIED_RAISE_TIME;
  }

  /** Bare arm, everything stowed. */
  undress(): void {
    const { asset } = this;
    if (!asset) return;
    asset.reveal(0);
    asset.soak.value = asset.bleed.value = 0;
    asset.roll.add(asset.clip);
    for (const part of this.parts) part.visible = false;
  }

  /** Leave only the finished wrap and its closure on the arm. */
  private wear(): void {
    const { asset, dressing } = this;
    if (!asset) return;
    this.solve(HEAL_SECONDS);
    for (const part of this.parts) part.visible = part === asset.wrap;
    dressing.updateWorldMatrix(true, false);
    asset.clip.updateWorldMatrix(true, false);
    dressing.attach(asset.clip);
  }

  private returnGun(): void {
    if (this.dropping >= 0) this.undress();
    this.dropping = -1;
    this.posing = false;
    this.low = 1;
    this.showGun(true);
  }

  /** Droplets thrown from under the pad by the last hit or pull, falling in camera space. */
  private spatter(t: number): void {
    const { asset, vm } = this;
    if (!asset) return;
    const { drops } = asset;
    const from = t >= CINCH ? CINCH : SLAP;
    const age = t - from;
    drops.visible = age > 0 && age < SPATTER_TIME;
    if (!drops.visible) return;
    const fore = vm.armL.forePivot;
    const strength = from === SLAP ? 1 : 0.65;
    for (let i = 0; i < drops.count; i++) {
      // A fixed scatter: golden-angle directions around the wound, each with its own speed.
      const turn = i * 2.39996;
      const speed = (0.28 + 0.5 * ((i * 0.618) % 1)) * strength;
      _v.set(Math.cos(turn) * 0.024, 0.043, WOUND_STATION + Math.sin(turn) * 0.03);
      _v.multiplyScalar(vm.armL.scale).applyQuaternion(fore.quaternion).add(fore.position);
      _hand
        .set(Math.cos(turn) * speed, speed * 0.7, Math.sin(turn) * speed)
        .applyQuaternion(fore.quaternion);
      _v.addScaledVector(_hand, age);
      _v.y -= 0.5 * GRAVITY * age * age;
      _hand.y -= GRAVITY * age;
      // Stretched along their flight, and gone before they would pop.
      const size =
        (0.0011 + 0.0016 * ((i * 0.377) % 1)) * (1 - smoothstep(0.6, 1, age / SPATTER_TIME));
      const stretch = 1 + _hand.length() * 0.9;
      _q.setFromUnitVectors(UP, _hand.normalize());
      this.scale.set(size, size * stretch, size);
      drops.setMatrixAt(i, this.matrix.compose(_v, _q, this.scale));
    }
    drops.instanceMatrix.needsUpdate = true;
  }

  private showGun(visible: boolean): void {
    const { vm } = this;
    if (vm.active) vm.active.group.visible = visible && !vm.holdingAccessory;
  }

  /** Decide who has the arms this frame. */
  update(dt: number): void {
    if (this.state) {
      const t = this.progress * HEAL_SECONDS;
      const posing = t >= GUN_DOWN;
      this.low = Math.max(this.low, clamp01(t / GUN_DOWN) ** 2);
      if (posing !== this.posing) {
        this.posing = posing;
        this.showGun(!posing);
      }
      return;
    }
    if (this.dropping >= 0) {
      this.dropping += dt;
      // Another accessory needs the hands, or the arms are out of view.
      if (this.dropping >= DROP_TIME || this.vm.heldGrenade.state || this.vm.heldRadio.state)
        this.returnGun();
      return;
    }
    if (this.low > 0) this.low = clamp01(this.low - dt / this.raiseTime);
  }

  /** Lower the gun out of view and back. Only the hold moves, so shots still follow the view. */
  carryGun(): void {
    if (this.low <= 0) return;
    const ease = this.low * this.low * (3 - 2 * this.low);
    const { position } = this.vm.rig;
    position.y -= GUN_DROP * ease;
    position.z += 0.05 * ease;
  }

  /** Hang the arms from the view, with its sway and turn lag but no weapon recoil. */
  placeRig(): void {
    const { rig, sway } = this.vm;
    const fall = this.dropping < 0 ? 0 : DROP * clamp01(this.dropping / DROP_TIME) ** 1.6;
    rig.position.set(
      sway.x * 0.006 + sway.lag.x * 0.3,
      (sway.y + sway.breath * 0.7) * 0.006 + sway.lag.y * 0.25 - fall,
      sway.lag.z * 0.2
    );
    _e.set(
      sway.y * 0.022 + sway.lagRot.x * 0.3 - fall * 0.5,
      sway.x * 0.022 + sway.lagRot.y * 0.3,
      sway.z * 0.02 + sway.lagRot.z * 0.25,
      'XYZ'
    );
    rig.quaternion.setFromEuler(_e);
  }

  /** Pose both arms and everything they handle. */
  solveHands(): void {
    const { armL, armR } = this.vm;
    const t = this.progress * HEAL_SECONDS;
    const left = activePose(LEFT_POSES, t);
    if (this.poseL !== left.pose || armL.pose !== left.pose) {
      armL.setPose(left.pose, left.ease);
      this.poseL = left.pose;
    }
    const right = activePose(RIGHT_POSES, t);
    if (this.poseR !== right.pose || armR.pose !== right.pose) {
      armR.setPose(right.pose, right.ease);
      this.poseR = right.pose;
    }
    this.solve(t);
  }

  /** The left forearm's frame, scaled as the dressing is. */
  private armMatrix(): THREE.Matrix4 {
    const { armL } = this.vm;
    return this.matrix2.compose(
      armL.forePivot.position,
      armL.forePivot.quaternion,
      this.scale.setScalar(armL.scale)
    );
  }

  /** The whole pose is a function of authored time. */
  private solve(t: number): void {
    this.solveLeft(t);
    this.solveRight(t);
  }

  private solveLeft(t: number): void {
    const { armL } = this.vm;
    const pull = TENSION.at(t);
    const slap = ring(t, SLAP);
    const press = ring(t, PRESS);
    // Held breath and pain: a fine tremor that swells with the pull.
    const shake =
      (0.35 + 0.65 * smoothstep(SLAP, SLAP + 0.05, t) * pull) *
      (Math.sin(t * 61) + 0.6 * Math.sin(t * 97 + 1) + 0.5 * Math.sin(t * 143 + 2));
    sample(LEFT_ELBOW, t, _elbow);
    sample(LEFT_AIM, t, _axis).normalize();
    _axis.y += shake * 0.0016 - slap * 0.035 - press * 0.022;
    _axis.z += shake * 0.0011;
    // The arm gives a little towards the strip that hauls on it.
    if (t > SLAP && t < PRESS) _axis.addScaledVector(this.lead(t), 0.034 * pull);
    _axis.normalize();
    _wrist.copy(_axis).multiplyScalar(armL.l2).add(_elbow);
    this.armFrame();
    const roll = LEFT_ROLL.at(t) + slap * 0.09 + shake * 0.004;
    _back.copy(_up).multiplyScalar(Math.cos(roll)).addScaledVector(_near, Math.sin(roll));
    const bend = LEFT_WRIST.at(t) + slap * 0.16 + shake * 0.009;
    _finger.copy(_axis).multiplyScalar(Math.cos(bend)).addScaledVector(_back, -Math.sin(bend));
    _back.multiplyScalar(Math.cos(bend)).addScaledVector(_axis, Math.sin(bend));
    placeArm(armL, _wrist, aimBone(_quat, _finger, _back), _elbow, SHOULDER_L);
  }

  /** Up and towards the eye, square to the forearm. */
  private armFrame(): void {
    _up.copy(UP).addScaledVector(_axis, -_axis.y).normalize();
    _near.crossVectors(_axis, _up);
  }

  /** Rough direction the strip leaves the arm in, before the arm itself is solved. */
  private lead(t: number): THREE.Vector3 {
    const turn = LEFT_ROLL.at(t) - FEED.at(t) * BANDAGE_TURNS * TAU;
    // Quarter of a turn ahead of the contact.
    return _v.set(0, -Math.sin(turn), Math.cos(turn)).multiplyScalar(-1);
  }

  private solveRight(t: number): void {
    const { armL, armR } = this.vm;
    const { asset } = this;
    if (!asset) return;
    const fore = armL.forePivot;
    const { scale } = armL;
    const ride = RIGHT_RIDE.at(t);

    // The strip, in the arm's space: from the last laid row along its tangent to the roll.
    const feed = FEED.at(t);
    const row = feed * BANDAGE_SEGMENTS;
    const fit = 1 + LOOSE_FIT * LOOSE.at(t);
    asset.ribbon.contact(row, _end);
    _end.x *= fit;
    _end.y *= fit;
    const contact = Math.atan2(_end.y, _end.x);
    _outward.set(Math.cos(contact), Math.sin(contact), 0);
    const reach = REACH.at(t);
    _end.x -= _outward.y * reach;
    _end.y += _outward.x * reach;
    _end.z -= HAUL.at(t);
    const thickness = Math.sqrt(lerp(BANDAGE_ROLL_RADIUS ** 2, CORE_RADIUS ** 2, feed));
    this.roll.copy(_end).addScaledVector(_outward, thickness);
    _radial.set(this.roll.x, this.roll.y, 0).normalize().applyQuaternion(fore.quaternion);
    this.roll.multiplyScalar(scale).applyQuaternion(fore.quaternion).add(fore.position);

    // The hand holding it, seen along the arm: which side it is on decides how far it turns.
    _axis.set(0, 0, -1).applyQuaternion(fore.quaternion);
    this.armFrame();
    const orbit = Math.atan2(-_radial.dot(_near), _radial.dot(_up)) / TAU;
    const turn = Math.PI / 2 + PRONATE * PRONATION.at(orbit < 0 ? orbit + 1 : orbit);
    _back.copy(_up).multiplyScalar(Math.cos(turn)).addScaledVector(_near, -Math.sin(turn));
    _finger.copy(_axis).multiplyScalar(-Math.cos(SLANT)).addScaledVector(_radial, -Math.sin(SLANT));
    aimBone(_ride, _finger, _back);
    _hand
      .set(GRIP.x, GRIP.y - thickness, GRIP.z)
      .applyQuaternion(_ride)
      .negate()
      .add(this.roll);

    sample(RIGHT_FINGERS, t, _finger);
    sample(RIGHT_BACK, t, _back);
    aimBone(_quat, _finger, _back).slerp(_ride, ride);
    sample(RIGHT_HAND, t, _v).lerp(_hand, ride);
    if (t < SLAP)
      this.roll
        .set(GRIP.x, GRIP.y - thickness, GRIP.z)
        .applyQuaternion(_quat)
        .add(_v);
    _hand.copy(_v);

    // The elbow trails the hand; the forearm keeps its length.
    _elbow.copy(RIGHT_ELBOW).addScaledVector(_v.sub(RIGHT_ELBOW), ELBOW_FOLLOW);
    _elbow.addScaledVector(_radial, ELBOW_SWING * ride);
    _elbow.y += _hand.y * 0.35 * (1 - ride) - 0.02;
    _elbow.sub(_hand).setLength(armR.l2).add(_hand);
    placeArm(armR, _hand, _quat, _elbow, SHOULDER_R);
    this.placeParts(t, ride, contact, thickness, reach, fit);
  }

  private placeParts(
    t: number,
    ride: number,
    contact: number,
    thickness: number,
    reach: number,
    fit: number
  ): void {
    const { asset, vm } = this;
    if (!asset) return;
    const fore = vm.armL.forePivot;
    const { hand } = vm.armR;
    const feed = FEED.at(t);
    const { roll, body, clip, pad, pouch, ribbon, wrap, wound } = asset;

    roll.visible = true;
    roll.position.copy(this.roll);
    roll.quaternion.copy(hand.quaternion).multiply(AXLE_ALONG_HAND);
    _q.copy(fore.quaternion).multiply(AXLE_ALONG_ARM);
    roll.quaternion.slerp(_q, t < SLAP ? ride : 1);
    // It rolls over the arm like a wheel, so it turns with the lap and with the cloth it gives up.
    const spin = -(contact + (feed * 0.6) / BANDAGE_ROLL_RADIUS);
    body.rotation.x = spin;
    body.scale.set(1, thickness / BANDAGE_ROLL_RADIUS, thickness / BANDAGE_ROLL_RADIUS);
    body.visible = t < PRESS;
    // The closure bar is the core; it settles flat, hooks down, on the last lap.
    const seat = smoothstep(PRESS - 0.16, PRESS, t);
    const flat = Math.PI / 2 - contact;
    clip.rotation.set(seat ? flat : spin, 0, ribbon.slope * seat);
    clip.position
      .set(0, Math.cos(clip.rotation.x), Math.sin(clip.rotation.x))
      .multiplyScalar(lerp(-0.002, -thickness - 0.0006, seat));
    clip.visible = t > RIP;

    // The pad rides in the hand until it lands, exactly where it then stays.
    pad.visible = t > RIP + 0.03 && t < PRESS;
    if (t < SLAP) {
      this.matrix
        .compose(hand.position, hand.quaternion, _v.set(1, 1, 1))
        .multiply(this.padGrip)
        .decompose(pad.position, pad.quaternion, pad.scale);
    } else {
      this.armMatrix().decompose(pad.position, pad.quaternion, pad.scale);
    }

    // The teeth keep the pouch for a moment, then it tumbles away.
    const loose = Math.max(0, t - RIP - 0.06);
    pouch.visible = loose < 0.7;
    if (t < RIP) {
      pouch.position.copy(roll.position);
      pouch.quaternion.copy(roll.quaternion);
    } else {
      pouch.position.copy(this.pouchAt);
      pouch.position.x -= 0.34 * loose;
      pouch.position.y += 0.75 * loose - 0.5 * GRAVITY * loose * loose;
      pouch.position.z -= 0.42 * loose;
      _e.set(loose * 7, loose * -4.5, loose * 11, 'XYZ');
      pouch.quaternion.setFromEuler(_e).multiply(this.pouchTurn);
    }

    this.spatter(t);
    wound.visible = t < PRESS;
    asset.bleed.value = BLEED.at(t);
    asset.soak.value = SOAK.at(t);
    asset.reveal(Math.floor(feed * BANDAGE_SEGMENTS));
    wrap.scale.set(fit, fit, 1);
    ribbon.mesh.visible = feed > 0 && t < PRESS;
    if (!ribbon.mesh.visible) return;
    const tension = TENSION.at(t);
    _sag
      .set(0, -1, 0)
      .applyQuaternion(_q.copy(fore.quaternion).invert())
      .multiplyScalar(reach * 0.14 * (1 - tension));
    ribbon.stretch(
      Math.min(BANDAGE_SEGMENTS, Math.floor(feed * BANDAGE_SEGMENTS)),
      _end,
      _outward,
      _sag,
      tension,
      t
    );
  }
}
