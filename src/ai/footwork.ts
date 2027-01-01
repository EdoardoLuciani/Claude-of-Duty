/** Where a soldier's boots go. A boot is planted in the world and stays there until it steps, so
 * nothing slides: while he travels a gait clock lifts each boot and lands it where his hip will be;
 * standing, he steps only once his stance has drifted from under him.
 */

import * as THREE from 'three';

import { hasOwn } from '../core/guards.ts';
import { clamp, clamp01, damp, lerp, smoothstep, TAU } from '../core/math.ts';

const { PI, sin, cos, min, max, abs, exp, hypot, atan2 } = Math;

/** One gait at one speed. Distances in metres, angles in radians. */
const WALK = {
  /** Stride cycles per second; two steps each. */
  rate: 0.98,
  /** Share of a cycle each boot spends on the ground; under half leaves a flight phase. */
  duty: 0.62,
  /** Share of that ground travel which happens ahead of the hip. */
  reach: 0.44,
  /** Ankle clearance mid-swing. */
  lift: 0.07,
  /** Half the distance between the boots' tracks. */
  track: 0.096,
  /** Pelvis: lowering, vertical bob, sway over the standing leg, and twist with the stride. */
  drop: 0.002,
  bob: 0.02,
  sway: 0.044,
  twist: 0.15,
  lean: 0.11,
  /** Toe-up at heel strike, and heel-up at push-off. */
  strike: 0.4,
  push: 0.85,
  /** How far the heel kicks up behind during the swing. */
  kick: 0.25,
};
export type Gait = typeof WALK;
const JOG: Gait = {
  rate: 1.3,
  duty: 0.35,
  reach: 0.32,
  lift: 0.16,
  track: 0.075,
  drop: 0.06,
  bob: 0.034,
  sway: 0.022,
  twist: 0.22,
  lean: 0.26,
  strike: 0.3,
  push: 1.05,
  kick: 0.75,
};
const RUN: Gait = {
  rate: 1.6,
  duty: 0.37,
  reach: 0.33,
  lift: 0.15,
  track: 0.06,
  drop: 0.06,
  bob: 0.045,
  sway: 0.014,
  twist: 0.26,
  lean: 0.44,
  strike: 0.1,
  push: 1.15,
  kick: 1.25,
};
/** Crouched movement: short, flat-footed steps under a low pelvis. */
const PROWL: Gait = {
  rate: 0.92,
  duty: 0.64,
  reach: 0.48,
  lift: 0.11,
  track: 0.11,
  drop: 0.27,
  bob: 0.016,
  sway: 0.05,
  twist: 0.13,
  lean: 0.56,
  strike: 0.22,
  push: 0.7,
  kick: 0.1,
};
const WALK_SPEED = 1.4,
  JOG_SPEED = 2.7,
  RUN_SPEED = 4.4;
const KEYS = Object.keys(WALK).filter((key): key is keyof Gait => hasOwn(WALK, key));

/** Sole geometry about the ankle, in rig metres: height, then the two points it rocks over. */
const ANKLE = 0.088;
const BALL = { y: 0.03, z: 0.13 };
const HEEL = { y: 0, z: -0.055 };

/** Seconds a correcting step takes, and the drift that causes one. */
const STEP_TIME = 0.3;
const STEP_DISTANCE = 0.12;
const STEP_YAW = 0.38;
/** Turning on the spot, a planted boot pivots on its ball once the body has turned this far off it. */
const PIVOT_YAW = 0.12;
/** Faster than any soldier moves: he was placed, not walked. */
const TELEPORT_SPEED = 9;

export interface FloorHit {
  y: number;
  nx: number;
  ny: number;
  nz: number;
}
export type FloorProbe = (x: number, z: number, y: number, out: FloorHit) => boolean;

export const wrapAngle = (a: number): number => a - TAU * Math.round(a / TAU);

