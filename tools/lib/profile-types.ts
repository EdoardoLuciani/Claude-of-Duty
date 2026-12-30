import type { combatLane } from './combat-fixture.ts';
import type { createCombatProfile } from './profile-combat.ts';

declare global {
  interface Window {
    __PROFILE__: { combatLane: typeof combatLane; create: typeof createCombatProfile };
  }
}
export interface FrameSample {
  i: number;
  at: number;
  dt: number | null;
  callbackAt: number;
  callbackIntervalMs: number | null;
  startAt: number;
  callbackLagMs: number;
  cpuMs: number;
  renderMs: number;
  /** First native pass start to last pass end; only with `--gpu`. */
  gpuMs?: number;
  gameMs: number;
  playerShots?: number;
  aiShots?: number;
  impacts?: number;
  weapon?: string;
  reloading?: boolean;
  nodeBuilders: number;
  calls: number;
  draws: number;
  geometries: number;
  textures: number;
}
export interface ProfileStage {
  id: string;
  phase: string;
  /** Null when only calls are counted. */
  ms: Float64Array | null;
  calls: Uint16Array;
}
export interface Distribution {
  p50: number;
  p95: number;
  p99: number;
  max: number;
}
