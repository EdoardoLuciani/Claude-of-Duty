/** How a soldier comes to recognise the player and for how long they hold on to the sight, what
 * they make of a sound, and what rattles them. The game and training (tools/squad-lab) share these
 * rules. */
import { TAU } from '../core/math.ts';
import type { Rng } from '../core/rng.ts';
import { type Contact, type EvidenceKind, note } from './evidence.ts';
import { acquireSeconds, COMBAT } from './tuning.ts';

/** Metres a sound from the edge of earshot may be misplaced by. */
const SOUND_ERROR = 6;
/** Metres the player's steps carry, and anything blowing up. */
export const STEP_LOUDNESS = { run: 24, walk: 11 } as const;
export const BLAST_LOUDNESS = 120;

export interface Watcher {
  /** 0 to 1: how far recognising the player has got. */
  awareness: number;
  /** 0 to 1: how ready this soldier is for the player to turn up. */
  alertness: number;
  /** Recognised, and not lost from sight for long. */
  hasTarget: boolean;
  targetVisible: boolean;
  /** Seconds since the player was visible, and since they were in view and recognised. */
  visualAge: number;
  unseen: number;
  /** What hits and blasts add up to: it spoils the aim and slows the soldier down. */
  suppression: number;
}

/** Whether a body this far off on each axis is noticed by someone facing `yaw` when nothing hides
 * it. */
export function inView(
  w: Readonly<Watcher>,
  yaw: number,
  dx: number,
  dy: number,
  dz: number
): boolean {
  const away = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (away >= COMBAT.viewRange) return false;
  const cone = w.hasTarget ? COMBAT.targetCone : COMBAT.viewCone - w.alertness * 0.25;
  return Math.sin(yaw) * dx + Math.cos(yaw) * dz > cone * away || away < COMBAT.closeAcquire;
}

/** `dt` seconds with the player visible `away` metres off, or null when they are not. Returns
 * whether that brought a recognised player into view after a while without. */
export function watch(w: Watcher, away: number | null, dt: number): boolean {
  w.visualAge += dt;
  w.unseen += dt;
  w.targetVisible = away !== null;
  if (away === null) {
    w.awareness = Math.max(0, w.awareness - dt * COMBAT.acquireDecay);
    if (w.visualAge > COMBAT.visualMemory) w.hasTarget = false;
    return false;
  }
  // Fast when expecting them and close, slow at a distance.
  w.awareness = Math.min(1, w.awareness + dt / acquireSeconds(away, w.alertness));
  w.visualAge = 0;
  w.alertness = 1;
  w.hasTarget ||= w.awareness >= 1;
  if (!w.hasTarget) return false;
  const first = w.unseen > COMBAT.resight;
  w.unseen = 0;
  return first;
}

/** Recognised, and in view right now. */
export const seeing = (w: Readonly<Watcher>): boolean => w.targetVisible && w.hasTarget;

/** A sound from x, y, z that carries `loudness` metres, `away` metres off. Returns whether it is
 * their latest contact now, somewhat misplaced. Hearing alone never grants a target. */
export function hear(
  w: Watcher & Contact,
  kind: EvidenceKind,
  loudness: number,
  away: number,
  x: number,
  y: number,
  z: number,
  rng: Pick<Rng, 'float'>
): boolean {
  if (away > loudness) return false;
  const strength = 1 - away / loudness;
  w.alertness = Math.max(w.alertness, Math.min(1, 0.35 + strength));
  if (w.awareness < 0.85) w.awareness = Math.min(0.85, w.awareness + strength * 0.5);
  const error = (1 - strength) * SOUND_ERROR,
    angle = rng.float() * TAU;
  return note(w, kind, 0, x + Math.cos(angle) * error, y, z + Math.sin(angle) * error);
}

/** A hit or a blast rattles them. */
export function suppress(w: Watcher, amount: number): void {
  w.suppression = Math.min(COMBAT.suppressMax, w.suppression + amount);
  w.alertness = 1;
}
/** `dt` seconds to get over it. */
export function recover(w: Watcher, dt: number): void {
  w.suppression = Math.max(0, w.suppression - COMBAT.suppressDecay * dt);
}
