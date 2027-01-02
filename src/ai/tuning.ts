/**
 * Combat accuracy, reaction and burst numbers.
 *
 * Unsuppressed, exposed, clear-LOS shooting is tuned here. Do not chase
 * miss rates by inflating hitboxes or damage, and do not grant knowledge
 * through walls. Accuracy windows are locked by tests/smoke/ai-accuracy.test.ts.
 */

import { hasOwn } from '../core/guards.ts';

/** Actor scale per variant; every variant shares the rig. A wave takes them in turn. */
export const VARIANTS = { vanguard: 1, irregular: 0.985, breacher: 1.025 };
export type VariantName = keyof typeof VARIANTS;
export const VARIANT_NAMES = Object.keys(VARIANTS).filter((name): name is VariantName =>
  hasOwn(VARIANTS, name)
);

export const COMBAT = {
  viewRange: 80,
  /** Cosine of how far off their gaze a calm soldier notices the player, and one with a target. */
  viewCone: Math.cos((50 * Math.PI) / 180),
  targetCone: -0.2,
  closeAcquire: 4.5,

  acquireBase: 0.31,
  acquirePerM: 0.0075,
  acquireCold: 0.28,
  acquireDecay: 0.35,

  /** Seconds after losing sight of the player that a soldier still has a target. */
  visualMemory: 3,
  /** Seconds after losing sight that a spray still goes where the player was. */
  suppressFireAge: 1.2,
  /** Seconds a heard gunshot outranks quieter sounds and passing rounds. */
  gunfireLock: 1.5,

  /** Cosine of how far off the gun may point and still fire. */
  aimDot: 0.985,
  aimIdleTrack: 3,
  aimChest: 0.05,
  aimWobble: 0.012,
  aimWobbleSuppress: 0.05,
  aimWobbleLat: 0.12,
  aimWobbleVert: 0.08,

  fireRate: 10.5,
  fireRateIrregular: 8.2,
  /** Catch-up bound for rounds owed by one long frame (dt is clamped to 0.1 s). */
  maxShotsPerFrame: 3,
  /** Seconds to change magazines. */
  reload: 2.35,
  reloadIrregular: 2.9,
  magSize: 30,
  damage: 17,
  penetration: 0.9,
  maxRange: 200,
  muzzleVelocity: 800,
  /** 1-sigma radians, multiplied by the sum of the shares below. */
  spread: 0.032,
  spreadY: 0.8,
  /** What widens it: a settled aim, recoil by the
   *  square of recent rounds (fading over `kickTime` s), per unit of suppression, and at firing
   *  pace, gone `settleTime` s after stopping. Deadly once still and wild on the run, so that
   *  stopping to shoot from afar beats running in; a cheaper `moveSpread` trains run-and-gun.
   *  Retrain (tools/squad-lab) after changing these. */
  settledSpread: 0.12,
  kickSpread: 0.04,
  kickTime: 0.5,
  suppressSpread: 0.15,
  moveSpread: 2,
  settleTime: 0.5,
  /** Metres per second while shooting on the move. */
  firingSpeed: 3,
  /** Seconds without the player in view before the next sight counts as a first one. */
  resight: 1,
  /** How unsteady that leaves a soldier, against 1 at firing pace. */
  firstSight: 0.05,

  burstMin: 3,
  burstMax: 7,
  burstGapMin: 0.45,
  burstGapMax: 1.35,
  burstGapSuppress: 0.5,
  firstBurstMin: 0.4,
  firstBurstMax: 1.4,

  /** What a hit adds to suppression, and a blast from its edge to its centre. */
  suppressHit: 0.35,
  suppressBlast: 1.4,
  suppressDecay: 0.55,
  suppressMax: 1.6,
} as const;

/** Pace of a crouched soldier, as a share of a run. Retrain (tools/squad-lab) after changing it. */
export const SNEAK_PACE = 0.5;
/** Seconds before a soldier who spots the player or comes under fire thinks again. */
export const REACTION = 0.2;

/** Rounds in a burst, and seconds from the start of one burst to the next. */
export type FireStyle = Readonly<
  Record<'burstMin' | 'burstMax' | 'burstGapMin' | 'burstGapMax', number>
>;
/** What a soldier chooses from: hold fire, aimed shots, bursts or a long spray.
 *  Retrain (tools/squad-lab) after changing these. */
export const FIRE_STYLES: readonly (FireStyle | null)[] = [
  null,
  { burstMin: 1, burstMax: 2, burstGapMin: 0.35, burstGapMax: 0.7 },
  COMBAT,
  { burstMin: 12, burstMax: 20, burstGapMin: 1.4, burstGapMax: 2.2 },
];

/** Seconds of active play before the first wave spawns. */
export const OPENING_WAVE_DELAY = 15;

/** Soldiers in each Survival wave. Repeat the last entry to cap the frame cost. */
export const SURVIVAL_WAVES = [1, 2, 3, 3, 4, 4, 5, 5, 6] as const;

/** Where a soldier may appear, metres: from the player, from a spawn point and from the others.
 *  Training (tools/squad-lab) starts fights at the same distances. */
export const WAVE_SPAWN = { near: 25, far: 70, spread: 25, apart: 6 } as const;

/** Enemy grenade launch/clearance, metres and seconds. */
export const GRENADE = Object.freeze({
  maxSpeed: 24,
  minSpeed: 8,
  rangeMargin: 0.95,
  landingTolerance: 0.2,
});

/** Seconds of continuous visibility before awareness reaches 1. */
export function acquireSeconds(dist: number, alertness: number): number {
  return COMBAT.acquireBase + dist * COMBAT.acquirePerM + (1 - alertness) * COMBAT.acquireCold;
}

/** In-place bore error. `dir` is unit-length on entry. */
export function applySpread(
  dir: { x: number; y: number; z: number },
  rng: { gauss(): number },
  spread: number
): void {
  dir.x += rng.gauss() * spread;
  dir.y += rng.gauss() * spread * COMBAT.spreadY;
  dir.z += rng.gauss() * spread;
  const m = Math.hypot(dir.x, dir.y, dir.z) || 1;
  dir.x /= m;
  dir.y /= m;
  dir.z /= m;
}
