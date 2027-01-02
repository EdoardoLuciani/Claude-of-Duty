/** The numbers soldiers fight by. Difficulty is `SENSES.reaction`, `RIFLE.spread` and
 * `RIFLE.damage`. Retrain (tools/squad-lab) after changing SENSES, RIFLE or SNEAK_PACE. */
import { hasOwn } from '../core/guards.ts';

/** Actor scale per variant; every variant shares the rig. A wave takes them in turn. */
export const VARIANTS = { vanguard: 1, irregular: 0.985, breacher: 1.025 };
export type VariantName = keyof typeof VARIANTS;
export const VARIANT_NAMES = Object.keys(VARIANTS).filter((name): name is VariantName =>
  hasOwn(VARIANTS, name)
);

export const SENSES = {
  /** Metres a soldier sees, and the cosine of how far off their gaze. */
  range: 80,
  cone: 0.5,
  /** Seconds from the player coming into view to reacting, and more for each metre. */
  reaction: 0.3,
  reactionPerMetre: 0.0075,
  /** Metres a sound from the edge of earshot is misplaced by; closer ones by less. */
  misheard: 8,
} as const;

/** Metres the player's steps carry. */
export const STEP_LOUDNESS = { run: 24, walk: 11 } as const;

export const RIFLE = {
  damage: 17,
  /** Rounds a second, rounds in a magazine, and seconds to change it. */
  rate: 10.5,
  magazine: 30,
  reload: 2.35,
  /** Aim error of a rested rifle, 1-sigma radians. */
  spread: 0.004,
  /** What a shot adds, and each metre a second of moving; it fades over `settle` seconds. */
  kick: 0.006,
  moveSway: 0.0145,
  settle: 0.4,
  /** Cosine of how far off the gun may point and still fire. */
  aligned: 0.985,
  penetration: 0.9,
  range: 200,
  muzzleVelocity: 800,
  /** Rounds one long frame may owe (dt is clamped to 0.1 s). */
  perFrame: 3,
} as const;

/** Pace of a crouched soldier, as a share of a run. */
export const SNEAK_PACE = 0.5;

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

/** In-place bore error. `dir` is unit-length on entry. */
export function applySpread(
  dir: { x: number; y: number; z: number },
  rng: { gauss(): number },
  spread: number
): void {
  dir.x += rng.gauss() * spread;
  dir.y += rng.gauss() * spread;
  dir.z += rng.gauss() * spread;
  const m = Math.hypot(dir.x, dir.y, dir.z) || 1;
  dir.x /= m;
  dir.y /= m;
  dir.z /= m;
}