/** Smoothstep for a boot that set off at `begun`, part way through its arc after a reversal. */
const ease = (low: number, high: number, w: number, begun: number): number => {
  const skipped = smoothstep(low, high, begun);
  return clamp01((smoothstep(low, high, w) - skipped) / (1 - skipped));
};
/** Height of a step, as a share of its lift; a lower `peak` tops out sooner. */
const arc = (w: number, peak: number): number => sin(PI * w ** peak);

/** Where a standing boot belongs, in rig metres from the body. */
export interface Stance {
  x: number;
  z: number;
  yaw: number;
}

export class Foot {
  /** Progress of the current step, or -1 while planted. */
  swing = -1;
  /** Ground under the ankle, and the way the boot points, in the world. */
  readonly ground = new THREE.Vector3();
  readonly normal = new THREE.Vector3(0, 1, 0);
  yaw = 0;
  /** Heel-up angle; negative lifts the toe. */
  pitch = 0;
  /** Extra height of the sole off `ground`. */
  height = 0;
  /** Where the boot was, and its progress, when it set off for its landing. */
  readonly from = new THREE.Vector3();
  begun = 0;
  fromYaw = 0;
  fromPitch = 0;
  fromHeight = 0;
  /** Height of the coming landing, eased as the prediction crosses a stair's edge. */
  landing = 0;
  readonly stance: Stance = { x: 0, z: 0, yaw: 0 };

  /** `side` is +1 for the left boot, as +X is character-left. */
  constructor(readonly side: 1 | -1) {}

  /** Ankle position with the boot rocked over its heel or ball by `pitch`, in the world. */
  ankle(pitch: number, scale: number, out: THREE.Vector3): THREE.Vector3 {
    const pivot = pitch > 0 ? BALL : HEEL;
    const c = cos(pitch),
      s = sin(pitch);
    const y = pivot.y + (ANKLE - pivot.y) * c + pivot.z * s;
    const z = pivot.z + (ANKLE - pivot.y) * s - pivot.z * c;
    return out.set(
      this.ground.x + sin(this.yaw) * z * scale,
      this.ground.y + (y + this.height) * scale,
      this.ground.z + cos(this.yaw) * z * scale
    );
  }
}

export class Footwork {
  readonly right = new Foot(-1);
  readonly left = new Foot(1);
  readonly feet = [this.right, this.left] as const;
  readonly gait: Gait = { ...WALK };
  /** Stride clock: the right boot lands at 0 and the left at a half. */
  phase = 0;
  moving = false;
  /** True for one update when a travelling boot lands. */
  footfall = false;
  /** Measured ground velocity and acceleration, in the world. */
  readonly velocity = new THREE.Vector3();
  readonly acceleration = new THREE.Vector3();
  speed = 0;
  /** Way the hips face, relative to the body. They turn into the direction of travel. */
  heading = 0;
  /** Travel along the hips: 1 forward, -1 backward. */
  along = 1;
  /** Share of his travel that is sideways to the body. */
  across = 0;
  /** Steepness of the ground he covers, positive uphill. */
  slope = 0;
  /** Knocked off balance, how far his stance has staggered, in the body's space. */
  readonly brace = new THREE.Vector3();
  /** How badly he favours his left leg, from 0 to 1. */
  limp = 0;
  private backward = false;
  /** Velocity a few steps ago, to notice a reversal. */
  private readonly course = new THREE.Vector3();
  private placed = false;
  private rising = 0;
  /** Turn rate of the body, and the way it faced last (rad/s, rad). */
  private spin = 0;
  private faced = 0;
  private readonly last = new THREE.Vector3();
  private readonly target = new THREE.Vector3();
  private readonly hit: FloorHit = { y: 0, nx: 0, ny: 1, nz: 0 };

  constructor(
    private readonly probe: () => FloorProbe | undefined,
    private readonly scale: number
  ) {}

  /** Forget the ground: the next update stands him up wherever he is. */
  reset(): void {
    this.placed = this.moving = this.footfall = false;
    this.speed = this.heading = this.slope = this.rising = 0;
    this.velocity.set(0, 0, 0);
    this.course.set(0, 0, 0);
    this.acceleration.set(0, 0, 0);
  }

