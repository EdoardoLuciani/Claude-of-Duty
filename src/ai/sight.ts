/** What a soldier sees of the player. The game and training (tools/squad-lab) share these rules. */
import { SENSES } from './tuning.ts';

export interface Watcher {
  /** Whether the player is in front of them with nothing in the way. */
  inView: boolean;
  /** Seconds of that so far, up to what it takes to react; it fades as it built up. */
  looked: number;
  /** Whether that is long enough to react to. */
  hasTarget: boolean;
}

/** Whether a body this far off on each axis is in front of someone facing `yaw`. */
export function inView(yaw: number, dx: number, dy: number, dz: number): boolean {
  const away = Math.sqrt(dx * dx + dy * dy + dz * dz);
  return away < SENSES.range && Math.sin(yaw) * dx + Math.cos(yaw) * dz > SENSES.cone * away;
}

/** `dt` seconds with the player in view `away` metres off, or null when they are not. */
export function watch(w: Watcher, away: number | null, dt: number): void {
  w.inView = away !== null;
  if (away === null) {
    w.looked = Math.max(0, w.looked - dt);
    w.hasTarget = false;
    return;
  }
  const enough = SENSES.reaction + away * SENSES.reactionPerMetre;
  w.looked = Math.min(enough, w.looked + dt);
  w.hasTarget = w.looked >= enough;
}
