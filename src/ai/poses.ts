/** Authored pose content for soldiers: how they stand, how they carry and work the rifle, and the
 * moves that take over the whole body. Distances are rig metres (+X left, +Y up, +Z forward);
 * angles are radians, where +pitch leans or points down and +yaw turns left.
 */

import { clamp01, lerp, smoothstep } from '../core/math.ts';
import type { Foot, Stance } from './footwork.ts';

const { PI, sin, cos, max } = Math;
type Vec3 = readonly [number, number, number];

/** Boots at rest: right, then left. Left leads, as for any right-handed shooter. */
type Stances = readonly [Stance, Stance];
const EASY: Stances = [
  { x: -0.155, z: -0.06, yaw: -0.3 },
  { x: 0.145, z: 0.07, yaw: 0.16 },
];
const FIGHTING: Stances = [
  { x: -0.2, z: -0.19, yaw: -0.5 },
  { x: 0.17, z: 0.19, yaw: 0.06 },
];
/** Right knee down, sitting behind the left boot. */
const KNEELING: Stances = [
  { x: -0.14, z: -0.47, yaw: -0.1 },
  { x: 0.13, z: 0.27, yaw: 0.06 },
];
export const KNEEL = {
  drop: 0.45,
  /** Heel-up of the trailing boot, resting on its toes. */
  heel: 1.3,
};

/** Blend the resting stance for the feet: easy, squared up to fight, or on one knee. */
export function setStance(
  feet: readonly [Foot, Foot],
  fight: number,
  kneel: number,
  duck: number
): void {
  for (let i = 0; i < 2; i++) {
    const { stance } = feet[i],
      easy = EASY[i],
      fighting = FIGHTING[i],
      kneeling = KNEELING[i];
    stance.x = lerp(lerp(easy.x, fighting.x, fight), kneeling.x, kneel);
    stance.z = lerp(lerp(easy.z, fighting.z, fight), kneeling.z, kneel);
    stance.yaw = lerp(lerp(easy.yaw, fighting.yaw, fight), kneeling.yaw, kneel);
  }
  // Ducking, he drops the right boot back and out.
  feet[0].stance.x -= 0.07 * duck * (1 - kneel);
  feet[0].stance.z -= 0.14 * duck * (1 - kneel);
}

/** How the rifle is held: the butt's offset from its place in the shoulder, and where the bore
 * points relative to the chest. */
export interface Carry {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  roll: number;
}
const CARRY_KEYS = ['x', 'y', 'z', 'yaw', 'pitch', 'roll'] as const;
/** Muzzle down across the body, butt still in the shoulder. */
const LOW_READY: Carry = { x: 0.02, y: -0.035, z: 0.05, yaw: 0.42, pitch: 0.72, roll: -0.12 };
/** Hugged to the chest at a run. */
const PORT: Carry = { x: 0.03, y: -0.11, z: 0.09, yaw: 0.98, pitch: 0.3, roll: -0.3 };
/** Turned on its side in front of the face to work the magazine. */
const WORKING: Carry = { x: 0.045, y: -0.005, z: 0.06, yaw: 0.34, pitch: -0.24, roll: 0.62 };
/** One-handed, clear of the throwing arm. */
const LOWERED: Carry = { x: 0, y: -0.07, z: 0.06, yaw: 0.3, pitch: 0.85, roll: -0.2 };
/** Held by the grip against a ladder, muzzle up, while the fist works up the rungs. */
const SLUNG: Carry = { x: -0.02, y: 0, z: 0.2, yaw: 0, pitch: -1.4, roll: 0 };
/** Offset of a shouldered rifle: up into the cheek. */
export const SHOULDERED: Vec3 = [0.022, 0.062, 0.03];

const mix = (carry: Carry, to: Carry, w: number): void => {
  if (w > 0) for (const key of CARRY_KEYS) carry[key] = lerp(carry[key], to[key], w);
};
export function setCarry(
  carry: Carry,
  run: number,
  reload: number,
  lowered: number,
  slung: number
): void {
  Object.assign(carry, LOW_READY);
  mix(carry, PORT, run);
  mix(carry, WORKING, reload);
  mix(carry, LOWERED, lowered);
  mix(carry, SLUNG, slung);
}