  /** Follow the body to `root`. `crouch` lowers the gait; the stance is where idle boots rest. */
  update(dt: number, root: THREE.Vector3, yaw: number, crouch: number, hurry: number): void {
    this.footfall = false;
    if (!this.measure(dt, root)) {
      this.place(root, yaw);
      return;
    }
    if (dt <= 0) return;
    this.brace.multiplyScalar(exp(-1.6 * dt));
    this.spin = damp(this.spin, wrapAngle(yaw - this.faced) / dt, 20, dt);
    this.faced = yaw;
    this.course.lerp(this.velocity, 1 - exp(-6 * dt));
    this.turnHips(dt, yaw);
    this.mix(crouch);
    const was = this.moving;
    // Braking, he gathers his feet under him before he has quite stopped.
    const braking = this.velocity.dot(this.acceleration) < -3 * this.speed;
    this.moving = this.speed > (braking ? 0.8 : was ? 0.14 : 0.24);
    if (this.moving) {
      if (!was) this.start();
      this.stride(dt, root, yaw);
    } else this.settle(dt, root, yaw, hurry);
  }

  /** Measure travel since the last update. False when he was placed rather than moved. */
  private measure(dt: number, root: THREE.Vector3): boolean {
    const dy = root.y - this.last.y,
      dx = root.x - this.last.x,
      dz = root.z - this.last.z;
    this.last.copy(root);
    if (!this.placed || hypot(dx, dz) > TELEPORT_SPEED * max(dt, 1 / 30)) return false;
    if (dt <= 0) return true;
    const { velocity, acceleration } = this;
    const { x, z } = velocity;
    velocity.x = damp(x, dx / dt, 16, dt);
    velocity.z = damp(z, dz / dt, 16, dt);
    acceleration.x = damp(acceleration.x, (velocity.x - x) / dt, 8, dt);
    acceleration.z = damp(acceleration.z, (velocity.z - z) / dt, 8, dt);
    this.speed = hypot(velocity.x, velocity.z);
    // Stairs lift the body in jumps, so smooth the climb twice over.
    this.rising = damp(this.rising, dy / dt, 7, dt);
    const slope = this.speed > 0.5 ? clamp(this.rising / this.speed, -0.9, 0.9) : 0;
    this.slope = damp(this.slope, slope, 7, dt);
    return true;
  }

  private place(root: THREE.Vector3, yaw: number): void {
    this.reset();
    this.placed = true;
    this.spin = 0;
    this.faced = yaw;
    for (const foot of this.feet) {
      this.home(foot, root, yaw);
      foot.ground.copy(this.target);
      this.ground(foot, root, foot.ground);
      foot.yaw = yaw + foot.stance.yaw;
      foot.swing = -1;
      foot.pitch = foot.height = 0;
    }
  }

  /** Strides run along the hips, so they turn toward travel, or away from it to back up. */
  private turnHips(dt: number, yaw: number): void {
    let want = 0;
    if (this.speed > 0.2) {
      const travel = wrapAngle(atan2(this.velocity.x, this.velocity.z) - yaw);
      this.backward = abs(travel) > (this.backward ? 1.5 : 1.85);
      const line = this.backward ? wrapAngle(travel - PI) : travel;
      // At a run the legs run straight, whichever way he looks.
      const run = smoothstep(JOG_SPEED, RUN_SPEED, this.speed),
        most = lerp(1.25, 1.6, run);
      want = clamp(line * lerp(0.85, 1, run), -most, most);
      this.along = cos(travel - this.heading);
      this.across = abs(sin(travel));
    }
    this.heading = damp(this.heading, want, 8, dt);
  }

