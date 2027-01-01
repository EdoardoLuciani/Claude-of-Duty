/** Soldier animation, solved from the ground up without allocating: boots first (see Footwork),
 * then the pelvis they can carry, the torso, the rifle, and the arms that hold it.
 *
 * Everything is posed in the body's own space as turns away from the bind pose: a joint's turn is
 * the same rotation for bone, flesh and rifle alike, whatever its local axes. Bones are written
 * once, at the end.
 */

import * as THREE from 'three';

import { clamp, damp, lerp, smoothstep, Spring, TAU, wrapAngle } from '../core/math.ts';
import { Footwork } from './footwork.ts';
import type { FloorHit, FloorProbe } from './footwork.ts';
import type { LadderDirection, LadderPhase } from './ladder.ts';
import * as Pose from './poses.ts';
import { BORE_DIR, BORE_ORIGIN, GRIP_L, Rig } from './rig.ts';
import type { SoldierWeapon } from './soldier.ts';

const { sin, cos, min, max, abs, hypot, atan2, sqrt } = Math;

/** Furthest the torso and rifle turn off the body, and the head off the torso. */
const AIM_YAW = 1.25;
const AIM_PITCH = 0.95;
const LOOK_YAW = 1.15;
/** Last stretch of a limb's reach, eased into. */
const SOFT_REACH = 0.02;
/** Share of a duck he still takes with the rifle up: it has to clear what he shoots over. */
const RAISED_DUCK = 0.3;
/** Muzzle of a shouldered rifle, standing and on one knee, about the body's feet. */
const PLANNED_MUZZLE = { side: -0.12, height: 1.41, crouched: 1.02, reach: 0.71 };

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _bend = new THREE.Vector3();
const _normal = new THREE.Vector3();
const _joint = new THREE.Vector3();
const _pole = new THREE.Vector3();
const _hand = new THREE.Vector3();
const _pivot = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _down = new THREE.Vector3(0, -1, 0);
const _euler = new THREE.Euler();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _gun = new THREE.Quaternion();
const _tilt = new THREE.Quaternion();
const _basis = new THREE.Matrix4();
const _foot: Pose.PosedFoot = { x: 0, y: 0, z: 0, pitch: 0 };
const _reload = { mag: 0, pouch: 0, bolt: 0, pull: 0, rack: 0 };
const _ledge: FloorHit = { y: 0, nx: 0, ny: 1, nz: 0 };

/** Turn left by `yaw`, then pitch down, then roll right. */
const turn = (out: THREE.Quaternion, yaw: number, pitch: number, roll: number): THREE.Quaternion =>
  out.setFromEuler(_euler.set(pitch, yaw, roll, 'YXZ'));
/** Yaw of a target, mirrored to the front when it is behind: turning the short way round to it
 * would drag the rifle through the body. One straight to the side stays put, so crossing over is
 * smooth. */
const frontYaw = (to: THREE.Vector3): number => atan2(to.x, abs(to.z));
/** Pitch down to a target from `height`. */
const downPitch = (to: THREE.Vector3, height: number): number =>
  atan2(height - to.y, hypot(to.x, to.z));
/** Advance a one-shot's clock, which goes inactive past `end`. */
const tick = (t: number, end: number, dt: number): number => (t < 0 || t + dt > end ? -1 : t + dt);

/** Rotation whose Y axis runs along `dir` and whose X axis is `normal`, both unit and square. */
function limbFrame(
  dir: THREE.Vector3,
  normal: THREE.Vector3,
  out: THREE.Quaternion
): THREE.Quaternion {
  _basis.makeBasis(normal, dir, _v2.crossVectors(normal, dir));
  return out.setFromRotationMatrix(_basis);
}

/** An arm or a leg: two bones that bend in one plane. */
interface Limb {
  upper: number;
  lower: number;
  end: number;
  upperLength: number;
  lowerLength: number;
  /** Inverse bind frames, so a new frame gives each bone's turn. */
  upperBind: THREE.Quaternion;
  lowerBind: THREE.Quaternion;
  /** Bind direction of an arm's upper bone, which takes only half of a twist: sleeves wring
   * before shoulders do. A thigh has none and turns with its knee. */
  swing: THREE.Vector3 | null;
}
function makeLimb(rig: Rig, ...names: [upper: string, lower: string, end: string]): Limb {
  const [upper, lower, end] = names.map((name): number => rig.index(name));
  const [a, b, c] = [upper, lower, end].map((i): THREE.Vector3 => rig.bindPos[i]);
  const first = b.clone().sub(a),
    second = c.clone().sub(b);
  const upperLength = first.length(),
    lowerLength = second.length();
  const normal = new THREE.Vector3().crossVectors(second, first).normalize();
  const frame = (dir: THREE.Vector3): THREE.Quaternion =>
    limbFrame(dir.normalize(), normal, new THREE.Quaternion()).invert();
  return {
    upper,
    lower,
    end,
    upperLength,
    lowerLength,
    upperBind: frame(first),
    lowerBind: frame(second),
    swing: names[0].startsWith('UpperArm') ? first : null,
  };
}

interface AnimatorState {
  crouch: boolean;
  /** Badly wounded: hunched, favouring one leg. */
  hurt: boolean;
  aimTarget: THREE.Vector3 | null;
  /** Null lets his eyes wander. */
  lookTarget: THREE.Vector3 | null;
  /** 0 carries the rifle low, 1 has it shouldered and on target. */
  aimWeight: number;
  suppress: number;
}
interface AnimatorOptions {
  weapon?: SoldierWeapon;
  probe?: FloorProbe;
  scale?: number;
  /** Sets soldiers out of step with each other. */
  seed?: number;
}