/** Weight of a timed move that fades in and out at its ends. */
export const envelope = (t: number, rise: number, fall: number): number =>
  smoothstep(0, rise, t) * (1 - smoothstep(1 - fall, 1, t));

/** When a reload jolts the rifle, as shares of its duration: the fresh magazine seats, and the bolt
 * is sent home. */
export const RELOAD = { seated: 0.64, bolt: 0.8 };
/** Where the support hand is, `t` of the way through: shares of [magazine, pouch, bolt], the rest
 * being the foregrip, and how far it has dragged the magazine down. */
export function reloadHand(
  t: number,
  out: { mag: number; pouch: number; bolt: number; pull: number; rack: number }
): void {
  const toMag = smoothstep(0.04, 0.15, t),
    toPouch = smoothstep(0.2, 0.42, t),
    back = smoothstep(0.48, 0.61, t),
    toBolt = smoothstep(0.66, 0.77, t),
    home = smoothstep(0.83, 0.95, t);
  out.pouch = toPouch * (1 - back);
  out.bolt = toBolt * (1 - home);
  out.mag = toMag * (1 - out.pouch) * (1 - toBolt);
  out.rack = smoothstep(0.765, RELOAD.bolt, t) * (1 - smoothstep(RELOAD.bolt, 0.83, t));
  // Down with the empty, and up from below with the fresh one.
  out.pull = smoothstep(0.16, 0.24, t) * (1 - smoothstep(0.56, RELOAD.seated, t));
}
/** Magazine pouches on the plate carrier, and the bolt's place from the firing hand. */
export const POUCH: Vec3 = [0.15, 0.99, 0.17];
export const BOLT: Vec3 = [0.045, 0.1, 0.02];

/** Seconds of a grenade throw, and when the grenade leaves the hand. */
export const THROW_TIME = 1.1;
export const THROW_RELEASE = 0.5;
/** The throwing hand where it lets go, from the body's feet. */
export const THROW_POINT: Vec3 = [0.17, 1.74, 0.58];
const THROW_PATH: readonly (readonly [number, ...Vec3])[] = [
  [0, 0.14, 1.12, 0.3],
  [0.14, 0.26, 1.02, 0.16],
  [0.33, 0.44, 1.5, -0.24],
  [0.41, 0.33, 1.68, 0.12],
  [THROW_RELEASE / THROW_TIME, ...THROW_POINT],
  [0.55, -0.04, 1.2, 0.54],
  [0.64, -0.22, 0.86, 0.3],
  [0.8, -0.08, 1, 0.36],
  [1, 0.05, 1.15, 0.32],
];
/** Throwing hand `t` of the way through, from the body's feet. */
export function throwHand(t: number, out: { set(x: number, y: number, z: number): unknown }): void {
  let i = 1;
  while (i < THROW_PATH.length - 1 && t > THROW_PATH[i][0]) i++;
  const a = THROW_PATH[i - 1],
    b = THROW_PATH[i];
  const before = THROW_PATH[max(0, i - 2)],
    after = THROW_PATH[Math.min(THROW_PATH.length - 1, i + 1)];
  const u = clamp01((t - a[0]) / (b[0] - a[0]));
  const axis = (k: 1 | 2 | 3): number => {
    // Catmull-Rom over uneven keys, so the arm whips through without stopping at each one.
    const span = b[0] - a[0];
    const m0 = ((b[k] - before[k]) / (b[0] - before[0])) * span,
      m1 = ((after[k] - a[k]) / (after[0] - a[0])) * span;
    const u2 = u * u,
      u3 = u2 * u;
    return (
      (2 * u3 - 3 * u2 + 1) * a[k] +
      (u3 - 2 * u2 + u) * m0 +
      (3 * u2 - 2 * u3) * b[k] +
      (u3 - u2) * m1
    );
  };
  out.set(axis(1), axis(2), axis(3));
}
/** Shoulder turn of the throw: wound back, then thrown through. */
export const throwTwist = (t: number): number =>
  0.72 * smoothstep(0.05, 0.3, t) - 1.5 * smoothstep(0.34, 0.54, t) + 0.78 * smoothstep(0.66, 1, t);