  private mix(crouch: number): void {
    const { gait, speed } = this;
    const jog = smoothstep(WALK_SPEED, JOG_SPEED, speed),
      run = smoothstep(JOG_SPEED, RUN_SPEED, speed);
    for (const key of KEYS)
      gait[key] = lerp(lerp(lerp(WALK[key], JOG[key], jog), RUN[key], run), PROWL[key], crouch);
    // Below a walk, cadence falls along with stride length.
    const slow = clamp01(speed / lerp(WALK_SPEED, 0.9, crouch));
    gait.rate *= 0.5 + 0.5 * slow;
    // Hips only turn so far, and legs open less to the side.
    const across = this.across * (1 - run),
      back = max(0, -this.along),
      steep = min(1, abs(this.slope));
    const downhill = clamp01(-this.slope);
    gait.rate *= 1 + 0.25 * across + steep;
    gait.duty += 0.15 * steep;
    gait.track *= 1 + 0.5 * across + 0.5 * back;
    gait.lift *= (1 - 0.5 * across) * (1 - downhill);
    gait.bob *= 1 + steep;
    gait.kick *= (1 - 0.7 * across) * (1 - steep);
    gait.push *= 1 - 0.9 * downhill;
    // Backing up or going down, he feels for the ground and leaves little of the stride behind.
    gait.reach += 0.12 * back + 0.2 * downhill;
    const size = 0.4 + 0.6 * slow;
    gait.bob *= size;
    gait.twist *= size;
    gait.strike *= size;
    gait.push *= size;
  }

  /** Begin with the boot furthest behind, or with the one already in the air. */
  private start(): void {
    const { right, left, velocity, gait } = this;
    let first = right;
    if (left.swing >= 0) first = left;
    else if (right.swing < 0) {
      const behind =
        (left.ground.x - right.ground.x) * velocity.x +
        (left.ground.z - right.ground.z) * velocity.z;
      if (behind < 0) first = left;
    }
    const progress = gait.duty + max(0, first.swing) * (1 - gait.duty);
    this.phase = (progress + (first === left ? 0.5 : 0)) % 1;
  }

  private stride(dt: number, root: THREE.Vector3, yaw: number): void {
    const { gait, velocity } = this;
    this.mirror(root);
    const before = this.phase;
    const advance = dt * gait.rate * this.haste(dt, root);
    this.phase = (before + advance) % 1;
    this.footfall = Math.floor((before + advance) * 2) > Math.floor(before * 2);
    const facing = yaw + this.heading;
    for (const foot of this.feet) {
      const phase = (this.phase + (foot === this.left ? 0.5 : 0)) % 1;
      // A hurt leg bears him only briefly.
      const duty = gait.duty + (foot === this.left ? -0.14 : 0.1) * this.limp,
        contact = duty / gait.rate;
      const planted = phase < duty;
      // A throttled update can hold a whole swing, and a foot left behind is as good as missed.
      const skipped = planted && foot.swing < 0 && advance > 0.5 * (1 - duty);
      if (planted && foot.swing < 0 && !skipped) {
        this.roll(dt, foot, phase / duty);
        continue;
      }
      if (foot.swing < 0) this.liftOff(foot);
      // Land where the hip will be, ahead by its share of the coming contact.
      const time = planted
        ? contact * gait.reach - (phase / duty) * contact
        : (1 - phase) / gait.rate + contact * gait.reach;
      const lateral = foot.side * gait.track * this.scale;
      this.target.set(
        root.x + velocity.x * time + cos(facing) * lateral,
        root.y,
        root.z + velocity.z * time - sin(facing) * lateral
      );
      const toe = facing + foot.side * 0.09;
      if (planted) {
        this.land(foot, root, toe);
        this.roll(dt, foot, phase / duty);
      } else {
        foot.swing = (phase - duty) / (1 - duty);
        this.carry(dt, foot, root, toe, gait.lift, this.strikePitch());
      }
    }
  }

