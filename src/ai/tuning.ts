/**
 * Combat accuracy, reaction and burst numbers.
 *
 * Unsuppressed, exposed, clear-LOS shooting is tuned here. Do not chase
 * miss rates by inflating hitboxes or damage, and do not grant knowledge
 * through walls. Accuracy windows are locked by tests/smoke/ai-accuracy.test.ts.
 */

export const COMBAT = {
  viewRange: 80,
  viewConeDeg: 100,
  closeAcquire: 4.5,

  acquireMin: 0.12,
  acquireBase: 0.16,
  acquirePerM: 0.0075,
  acquireCold: 0.28,
  /** Extra seconds a learned soldier takes to notice the player. */
  learnedAcquire: 0.15,
  acquireDecay: 0.35,

  aimTrack: 6,
  /** Cosine of how far off the gun may point and still fire, and for learned soldiers. */
  aimDot: 0.72,
  learnedAimDot: 0.985,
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
  muzzleVelocity: 800,
  /** 1-sigma radians: ~0.32 m at 10 m, ~0.80 m at 25 m, ~1.6 m at 50 m. */
  spread: 0.032,
  spreadY: 0.8,
  suppressSpread: 1.5,
  /** Learned squads multiply `spread` by the sum of these: a settled aim, recoil by the
   *  square of recent rounds (fading over `kickTime` s), per unit of suppression, and at firing
   *  pace, gone `settleTime` s after stopping. Deadly once still and wild on the run, so that
   *  stopping to shoot from afar beats running in; a cheaper `moveSpread` trains run-and-gun.
   *  tools/squad-lab trains with the same numbers. */
  settledSpread: 0.12,
  kickSpread: 0.04,
  kickTime: 0.5,
  learnedSuppressSpread: 0.15,
  moveSpread: 2,
  settleTime: 0.5,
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

  suppressDecay: 0.55,
  suppressMax: 1.6,
} as const;

/** Eye height of a crouched learned soldier (m), also used to bake what they can see. */
export const CROUCHED_EYE = 1.02;

/** Rounds in a burst, and seconds from the start of one burst to the next. */
export type FireStyle = Readonly<
  Record<'burstMin' | 'burstMax' | 'burstGapMin' | 'burstGapMax', number>
>;
/** What a learned soldier chooses from: hold fire, aimed shots, bursts or a long spray.
 *  tools/squad-lab trains with the same numbers. */
export const LEARNED_FIRE: readonly (FireStyle | null)[] = [
  null,
  { burstMin: 1, burstMax: 2, burstGapMin: 0.35, burstGapMax: 0.7 },
  COMBAT,
  { burstMin: 12, burstMax: 20, burstGapMin: 1.4, burstGapMax: 2.2 },
];

/** Seconds of active play before the first wave spawns. */
export const OPENING_WAVE_DELAY = 15;

/** Survival wave compositions in order. Repeat the last entry to cap the frame cost. */
export const SURVIVAL_WAVES = [
  { squads: 1, perSquad: 1 },
  { squads: 1, perSquad: 2 },
  { squads: 1, perSquad: 3 },
  { squads: 1, perSquad: 3 },
  { squads: 1, perSquad: 4 },
  { squads: 1, perSquad: 4 },
  { squads: 1, perSquad: 5 },
  { squads: 1, perSquad: 5 },
  { squads: 1, perSquad: 6 },
] as const;
/** The same for learned soldiers, who are far harder one by one. */
export const LEARNED_WAVES = [1, 2, 3, 3, 4, 4, 5, 5, 6].map(
  (perSquad): { squads: number; perSquad: number } => ({ squads: 1, perSquad })
);

/** Where a squad may appear, metres: from the player, from a spawn point and from other squads.
 *  tools/squad-lab trains with the same distances. */
export const WAVE_SPAWN = { near: 25, far: 70, spread: 25, apart: 6 } as const;

/** Enemy grenade launch/clearance, metres and seconds. */
export const GRENADE = Object.freeze({
  maxSpeed: 24,
  minSpeed: 8,
  rangeMargin: 0.95,
  landingTolerance: 0.2,
});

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

/** A soldier this close to its cover point is in cover (m). */
export const COVER_ARRIVE = 0.25;
/** Seconds before asking again after a failed path, and the longest such wait. */
export const PATH_FAIL_WAIT = 0.35;
export const PATH_FAIL_WAIT_MAX = 2.5;