/** Weight goes onto the back foot to wind up, then drives over the front one. */
export const throwShift = (t: number): number =>
  -0.1 * envelope(t / 0.42, 0.6, 0.4) + 0.13 * envelope((t - 0.32) / 0.6, 0.35, 0.55);

/** He leans away to wind up, and over the throw. */
export const throwLean = (t: number): number =>
  -0.2 * envelope(t / 0.45, 0.5, 0.35) + 0.34 * envelope((t - 0.36) / 0.6, 0.35, 0.55);

/** A boot placed by a whole-body move, from the body's feet. */
export interface PosedFoot {
  x: number;
  y: number;
  z: number;
  pitch: number;
}
/** Hurdle: the left leg leads over the obstacle and reaches for the ground; the right trails,
 * folded out to the side. */
export function vaultFoot(foot: PosedFoot, left: boolean, t: number): void {
  if (left) {
    const up = smoothstep(0, 0.38, t),
      down = smoothstep(0.42, 0.9, t);
    foot.x = 0.11;
    foot.y = 0.66 * smoothstep(0, 0.2, t) - 0.66 * down;
    foot.z = lerp(0.12, 0.5, up) - 0.42 * down;
    foot.pitch = 0.5 * sin(PI * clamp01(t / 0.4)) - 0.35 * sin(PI * clamp01((t - 0.45) / 0.55));
  } else {
    const up = smoothstep(0.12, 0.55, t),
      down = smoothstep(0.66, 1, t);
    foot.x = -0.12 - 0.2 * sin(PI * clamp01((t - 0.2) / 0.7));
    foot.y = 0.68 * up - 0.66 * down;
    foot.z = lerp(-0.34, -0.22, up) + 0.3 * smoothstep(0.55, 1, t);
    foot.pitch = 0.9 * smoothstep(0, 0.3, t) - 0.6 * down;
  }
}

/** Climbing, per metre climbed: four 0.30 m rungs a cycle, as the motor is quick. Boots and fists
 * rest on their rungs, so they sink past the body at climbing speed, then reach for the next. */
const CYCLE = 1.2;
export const climbPhase = (travel: number): number => {
  const p = (travel / CYCLE) % 1;
  return p < 0 ? p + 1 : p;
};
/** Height above the lowest hold, and distance off the rung, for a limb resting `duty` of a cycle. */
function rungReach(p: number, duty: number, out: { rise: number; off: number }): void {
  const rest = duty * CYCLE;
  if (p < duty) {
    out.rise = rest - p * CYCLE;
    out.off = 0;
  } else {
    const w = (p - duty) / (1 - duty);
    out.rise = rest * smoothstep(0, 1, w);
    out.off = sin(PI * w);
  }
}
const _reach = { rise: 0, off: 0 };
export function climbFoot(foot: PosedFoot, left: boolean, p: number): void {
  rungReach((p + (left ? 0.25 : 0.75)) % 1, 0.5, _reach);
  foot.x = left ? 0.12 : -0.12;
  foot.y = 0.04 + _reach.rise;
  foot.z = 0.3 - 0.12 * _reach.off;
  foot.pitch = 0.3 * _reach.off - 0.12;
}
/** The right fist keeps the rifle. */
export function climbHand(
  left: boolean,
  p: number,
  out: { set(x: number, y: number, z: number): unknown }
): void {
  rungReach((p + (left ? 0.75 : 0.25)) % 1, 0.55, _reach);
  out.set(left ? 0.19 : -0.25, 1.1 + _reach.rise, (left ? 0.37 : 0.42) - 0.12 * _reach.off);
}
/** Lean of the climb toward the leg that stands. */
export const climbSway = (p: number): number => cos((p - 0.04) * 2 * PI);