  /** A stride run backward is its mirror image, so a reversal carries on from the same pose
   * instead of dragging the body down over a boot that has just landed ahead. */
  private mirror(root: THREE.Vector3): void {
    const { course, velocity, gait } = this;
    if (course.dot(velocity) > -0.2 * this.speed) return;
    course.copy(velocity);
    for (const foot of this.feet) {
      if (foot.swing < 0 || foot.swing > 0.4) continue;
      // Only just lifted, it goes straight back down to push off, and the other steps instead.
      this.target.copy(foot.ground);
      const { height } = foot;
      this.land(foot, root, foot.yaw);
      foot.height = height;
      const other = foot === this.right ? this.left : this.right;
      if (other.swing >= 0) this.liftOff(other);
      this.phase = (gait.duty + (foot === this.right ? 0.5 : 0)) % 1;
      return;
    }
    this.phase = (1 + gait.duty - this.phase) % 1;
    for (const foot of this.feet) {
      if (foot.swing < 0) continue;
      // Leave a boot that had only just lifted the time to come down somewhere else.
      const begun = min(0.88, 1 - foot.swing);
      const late = 1 - foot.swing - begun;
      this.phase = (1 + this.phase - late * (1 - gait.duty)) % 1;
      const { landing } = foot;
      this.liftOff(foot);
      foot.landing = landing;
      foot.swing = begun;
      foot.begun = begun;
    }
  }

  /** Hurry the clock while a planted boot is left further behind than the stride would leave it,
   * so it lifts before the body sinks to hold on to it. */
  private haste(dt: number, root: THREE.Vector3): number {
    const { gait, velocity, speed } = this;
    let behind = 0;
    for (const { swing, ground } of this.feet)
      if (swing < 0)
        behind = max(
          behind,
          ((root.x - ground.x) * velocity.x + (root.z - ground.z) * velocity.z) / speed
        );
    const most = speed * (((1 - gait.reach) * gait.duty) / gait.rate + 2 * dt) + 0.04 * this.scale;
    return clamp(1 + (8 * (behind - most)) / this.scale, 1, 3.5);
  }

  /** Toe-up when striding forward; backing up or stepping down reaches with the ball instead. */
  private strikePitch(): number {
    const { along } = this;
    if (along < 0) return -0.4 * along;
    return lerp(-this.gait.strike * along, 0.3, clamp01(-2 * this.slope));
  }

  /** Rock a planted boot from its strike, flat, then up over the ball. */
  private roll(dt: number, foot: Foot, s: number): void {
    const { gait, along } = this;
    foot.height = damp(foot.height, 0, 25, dt);
    if (s < 0.16) foot.pitch = this.strikePitch() * (1 - s / 0.16);
    else {
      const from = lerp(0.42, 0.55, gait.duty);
      const push = max(0, (s - from) / (1 - from));
      foot.pitch = gait.push * max(0.15, along) * push ** 1.5;
    }
  }

  private liftOff(foot: Foot): void {
    foot.swing = 0;
    foot.begun = 0;
    foot.from.copy(foot.ground);
    foot.landing = foot.ground.y;
    foot.fromYaw = foot.yaw;
    foot.fromPitch = foot.pitch;
    foot.fromHeight = foot.height;
  }

  /** Put the boot down at `target`. */
  private land(foot: Foot, root: THREE.Vector3, yaw: number): void {
    foot.swing = -1;
    foot.height = 0;
    foot.yaw = yaw;
    foot.ground.copy(this.target);
    this.ground(foot, root, foot.ground);
  }

  /** Carry a stepping boot along its arc to `target`. */
  private carry(
    dt: number,
    foot: Foot,
    root: THREE.Vector3,
    yaw: number,
    lift: number,
    strike: number
  ): void {
    const w = foot.swing,
      { target } = this,
      { from } = foot;
    this.ground(foot, root, target);
    // Going down he gets the boot out over the edge before it drops.
    const e = ease(0, 1, w ** lerp(1, 0.65, clamp01(-1.5 * this.slope)), foot.begun);
    foot.ground.lerpVectors(from, target, e);
    // Clear a step up early, and come down a step late.
    foot.landing = damp(foot.landing, target.y, 22, dt);
    const rise = foot.landing - from.y;
    foot.ground.y = from.y + rise * (rise > 0 ? smoothstep(0, 0.7, w) : smoothstep(0.05, 0.8, w));
    // Up a step the boot clears the edge early and drops straight onto the tread.
    const peak = lerp(0.85, 0.55, clamp01(rise * 8));
    foot.height = lift * arc(w, peak) + (foot.fromHeight - lift * arc(foot.begun, peak)) * (1 - e);
    foot.yaw = foot.fromYaw + wrapAngle(yaw - foot.fromYaw) * e;
    foot.pitch =
      lerp(foot.fromPitch, strike, ease(0.12, 0.87, w, foot.begun)) +
      this.gait.kick *
        max(0, this.along) *
        (this.moving && foot.begun === 0 ? sin(PI * w ** 0.7) ** 2 : 0);
  }

