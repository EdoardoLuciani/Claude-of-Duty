/**
 * Last-enemy search assist: a 45° compass sector after a quiet stretch.
 * Contact windows match src/ai/contact.ts (LOS_GRACE / FIRE_TTL). Tick with
 * gameplay elapsed time so pause/shop (scale = 0) cannot advance the timer.
 */
import { FIRE_TTL, LOS_GRACE } from '../ai/contact.ts';

export const SEARCH_ASSIST = Object.freeze({
  remainingMax: 2,
  quietSeconds: 30,
  repeatSeconds: 15,
});

const SECTORS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

export interface SearchState {
  quietSince: number;
  lastCueAt: number;
}

export interface SearchAgent {
  alive: boolean;
  staged?: unknown; // Only truthiness matters to search-assist eligibility.
  silentDeath?: boolean;
  team: number;
  lastSeen: number;
  lastFired: number;
  position: { x: number; z: number };
}

export interface SearchOrigin {
  x: number;
  z: number;
}

export interface SearchCue {
  bearing: number;
  sector: (typeof SECTORS)[number];
  remaining: number;
}

export function resetSearchState(state: SearchState): void {
  state.quietSince = -1;
  state.lastCueAt = -1;
}

/** Scan wave enemies and maybe emit a cue. `now` is ctx.time.elapsed. */
export function tickSearchAssist(
  state: SearchState,
  now: number,
  agents: readonly SearchAgent[],
  origin: SearchOrigin
): SearchCue | null {
  let remaining = 0;
  let contact = false;
  let bestDx = 0;
  let bestDz = 0;
  let best = Infinity;
  const ox = origin.x;
  const oz = origin.z;
  for (const a of agents) {
    if (!a.alive || a.staged || a.silentDeath || a.team === 0) continue;
    remaining++;
    if (now - a.lastSeen < LOS_GRACE || now - a.lastFired < FIRE_TTL) {
      contact = true;
    }
    const dx = a.position.x - ox;
    const dz = a.position.z - oz;
    const d = dx * dx + dz * dz;
    if (d < best) {
      best = d;
      bestDx = dx;
      bestDz = dz;
    }
  }
  if (remaining <= 0 || remaining > SEARCH_ASSIST.remainingMax || contact) {
    resetSearchState(state);
    return null;
  }
  if (state.quietSince < 0) state.quietSince = now;
  if (now - state.quietSince < SEARCH_ASSIST.quietSeconds) return null;
  if (state.lastCueAt >= 0 && now - state.lastCueAt < SEARCH_ASSIST.repeatSeconds) return null;
  state.lastCueAt = now;
  // 0 = north (−Z), clockwise. At the origin there is no direction.
  const octant =
    best < 1e-8 || best === Infinity
      ? 0
      : (Math.round(Math.atan2(bestDx, -bestDz) / (Math.PI / 4)) + 8) % 8;
  return { bearing: octant * 45, sector: SECTORS[octant], remaining };
}
