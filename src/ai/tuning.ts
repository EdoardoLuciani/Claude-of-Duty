/**
 * Combat accuracy, reaction and burst numbers.
 *
 * Unsuppressed, exposed, clear-LOS shooting is tuned here. Do not chase
 * miss rates by inflating hitboxes or damage, and do not grant knowledge
 * through walls. Accuracy windows are locked by tests/smoke/smoke-ai-accuracy.ts.
 */

import {
  BASE_ATTACHMENTS,
  buildDef,
  fittedMuzzleModel,
  type MuzzleGas,
  type MuzzleId,
} from '../weapons/attachment-rules.ts';
import { isWeaponId, type WeaponId } from '../weapons/defs.ts';

export interface Direction3 {
  x: number;
  y: number;
  z: number;
}

export interface GaussianSource {
  gauss(): number;
}

export const COMBAT = {
  viewRange: 80,
  viewConeDeg: 100,
  closeAcquire: 4.5,

  acquireMin: 0.12,
  acquireBase: 0.16,
  acquirePerM: 0.0075,
  acquireCold: 0.28,
  acquireDecay: 0.35,

  aimTrack: 6,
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
  magSize: 30,
  damage: 17,
  penetration: 0.9,
  maxRange: 200,
  /** The soldiers' M4 round's quadratic air drag (1/m). */
  dragK: buildDef('rifle', BASE_ATTACHMENTS).dragK,
  muzzleVelocity: 800,
  /** 1-sigma radians: ~0.32 m at 10 m, ~0.80 m at 25 m, ~1.6 m at 50 m. */
  spread: 0.032,
  spreadY: 0.8,
  suppressSpread: 1.5,

  burstMin: 3,
  burstMax: 7,
  burstGapMin: 0.45,
  burstGapMax: 1.35,
  burstGapSuppress: 0.5,
  firstBurstMin: 0.4,
  firstBurstMax: 1.4,

  suppressDecay: 0.55,
  suppressMax: 1.6,
} as const;

/** Seconds of active play before the first wave spawns. */
export const OPENING_WAVE_DELAY = 15;

/** Survival wave compositions in order. Repeat the last entry to cap the frame cost. */
export const SURVIVAL_WAVES = [
  { squads: 1, perSquad: 3 },
  { squads: 2, perSquad: 2 },
  { squads: 2, perSquad: 3 },
  { squads: 2, perSquad: 3 },
  { squads: 2, perSquad: 4 },
  { squads: 2, perSquad: 4 },
  { squads: 3, perSquad: 3 },
  { squads: 3, perSquad: 3 },
  { squads: 3, perSquad: 4 },
] as const;

/** Enemy grenade launch/clearance, metres and seconds. */
export const GRENADE = Object.freeze({
  maxSpeed: 24,
  minSpeed: 8,
  rangeMargin: 0.95,
  radius: 0.05,
  landingTolerance: 0.2,
});

/** How far soldiers hear a `weapon:fire` (m). Built definitions carry their computed
 * `hearingRange`; compact descriptors without one are resolved from their id and muzzle
 * gas through the same build, so hearing never falls back to a per-device table. */
export function hearingRangeFor(
  weapon: { id?: unknown; muzzleGas?: MuzzleGas; hearingRange?: number } | string | null
): number {
  if (typeof weapon === 'object' && weapon !== null && weapon.hearingRange !== undefined)
    return weapon.hearingRange;
  const rawId = typeof weapon === 'string' ? weapon : weapon?.id;
  const id: WeaponId = isWeaponId(rawId) ? rawId : 'rifle';
  const muzzleGas: MuzzleGas =
    typeof weapon === 'object' && weapon !== null ? (weapon.muzzleGas ?? 'open') : 'open';
  const muzzle: MuzzleId | null =
    muzzleGas === 'trapped' ? 'suppressor' : muzzleGas === 'ported' ? 'm4_72' : null;
  return buildDef(id, {
    ...BASE_ATTACHMENTS,
    muzzle: fittedMuzzleModel(id, muzzle) ? muzzle : null,
  }).hearingRange;
}

// Tactical policy, separate from the locked weapon/acquisition baseline.
export const TACTICS = {
  visualMemory: 3,
  gunfireLock: 1.5,
  impactInterval: 0.12,
  observationProbes: 24,
  observationRadii: [4, 10, 18],
  observationTravel: 32,
  firingStepRadii: [1.2, 2.5, 5],
  firingStepTravel: 5.5,
  firingStepTime: 5,
  firingStepSpeed: 2.5,
  firingPositionRadius: 0.65,
  blockedFireTime: 0.9,
  firingLaneSettle: 0.25,
  positionRetry: 3,
  suppressFireAge: 1.2,
  closeEngage: 12,
  closeRelease: 16,
  engageHold: 0.6,
  engageLostGrace: 0.35,
  engageCooldown: 0.6,
  strongSuppression: 1.15,
  suppressionRelease: 0.45,
  suppressedMoveSpeed: 3,
  peekSuppressionScale: 0.75,
  coverCandidates: 8,
  coverSpacing: 1.5,
  coverTravel: 26,
  coverReplaceTravel: 12,
  coverDetourRatio: 2.5,
  coverDetourSlack: 4,
  failedCoverAge: 8,
  failedCoverRadius: 2,
  failedThreatMove: 4,
  peekReachTime: 2.5,
  peekFireTime: 1.6,
  peekSettleTime: 0.35,
  peekMargin: 0.16,
  muzzleForward: 0.6,
  muzzleSide: 0.15,
  muzzleDrop: 0.35,
  pressureCheck: 0.4,
  elevatedCheck: 3,
  elevatedContactAge: 3,
  elevatedSupportGrace: 3,
  elevatedMinHeight: 2.4,
  elevatedTravel: 38,
  elevatedPathMax: 70,
  elevatedTimeMax: 30,
} as const;

/** Seconds of continuous visibility before awareness reaches 1. */
export function acquireSeconds(dist: number, alertness: number): number {
  return Math.max(
    COMBAT.acquireMin,
    COMBAT.acquireBase + dist * COMBAT.acquirePerM + (1 - alertness) * COMBAT.acquireCold
  );
}

/** In-place bore error. `dir` is unit-length on entry. */
export function applySpread(
  dir: Direction3,
  rng: GaussianSource,
  spread: number,
  yScale: number = COMBAT.spreadY
): void {
  dir.x += rng.gauss() * spread;
  dir.y += rng.gauss() * spread * yScale;
  dir.z += rng.gauss() * spread;
  const m = Math.hypot(dir.x, dir.y, dir.z) || 1;
  dir.x /= m;
  dir.y /= m;
  dir.z /= m;
}