  /** Stand still: finish a step in the air, then correct one drifted boot at a time. */
  private settle(dt: number, root: THREE.Vector3, yaw: number, hurry: number): void {
    const { right, left, feet } = this;
    // One foot at a time, though the second may set off as the first comes down.
    const r = right.swing < 0 ? this.drift(right, root, yaw) : 0,
      l = left.swing < 0 ? this.drift(left, root, yaw) : 0;
    // The boot on the side he turns to opens the turn.
    const next = r - 0.05 * this.spin > l ? right : left,
      other = next === right ? left : right;
    if (max(r, l) > 1 && (other.swing < 0 || other.swing > 0.6)) this.liftOff(next);
    for (const foot of feet) {
      if (foot.swing < 0) {
        const off = wrapAngle(yaw + foot.stance.yaw - foot.yaw);
        const turning = max(0, abs(off) - PIVOT_YAW);
        foot.pitch = damp(foot.pitch, min(0.3, 6 * turning), 20, dt);
        this.pivot(foot, Math.sign(off) * turning * (1 - exp(-14 * dt)));
        continue;
      }
      const time = STEP_TIME * (1 - 0.3 * hurry);
      foot.swing += dt / time;
      // Mid-turn he steps to where he will be facing once the boot is down.
      const ahead = yaw + clamp(this.spin * (1.3 - foot.swing) * time, -0.7, 0.7);
      this.home(foot, root, ahead);
      const facing = ahead + foot.stance.yaw;
      if (foot.swing >= 1) this.land(foot, root, facing);
      else this.carry(dt, foot, root, facing, 0.11, 0);
    }
  }

  /** Turn a planted boot about the ball of the foot. */
  private pivot(foot: Foot, by: number): void {
    const reach = BALL.z * this.scale;
    foot.ground.x += reach * (sin(foot.yaw) - sin(foot.yaw + by));
    foot.ground.z += reach * (cos(foot.yaw) - cos(foot.yaw + by));
    foot.yaw += by;
  }

  /** How overdue a correcting step is; past 1 he takes it. */
  private drift(foot: Foot, root: THREE.Vector3, yaw: number): number {
    this.home(foot, root, yaw);
    const { ground } = foot,
      { target } = this;
    return max(
      hypot(ground.x - target.x, ground.z - target.z) / (STEP_DISTANCE * this.scale),
      abs(wrapAngle(yaw + foot.stance.yaw - foot.yaw)) / STEP_YAW
    );
  }

  /** Aim `target` at the boot's place in the standing stance. */
  private home(foot: Foot, root: THREE.Vector3, yaw: number): void {
    const x = (foot.stance.x + this.brace.x) * this.scale,
      z = (foot.stance.z + this.brace.z) * this.scale;
    this.target.set(
      root.x + cos(yaw) * x + sin(yaw) * z,
      root.y,
      root.z - sin(yaw) * x + cos(yaw) * z
    );
  }

  /** Drop `point` onto the floor near the body; over a ledge the boot stays level with it. */
  private ground(foot: Foot, root: THREE.Vector3, point: THREE.Vector3): void {
    const { hit } = this;
    const found = this.probe()?.(point.x, point.z, root.y + 0.55 * this.scale, hit) ?? false;
    if (found && abs(hit.y - root.y) < 0.5 * this.scale) {
      point.y = hit.y;
      foot.normal.set(hit.nx, hit.ny, hit.nz);
    } else {
      point.y = root.y;
      foot.normal.set(0, 1, 0);
    }
  }
}