export class Animator {
  probe: FloorProbe | undefined;
  readonly scale: number;
  readonly footwork: Footwork;
  readonly state: AnimatorState = {
    crouch: false,
    hurt: false,
    aimTarget: null,
    lookTarget: null,
    aimWeight: 1,
    suppress: 0,
  };
  climbing = false;
  private onLadder = false;
  /** Progress through a climbing cycle, from 0 to 1. */
  private climbCycle = 0;
  // One-shots run from 0 for their duration; negative is inactive.
  reloadT = -1;
  private reloadTime = 2.4;
  vaultT = -1;
  private vaultTime = 0.85;
  throwT = -1;

  /** Actual muzzle, bore and ejection port, for shots and FX. */
  readonly muzzleWorld = new THREE.Vector3();
  readonly muzzleDir = new THREE.Vector3(0, 0, 1);
  readonly ejectWorld = new THREE.Vector3();
  /** Where the muzzle is, or will be once the rifle is up: lanes are planned here. */
  readonly muzzlePlanned = new THREE.Vector3();

  // Smoothed state.
  private clock: number;
  private lungs = 0;
  private readonly raise = new Spring(4, 1);
  private readonly lower = new Spring(2.1, 0.78);
  private readonly duck = new Spring(3.4, 0.6);
  private travel = 0;
  private run = 0;
  private hurt = 0;
  private climb = 0;
  /** How hard he is ducking from fire, never quite still. */
  private ducked = 0;
  /** How far the trailing boot of a kneel is up on its toes. */
  private heel = 0;
  private lookYaw = 0;
  private lookPitch = 0;
  private aimYaw = 0;
  private aimPitch = 0;
  /** Direction of the target, and what is left of the swing from the last one. */
  private onYaw = 0;
  private onPitch = 0;
  private swingYaw = 0;
  private swingPitch = 0;
  /** Lowering that keeps both planted boots in reach. */
  private dip = 0;
  /** Weight shifted over the boot that stands while the other corrects his stance. */
  private shift = 0;
  /** Top of what he is vaulting, above his feet as he leaves the ground. */
  private ledge = 0;
  /** Where his palm goes on it, in the world. */
  private readonly palm = new THREE.Vector3();
  private floor = 0;
  private started = false;
  private airborne = false;

  // The trunk leans with its own inertia, and arms and rifle hang off it with theirs.
  private readonly surge = new Spring(1.9, 0.5);
  private readonly veer = new Spring(1.9, 0.7);
  /** How far his hips sink to brake or to push off. */
  private readonly effort = new Spring(2.5, 0.8);
  private readonly heft = new Spring(2.3, 0.45);
  private readonly swivel = new Spring(2, 0.55);
  private spun = 0;

  // Reactions are springs, so hits and shots stack and settle.
  private readonly recoil = new Spring(6.5, 0.5);
  private readonly pitch = new Spring(1.5, 0.5);
  private readonly roll = new Spring(1.6, 0.5);
  private readonly twist = new Spring(1.6, 0.5);
  private readonly nod = new Spring(2.1, 0.45);
  private readonly sink = new Spring(1.7, 0.6);
  private readonly knock = new Spring(1.5, 0.55);
  private readonly rise = new Spring(1.6, 0.8);
  private readonly shoveX = new Spring(1.6, 0.6);
  private readonly shoveZ = new Spring(1.6, 0.6);
  private readonly buckle = new Spring(1.5, 0.6);
  private readonly springs = [
    this.recoil,
    this.pitch,
    this.roll,
    this.twist,
    this.nod,
    this.sink,
    this.knock,
    this.rise,
    this.shoveX,
    this.shoveZ,
    this.buckle,
  ];

  /** Turn of each joint away from its bind pose, and its position, in the body's space. */
  private readonly turns: THREE.Quaternion[];
  private readonly joints: THREE.Vector3[];
  private readonly parentBind: THREE.Quaternion[];
  private readonly carry: Pose.Carry = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0 };
  private readonly root = new THREE.Vector3();
  private yaw = 0;
  private readonly ankles = [new THREE.Vector3(), new THREE.Vector3()] as const;
  private readonly pitches = [0, 0];

  private readonly hips: number;
  private readonly spine: readonly [number, number, number];
  private readonly neck: number;
  private readonly head: number;
  private readonly clavicles: readonly [number, number];
  private readonly toes: readonly [number, number];
  private readonly arms: readonly [Limb, Limb];
  private readonly legs: readonly [Limb, Limb];
  private readonly fingers: readonly [number, number];
  /** Undoes the bind pose's bore direction. */
  private readonly boreBind: THREE.Quaternion;
  // Rifle points from the firing hand, in bind space.
  private readonly muzzle: THREE.Vector3;
  private readonly foregrip: THREE.Vector3;
  private readonly magazine: THREE.Vector3;
  private readonly ejection: THREE.Vector3;
  private readonly butt: THREE.Vector3;

  /**
   * @param rig    the shared Rig
   * @param bones  this instance's THREE.Bone array (same order as the rig)
   */
  constructor(
    readonly rig: Rig,
    readonly bones: THREE.Bone[],
    { weapon, probe, scale = 1, seed = 0 }: AnimatorOptions = {}
  ) {
    this.probe = probe;
    this.scale = scale;
    this.clock = (seed * 2.618) % 20;
    this.footwork = new Footwork((): FloorProbe | undefined => this.probe, scale);

    this.turns = rig.names.map((): THREE.Quaternion => new THREE.Quaternion());
    this.joints = rig.bindPos.map((p): THREE.Vector3 => p.clone());
    this.parentBind = rig.parent.map((p): THREE.Quaternion =>
      p < 0 ? new THREE.Quaternion() : rig.bindQuat[p].clone().invert()
    );
    this.hips = rig.index('Hips');
    this.spine = [rig.index('Spine'), rig.index('Spine1'), rig.index('Spine2')];
    this.neck = rig.index('Neck');
    this.head = rig.index('Head');
    this.clavicles = [rig.index('ClavicleR'), rig.index('ClavicleL')];
    this.toes = [rig.index('ToeR'), rig.index('ToeL')];
    this.fingers = [rig.index('FingersR'), rig.index('FingersL')];
    this.arms = [
      makeLimb(rig, 'UpperArmR', 'ForearmR', 'HandR'),
      makeLimb(rig, 'UpperArmL', 'ForearmL', 'HandL'),
    ];
    this.legs = [
      makeLimb(rig, 'UpLegR', 'LegR', 'FootR'),
      makeLimb(rig, 'UpLegL', 'LegL', 'FootL'),
    ];

    const [x, y, z] = BORE_DIR;
    this.boreBind = turn(new THREE.Quaternion(), atan2(x, z), -Math.asin(y), 0).invert();
    const hand = rig.bindPos[this.arms[0].end];
    const fromHand = (p: readonly [number, number, number]): THREE.Vector3 =>
      new THREE.Vector3(...p).sub(hand);
    this.butt = fromHand(BORE_ORIGIN);
    this.muzzle = fromHand(weapon?.muzzle ?? [-0.067, 1.327, 0.63]);
    this.foregrip = fromHand(weapon?.foregrip ?? GRIP_L);
    this.magazine = fromHand(weapon?.magBottom ?? [-0.105, 1.11, 0.297]);
    this.ejection = fromHand(weapon?.ejection ?? [-0.133, 1.372, 0.243]);
  }

  setState(s: Partial<AnimatorState>): void {
    Object.assign(this.state, s);
  }

  /** `travel` is the motor's cumulative vertical metres, never elapsed time, so a blocked climb
   * holds its pose. Getting on and off the ladder is ordinary walking. */
  setClimb(active: boolean, travel: number, direction: LadderDirection, phase: LadderPhase): void {
    this.climbing = active;
    this.onLadder = active && phase === 'shaft';
    this.climbCycle = Pose.climbPhase(direction === 'up' ? travel : -travel);
    if (active) {
      this.reloadT = this.vaultT = this.throwT = -1;
      for (const spring of this.springs) spring.reset();
    }
  }

  fire(strength = 1): void {
    if (this.climbing) return;
    this.recoil.impulse(62 * strength);
    this.rise.impulse(0.6 * strength);
  }

  /** Flinch from a round that hit `region` travelling along `x`, `z` in the body's space. */
  hit(region: string, x: number, z: number, strength = 1): void {
    if (this.climbing) return;
    const side = region.endsWith('R') ? -1 : 1;
    this.shoveX.impulse(0.9 * x * strength);
    this.shoveZ.impulse(0.9 * z * strength);
    const { brace } = this.footwork;
    brace.x = clamp(brace.x + 0.13 * x * strength, -0.2, 0.2);
    brace.z = clamp(brace.z + 0.13 * z * strength, -0.2, 0.2);
    if (region === 'head') {
      this.nod.impulse(13 * z * strength);
      this.pitch.impulse(6.5 * z * strength);
      this.roll.impulse(-7 * x * strength);
      this.sink.impulse(2.5 * strength);
      this.knock.impulse(-3 * strength);
    } else if (region.startsWith('leg')) {
      this.sink.impulse(6.5 * strength);
      this.buckle.impulse(5.5 * side * strength);
      this.pitch.impulse(6 * strength);
      this.nod.impulse(4 * strength);
      this.knock.impulse(6.5 * strength);
    } else {
      const arm = region.startsWith('arm');
      this.pitch.impulse((arm ? 4 : 8.5) * z * strength);
      this.roll.impulse(-5 * x * strength);
      // A hit beside the spine spins him about it.
      this.twist.impulse(side * (arm ? 7 : 4) * z * strength);
      this.nod.impulse(-5 * z * strength);
      this.sink.impulse(2.5 * strength);
      this.knock.impulse((arm ? 7.5 : 5) * strength);
    }
  }

  reload(duration = 2.4): void {
    if (this.climbing) return;
    this.reloadT = 0;
    this.reloadTime = duration;
  }
  get reloading(): boolean {
    return this.reloadT >= 0;
  }

  vault(duration = 0.85): void {
    if (this.climbing) return;
    this.vaultT = 0;
    this.throwT = -1;
    this.vaultTime = duration;
    this.ledge = 0;
  }
  get vaulting(): boolean {
    return this.vaultT >= 0;
  }

  throwGrenade(): void {
    if (!this.climbing && !this.vaulting) this.throwT = 0;
  }
  get throwing(): boolean {
    return this.throwT >= 0;
  }

  get footfall(): boolean {
    return this.footwork.footfall;
  }

  update(dt: number): void {
    this.locate();
    this.advance(dt);
    const vault = this.vaultT < 0 ? 0 : this.vaultT / this.vaultTime,
      reload = this.reloadT < 0 ? 0 : this.reloadT / this.reloadTime,
      toss = this.throwT < 0 ? 0 : this.throwT / Pose.THROW_TIME;
    this.boots(dt, vault, toss);
    this.torso(reload, toss, vault);
    this.rifle(reload, toss, vault);
    this.write();
    this.reloadT = tick(this.reloadT, this.reloadTime, dt);
    this.vaultT = tick(this.vaultT, this.vaultTime, dt);
    this.throwT = tick(this.throwT, Pose.THROW_TIME, dt);
  }

  /** A new soldier starts in his state rather than easing into it. */
  private ease(from: number, to: number, rate: number, dt: number): number {
    return this.started ? damp(from, to, rate, dt) : to;
  }

  /** Deeper in a fight than at ease. */
  private get breath(): number {
    return sin(this.lungs) * (1 - this.climb) * (1 + 0.5 * this.aim);
  }
  /** How far the rifle is up, and how far he is down. */
  private get aim(): number {
    return this.raise.value;
  }
  /** The rifle is up and on its target, or as near as he can turn it. */
  get shouldered(): boolean {
    return this.raise.value > 0.9;
  }
  private get crouched(): number {
    return this.lower.value;
  }
  /** The stride's swing, led by the right leg, and his weight over the leg that stands: the right at
   * 1, the left at -1. */
  private get swing(): number {
    return cos(TAU * this.footwork.phase) * this.travel;
  }
  private get over(): number {
    const { phase, gait } = this.footwork;
    return cos(TAU * (phase - gait.duty / 2)) * this.travel;
  }
  /** Lean of a climb toward the leg that stands. */
  private get sway(): number {
    return Pose.climbSway(this.climbCycle) * this.climb;
  }

  private locate(): void {
    const body = this.bones[0].parent;
    if (!body) return;
    const m = body.matrixWorld.elements;
    this.root.set(m[12], m[13], m[14]);
    this.yaw = atan2(m[8], m[10]);
  }

  /** Ease every weight toward the state the soldier is in. */
  private advance(dt: number): void {
    const st = this.state,
      { footwork } = this;
    const { onLadder } = this;
    this.clock += dt;
    this.lungs += dt * (1.5 + 1.1 * this.aim + 2 * this.duck.value);
    if (this.airborne && !this.vaulting) {
      // Landing from a vault, the knees and trunk take the drop.
      this.sink.impulse(4.5);
      this.pitch.impulse(2.2);
    }
    this.airborne = this.vaulting;
    const aim = this.climbing || this.vaulting ? 0 : st.aimWeight,
      crouch = st.crouch && !this.climbing ? 1 : 0,
      duck = this.climbing
        ? 0
        : min(1, st.suppress) * lerp(1, RAISED_DUCK, smoothstep(0.6, 1, aim));
    if (!this.started) {
      this.raise.reset(aim);
      this.lower.reset(crouch);
      this.duck.reset(duck);
    }
    this.raise.step(dt, aim);
    // He lands on his knee with a cushion, but rises without a bounce.
    this.lower.freq = crouch ? 1.9 : 2.1;
    this.lower.damping = crouch ? 0.78 : 1;
    this.lower.step(dt, crouch);
    this.duck.step(dt, duck);
    this.ducked = this.duck.value * (1 + 0.16 * sin(this.clock * 9.1) * sin(this.clock * 3.7));
    this.travel = this.ease(this.travel, footwork.moving ? 1 : 0, 11, dt);
    this.run = this.ease(this.run, smoothstep(2.8, 3.9, footwork.speed), 8, dt);
    this.hurt = this.ease(this.hurt, st.hurt ? 1 : 0, 3, dt);
    footwork.limp = this.hurt;
    this.climb = this.ease(this.climb, onLadder ? 1 : 0, 14, dt);
    const { swing } = footwork.right;
    const kneeling =
      st.crouch && !footwork.moving && this.crouched > 0.25 && (swing < 0 || swing > 0.5);
    this.heel = this.ease(this.heel, kneeling ? 1 : 0, 12, dt);
    for (const spring of this.springs) if (spring.value || spring.velocity) spring.step(dt, 0);

    // Eyes settle on a contact, or wander over the ground ahead.
    const scan = sin(this.clock * 1.1) + 0.6 * sin(this.clock * 0.47 + 2);
    let yaw = 0.62 * Math.tanh(2.2 * scan),
      pitch = 0.05 + 0.05 * sin(this.clock * 0.31);
    if (onLadder) {
      yaw = 0;
      pitch = -0.2;
    } else if (st.lookTarget) {
      this.toBody(st.lookTarget, _v);
      yaw = frontYaw(_v);
      pitch = downPitch(_v, 1.6);
    } else yaw *= 1 - 0.6 * this.travel;
    this.lookYaw = this.ease(this.lookYaw, yaw, st.lookTarget ? 10 : 5, dt);
    this.lookPitch = this.ease(this.lookPitch, clamp(pitch, -0.7, 0.7), 10, dt);
    if (st.aimTarget) {
      this.toBody(st.aimTarget, _v);
      const onYaw = clamp(frontYaw(_v), -AIM_YAW, AIM_YAW),
        onPitch = clamp(downPitch(_v, 1.4), -AIM_PITCH, AIM_PITCH);
      // He tracks a target exactly, but swings across to a new one.
      if (this.started && hypot(onYaw - this.onYaw, onPitch - this.onPitch) > 9 * dt) {
        this.swingYaw += this.onYaw - onYaw;
        this.swingPitch += this.onPitch - onPitch;
      }
      this.onYaw = onYaw;
      this.onPitch = onPitch;
    } else this.onYaw = this.onPitch = 0;
    this.swingYaw = damp(this.swingYaw, 0, 13, dt);
    this.swingPitch = damp(this.swingPitch, 0, 13, dt);
    this.aimYaw = this.onYaw + this.swingYaw;
    this.aimPitch = this.onPitch + this.swingPitch;

    // Feet lead: they step to the new stance while the weight is still on its way.
    Pose.setStance(footwork.feet, aim, crouch, this.duck.target);

    const spin = this.started ? wrapAngle(this.yaw - this.spun) : 0;
    this.spun = this.yaw;
    this.swivel.value -= spin;
    this.swivel.step(dt, 0);

    const { velocity, acceleration } = footwork;
    _v.copy(acceleration).applyAxisAngle(_up, -this.yaw);
    _v2.copy(velocity).applyAxisAngle(_up, -this.yaw);
    this.surge.step(dt, clamp(0.022 * _v.z, -0.26, 0.2));
    const across = 0.065 * _v2.x * (1 - 0.7 * this.run);
    this.veer.step(dt, -clamp(0.022 * _v.x + across, -0.28, 0.28));
    this.effort.step(dt, min(0.09, 0.006 * hypot(acceleration.x, acceleration.z)));
    this.started = true;
  }

  /** Solve where the boots are, then the pelvis and legs they carry. */
  private boots(dt: number, vault: number, toss: number): void {
    const { footwork, root, scale, travel, crouched, onLadder, climbCycle } = this;
    // Steps and kerbs move the controller at once; the body follows over a stride.
    const lag = this.floor - root.y;
    this.floor =
      abs(lag) > 0.45 || this.vaulting || onLadder ? root.y : damp(this.floor, root.y, 13, dt);
    if (onLadder) footwork.reset();
    else footwork.update(dt, root, this.yaw, crouched, this.aim);

    const { gait, phase, along, heading } = footwork;
    // Pelvis: lowest as weight comes onto a leg, over the boot that holds it.
    const low = gait.duty / 2 - 0.25 * smoothstep(0.42, 0.6, gait.duty);
    const bob = -gait.bob * cos(2 * TAU * (phase - low)) * travel;
    const { over, sway } = this;
    const [right, left] = footwork.feet;
    const stepping = (left.swing >= 0 ? 1 : 0) - (right.swing >= 0 ? 1 : 0);
    this.shift = damp(this.shift, stepping * (1 - travel), 9, dt);
    const kneel = crouched * (1 - travel);
    const idle = max(0.75, (1 - this.aim) * (1 - crouched)) * (1 - travel) * (1 - this.climb);
    const shift = sin(this.clock * 0.9) * idle;
    const favour = this.hurt * travel;
    const wind = Pose.throwShift(toss);
    const stand = lerp(lerp(0.014, 0.05, this.aim), Pose.KNEEL.drop, crouched);
    const hurdle = Pose.envelope(vault, 0.2, 0.25);
    const drop =
      lerp(stand, gait.drop, travel) +
      this.ducked * lerp(0.36, 0.06, crouched) +
      0.12 * abs(this.turned) +
      0.016 * this.breath +
      0.07 * max(0, footwork.slope) * travel +
      0.04 * this.hurt +
      // Down onto the hurt leg, and up off it.
      0.055 * favour * -over +
      0.025 * abs(this.shift) +
      0.5 * abs(wind) +
      max(0, this.effort.value) +
      this.sink.value * 0.5 -
      0.1 * hurdle;
    const pelvis = this.joints[this.hips];
    pelvis.copy(this.rig.bindPos[this.hips]);
    pelvis.x +=
      -(gait.sway + 0.03 * favour) * over + 0.035 * shift - 0.045 * this.shift + this.shoveX.value;
    pelvis.y += (this.floor - root.y) / scale + bob - drop;
    pelvis.z += wind + this.shoveZ.value - 0.05 * kneel - 0.05 * this.ducked;
    pelvis.lerp(_v.set(0.05 * sway, 0.97, 0.06), this.climb);
    turn(
      this.turns[this.hips],
      heading * (1 - this.climb) + 0.6 * Pose.throwTwist(toss) + gait.twist * along * this.swing,
      this.lean() * 0.4 + 0.12 * kneel,
      // The hip drops on the side that swings, but hikes up a stair.
      (-0.075 + 0.18 * max(0, footwork.slope)) * over -
        0.05 * shift +
        0.05 * this.shift -
        0.1 * sway +
        this.roll.value * 0.3 -
        this.buckle.value * 0.6
    );

    const posed = Pose.envelope(vault, 0.3, 0.2),
      placed = 1 - max(this.climb, posed);
    // Boots, in the body's space.
    for (let i = 0; i < 2; i++) {
      const foot = footwork.feet[i],
        ankle = this.ankles[i];
      // The trailing boot of a kneeling man is up on its toes.
      let pitch = i === 0 ? lerp(foot.pitch, Pose.KNEEL.heel, this.heel) : foot.pitch;
      // Driving over the front foot rolls the back one up, as does a hurt leg giving way.
      if (i === 0) pitch += 5 * max(0, wind) * (1 - this.heel);
      if (foot.swing < 0) pitch += max(0, foot.side * this.buckle.value);
      this.pitches[i] = pitch;
      foot.ankle(pitch, scale, _v);
      this.toBody(_v, ankle);
      if (this.vaulting) this.poseFoot(i, posed, Pose.vaultFoot, vault);
      if (this.climb > 0.001) this.poseFoot(i, this.climb, Pose.climbFoot, climbCycle);
    }

    let dip = 0;
    for (let i = 0; i < 2; i++) {
      const hip = this.place(this.legs[i].upper),
        ankle = this.ankles[i],
        { swing } = footwork.feet[i];
      const across = min(0.8, hypot(hip.x - ankle.x, hip.z - ankle.z));
      const reach = this.legs[i].upperLength + this.legs[i].lowerLength - SOFT_REACH;
      const weight = swing < 0 ? 1 : smoothstep(0.55, 1, swing);
      dip = max(dip, weight * (hip.y - ankle.y - sqrt(reach * reach - across * across)));
    }
    this.dip = damp(this.dip, min(0.36, dip), dip > this.dip ? 45 : 10, dt);
    pelvis.y -= this.dip * (1 - this.climb);
    if (!this.heft.value) this.heft.reset(pelvis.y);
    this.heft.step(dt, pelvis.y);

    for (let i = 0; i < 2; i++) {
      const leg = this.legs[i],
        foot = footwork.feet[i],
        side = foot.side;
      const facing = heading + clamp(wrapAngle(foot.yaw - this.yaw - heading), -0.9, 0.9);
      const toe = facing * placed;
      const hip = this.place(leg.upper);
      const knee =
        lerp(heading * placed, toe, 0.5) + side * (lerp(0.1, 0.22, crouched) + 0.35 * this.climb);
      // The knee's forward swings with the leg, or it would flip as the leg passes it.
      _tilt.setFromUnitVectors(_down, _v.subVectors(this.ankles[i], hip).normalize());
      this.solve(leg, this.ankles[i], _pole.set(sin(knee), 0, cos(knee)).applyQuaternion(_tilt));
      const pitch = this.pitches[i];
      turn(this.turns[leg.end], toe, pitch, 0);
      // Toes stay on the ground while the heel rises, and trail once it leaves.
      const trail =
        foot.swing < 0
          ? 0.1
          : lerp(0.1, 0.7, smoothstep(0, 0.4, foot.swing) * smoothstep(1, 0.7, foot.swing));
      turn(this.turns[this.toes[i]], toe, pitch > 0 ? pitch * trail : pitch, 0);
      if (foot.normal.y < 0.999 && placed === 1) {
        _v.copy(foot.normal).applyAxisAngle(_up, -this.yaw);
        _tilt.setFromUnitVectors(_up, _v);
        this.turns[leg.end].premultiply(_tilt);
        this.turns[this.toes[i]].premultiply(_tilt);
      }
      this.place(this.toes[i]);
    }
  }

  /** Blend a boot toward a whole-body move's own path. */
  private poseFoot(
    i: number,
    weight: number,
    path: (foot: Pose.PosedFoot, left: boolean, t: number) => void,
    t: number
  ): void {
    path(_foot, i === 1, t);
    const ankle = this.rig.bindPos[this.legs[i].end];
    this.ankles[i].lerp(_v.set(_foot.x, ankle.y + _foot.y, _foot.z), weight);
    this.pitches[i] = lerp(this.pitches[i], _foot.pitch, weight);
  }

  /** Forward lean of the trunk, before aiming up or down. */
  private lean(): number {
    const { footwork, travel, crouched } = this;
    const { along, slope } = footwork;
    return (
      travel *
        (footwork.gait.lean * lerp(0.35, 1, max(0, along)) +
          0.14 * max(0, -along) +
          (slope > 0 ? 0.5 : -0.22) * slope) +
      // Getting down or up, the chest goes over the front knee.
      0.045 * (1 - travel) * abs(this.lower.velocity) +
      crouched * (1 - travel) * lerp(0.42, 0.22, this.aim) +
      0.17 * this.aim * (1 - crouched) +
      0.62 * this.ducked +
      0.3 * this.hurt +
      this.surge.value +
      0.12 * this.climb
    );
  }

  /** How far the shoulders trail a turn of the body. */
  private get turned(): number {
    return clamp(this.swivel.value, -0.4, 0.4);
  }

  /** Rifle and shoulders trail the body's rise and fall: positive while they have yet to come down. */
  private get lag(): number {
    return clamp(this.heft.value - this.joints[this.hips].y, -0.06, 0.06) * (1 - this.climb);
  }

  private torso(reload: number, toss: number, vault: number): void {
    const { footwork, aim, travel, turns } = this;
    const { gait, along, heading, slope } = footwork;
    const { breath, over, sway } = this;
    const stride = gait.twist * along * this.swing;
    const working = Pose.envelope(reload, 0.1, 0.12);
    // Over the obstacle the chest goes down to the planted hand, then comes up for the landing.
    const plunge = Pose.envelope(vault / 0.75, 0.3, 0.55);
    const chest = this.spine[2];
    turn(
      turns[chest],
      aim * (this.aimYaw * 0.8 - 0.16) +
        // Off the sights the shoulders follow the hips, less the stride's own swing.
        (1 - aim) * (heading * lerp(0.6, 0.9, this.run) + this.lookYaw * 0.26) -
        lerp(1.5, 0.85, aim) * stride +
        this.turned * (1 - 0.35 * aim) +
        0.1 * working +
        Pose.throwTwist(toss) +
        this.twist.value +
        0.09 * this.recoil.value -
        0.45 * plunge,
      this.lean() +
        0.45 * aim * this.aimPitch +
        0.045 * breath +
        0.1 * working +
        0.95 * plunge +
        Pose.throwLean(toss) +
        this.pitch.value -
        0.05 * this.recoil.value,
      this.veer.value +
        (0.03 - 0.09 * this.hurt) * over +
        this.roll.value -
        0.14 * this.hurt -
        0.3 * this.buckle.value -
        0.08 * sway -
        0.25 * plunge
    );
    turns[this.spine[0]].slerpQuaternions(turns[this.hips], turns[chest], 0.18);
    turns[this.spine[1]].slerpQuaternions(turns[this.hips], turns[chest], 0.58);

    // The head stays level over the trunk, and goes down to the stock to aim.
    _euler.setFromQuaternion(turns[chest], 'YXZ');
    const across = _euler.y,
      forward = _euler.x;
    const lookYaw = lerp(this.lookYaw, this.aimYaw, aim * 0.8);
    const yaw = across + clamp(lookYaw - across, -LOOK_YAW, LOOK_YAW);
    const pitch =
      lerp(this.lookPitch, this.aimPitch, aim) +
      0.1 * aim +
      0.36 * this.ducked +
      0.4 * working +
      0.2 * this.hurt +
      0.6 * max(0, -slope) * travel * (1 - 0.7 * aim) +
      this.nod.value -
      0.03 * this.recoil.value -
      0.1 * this.climb;
    turn(turns[this.head], yaw + 0.16 * sway, pitch, 0.2 * aim + this.roll.value * 0.5);
    turn(
      turns[this.neck],
      lerp(across, yaw, 0.45),
      forward * 0.55 + pitch * 0.4 + 0.36 * aim + 0.2 * this.ducked,
      0.05 * aim
    );
    for (const joint of this.spine) this.place(joint);
    this.place(this.neck);
    this.place(this.head);
    this.place(this.head + 1);
    turns[this.head + 1].copy(turns[this.head]);
    for (let i = 0; i < 2; i++) {
      const side = i === 0 ? -1 : 1;
      // Shoulders rise and roll in around a shouldered rifle.
      turn(
        _q,
        -side * 0.1 * aim,
        0,
        -side * (0.09 * aim + 0.42 * this.ducked + 0.035 * breath - 1.2 * this.lag)
      );
      turns[this.clavicles[i]].copy(turns[chest]).multiply(_q);
      this.place(this.clavicles[i]);
      this.place(this.arms[i].upper);
    }
  }

  /** Lay the rifle in the shoulder or the carry, then bring both hands to it. */
  private rifle(reload: number, toss: number, vault: number): void {
    const { carry, turns, joints, footwork, rig } = this;
    const chest = this.spine[2];
    const working = Pose.envelope(reload, 0.1, 0.12),
      tossing = Pose.envelope(toss, 0.14, 0.32),
      hurdle = Pose.envelope(vault, 0.2, 0.25);
    const planted = smoothstep(0, 0.14, vault) * (1 - smoothstep(0.42, 0.66, vault));
    const aim = this.aim * (1 - working) * (1 - tossing);
    Pose.setCarry(carry, max(this.run, hurdle), working, tossing, this.climb);

    const [sx, sy, sz] = Pose.SHOULDERED;
    const kick = this.recoil.value;
    const { swing } = this;
    _pivot
      .fromArray(BORE_ORIGIN)
      .sub(rig.bindPos[chest])
      .add(
        _v.set(
          lerp(carry.x, sx, aim) + 0.05 * this.run * swing,
          lerp(carry.y, sy, aim) + 0.014 * this.breath + this.lag * lerp(1.1, 0.7, aim),
          lerp(carry.z, sz, aim) - 0.13 * this.ducked * (1 - aim)
        )
      )
      .applyQuaternion(turns[chest])
      .add(joints[chest]);

    _euler.setFromQuaternion(turns[chest], 'YXZ');
    let yaw = _euler.y + carry.yaw + 0.5 * footwork.gait.twist * swing,
      pitch =
        _euler.x * 0.5 * (1 - hurdle) +
        carry.pitch -
        0.5 * hurdle +
        0.1 * this.run * swing +
        0.2 * this.hurt,
      roll = carry.roll;
    const { aimTarget } = this.state;
    if (aimTarget && aim > 0.001) {
      this.toBody(aimTarget, _v).sub(_pivot);
      const onYaw = clamp(frontYaw(_v), -AIM_YAW, AIM_YAW),
        onPitch = clamp(downPitch(_v, 0), -AIM_PITCH, AIM_PITCH);
      // Short of the sights he covers the same ground with the muzzle low.
      yaw = lerp(yaw, onYaw + this.swingYaw, aim);
      pitch = lerp(pitch, onPitch + this.swingPitch, aim);
      roll *= 1 - aim;
    }
    pitch += 0.9 * this.knock.value;
    turn(_gun, yaw, pitch, roll).multiply(this.boreBind);
    this.muzzleDir.fromArray(BORE_DIR).applyQuaternion(_gun).applyAxisAngle(_up, this.yaw);
    // The kick moves the rifle but not the shot: the next round leaves along the settled bore.
    // Nor do the knocks of a reload, a tired hold, or the rifle's own weight.
    const jolt =
      Pose.envelope((reload - Pose.RELOAD.seated + 0.03) / 0.1, 0.4, 0.5) +
      Pose.envelope((reload - Pose.RELOAD.bolt + 0.03) / 0.1, 0.4, 0.5);
    const { clock } = this;
    turn(
      _gun,
      yaw + 0.012 * aim * sin(clock * 1.9),
      pitch -
        0.075 * kick -
        this.rise.value -
        0.1 * jolt -
        1.3 * this.lag +
        0.01 * aim * sin(clock * 2.7),
      roll
    ).multiply(this.boreBind);
    _v.fromArray(BORE_DIR).applyQuaternion(_gun);
    _pivot.addScaledVector(_v, -0.05 * kick);
    _pivot.y += 0.03 * jolt;

    // Firing hand.
    const [right, left] = this.arms;
    _hand.copy(this.butt).negate().applyQuaternion(_gun).add(_pivot);
    if (this.climb > 0.001) {
      Pose.climbHand(false, this.climbCycle, _v);
      _hand.lerp(_v, this.climb);
    }
    _pole.set(lerp(-0.35, -0.7, aim), -1, -0.45).lerp(_v2.set(-0.4, -1, 0), this.climb);
    _pole.applyQuaternion(turns[chest]);
    this.solve(right, _hand, _pole);
    turns[right.end].copy(_gun);
    turns[this.fingers[0]].copy(_gun);
    this.place(this.fingers[0]);
    const grip = joints[right.end];

    // Support hand: on the foregrip unless it has work elsewhere.
    _hand.copy(this.foregrip).applyQuaternion(_gun).add(grip);
    let off = 0;
    _pole.set(0.55, -1, -0.2);
    if (reload > 0) {
      const hand = _reload;
      Pose.reloadHand(reload, hand);
      _v.copy(this.magazine).applyQuaternion(_gun).add(grip);
      _v.y -= 0.16 * hand.pull;
      _hand.lerp(_v, hand.mag);
      _v.fromArray(Pose.POUCH).sub(rig.bindPos[chest]).applyQuaternion(turns[chest]);
      _hand.lerp(_v.add(joints[chest]), hand.pouch);
      _v.fromArray(Pose.BOLT);
      _v.z -= 0.13 * hand.rack;
      _v.applyQuaternion(_gun).add(grip);
      _hand.lerp(_v, hand.bolt);
      off = max(hand.mag, hand.pouch, hand.bolt);
    }
    if (toss > 0) {
      Pose.throwHand(toss, _v);
      _hand.lerp(_v, tossing);
      off = tossing;
      // The elbow leads the arm over the shoulder.
      _pole.lerp(_v2.set(1, -0.3, -0.3), Pose.envelope(toss / 0.62, 0.35, 0.3));
    }
    if (planted > 0) {
      // The palm stays on top of the obstacle while he passes over it.
      const { root, scale } = this;
      if (!this.ledge) {
        this.toWorld(_v.set(0, 0, 0.55), _v);
        const found = this.probe?.(_v.x, _v.z, root.y + 1.3 * scale, _ledge) ?? false;
        this.ledge = found ? clamp((_ledge.y - root.y) / scale, 0.5, 1.1) : 0.8;
        this.toWorld(_v.set(0.36, this.ledge + 0.06, 0.55), this.palm);
      }
      this.toBody(this.palm, _v);
      _hand.lerp(_v, planted);
      off = planted;
    }
    if (this.climb > 0.001) {
      Pose.climbHand(true, this.climbCycle, _v);
      _hand.lerp(_v, this.climb);
      _pole.lerp(_v2.set(0.4, -1, 0), this.climb);
      off = this.climb;
    }
    this.solve(left, _hand, _pole.applyQuaternion(turns[chest]));
    turns[left.end].slerpQuaternions(_gun, turns[left.lower], off);
    turns[this.fingers[1]].copy(turns[left.end]);
    this.place(this.fingers[1]);

    this.toWorld(_v.copy(this.muzzle).applyQuaternion(_gun).add(grip), this.muzzleWorld);
    this.toWorld(_v.copy(this.ejection).applyQuaternion(_gun).add(grip), this.ejectWorld);
    if (this.shouldered) {
      this.muzzlePlanned.copy(this.muzzleWorld);
      return;
    }
    const plan = PLANNED_MUZZLE;
    _v.set(
      plan.side + sin(this.aimYaw) * plan.reach,
      lerp(plan.height, plan.crouched, this.crouched) -
        lerp(0.37, 0.1, this.crouched) * RAISED_DUCK * min(1, this.state.suppress) -
        sin(this.aimPitch) * plan.reach,
      cos(this.aimYaw) * plan.reach
    );
    this.toWorld(_v, this.muzzlePlanned);
  }

  /** Hang a joint off its parent, which has its turn and position. */
  private place(i: number): THREE.Vector3 {
    const { bindPos, parent } = this.rig;
    const p = parent[i];
    return this.joints[i]
      .subVectors(bindPos[i], bindPos[p])
      .applyQuaternion(this.turns[p])
      .add(this.joints[p]);
  }

  /** Two-bone IK: bend `limb` in the plane of `pole` so its end is at `target`, or reaches for it.
   * The upper joint must be placed. */
  private solve(limb: Limb, target: THREE.Vector3, pole: THREE.Vector3): void {
    const { upper, lower, end, upperLength: a, lowerLength: b } = limb;
    const from = this.joints[upper];
    _axis.subVectors(target, from);
    // Ease into full reach: a straightening limb snaps its joint otherwise.
    const reach = a + b - SOFT_REACH;
    let distance = max(_axis.length(), abs(a - b) + 0.02);
    if (distance > reach) distance = a + b - SOFT_REACH * Math.exp((reach - distance) / SOFT_REACH);
    _axis.normalize();
    const along = (a * a - b * b + distance * distance) / (2 * distance);
    _bend.copy(pole).addScaledVector(_axis, -pole.dot(_axis)).normalize();
    _normal.crossVectors(_axis, _bend);
    const joint = this.joints[lower]
      .copy(from)
      .addScaledVector(_axis, along)
      .addScaledVector(_bend, sqrt(max(0, a * a - along * along)));
    this.joints[end].copy(from).addScaledVector(_axis, distance);
    const turned = limbFrame(
      _joint.subVectors(joint, from).normalize(),
      _normal,
      this.turns[upper]
    ).multiply(limb.upperBind);
    if (limb.swing) {
      const shoulder = this.turns[this.rig.parent[upper]];
      _q.setFromUnitVectors(_v2.copy(limb.swing).applyQuaternion(shoulder), _joint);
      turned.slerp(_q.multiply(shoulder), 0.5);
    }
    limbFrame(
      _joint.subVectors(this.joints[end], joint).normalize(),
      _normal,
      this.turns[lower]
    ).multiply(limb.lowerBind);
  }

  /** Write the solved turns to the bones, each relative to its parent. */
  private write(): void {
    const { rig, bones, turns, parentBind } = this;
    for (let i = 0; i < rig.count; i++) {
      const p = rig.parent[i],
        bone = bones[i];
      // Every write to a bone's quaternion also recomputes its Euler angles, so write it once.
      _q.copy(parentBind[i]);
      if (p >= 0) _q.multiply(_q2.copy(turns[p]).conjugate());
      bone.quaternion.copy(_q.multiply(turns[i]).multiply(rig.bindQuat[i]));
      bone.position.copy(p < 0 ? this.joints[i] : rig.localPos[i]);
      bone.updateMatrix();
    }
    bones[0].updateMatrixWorld(true);
  }

  private toBody(world: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
    return out.subVectors(world, this.root).applyAxisAngle(_up, -this.yaw).divideScalar(this.scale);
  }
  private toWorld(body: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
    return out.copy(body).multiplyScalar(this.scale).applyAxisAngle(_up, this.yaw).add(this.root);
  }

  /** World position of a bone, for hitboxes and FX. */
  bonePos(name: string, out: THREE.Vector3): THREE.Vector3 {
    return out.setFromMatrixPosition(this.bones[this.rig.index(name)].matrixWorld);
  }
}
