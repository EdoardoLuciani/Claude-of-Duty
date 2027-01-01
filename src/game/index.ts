/** Survival score and HUD run state; AI owns wave spawning/progression.
 * Search assistance names only the building nearest the last enemy, never an exact marker.
 */

import type { AiSystem, WaveHudState } from '../ai/index.ts';
import type { EngineContext, SystemId } from '../core/context.ts';
import { isPlayerActor } from '../core/guards.ts';
import type { SearchState } from './search-assist.ts';
import { resetSearchState, tickSearchAssist } from './search-assist.ts';

interface GameHudState extends WaveHudState {
  score: number;
}

/** Points per event; the wave banner announces the same value. */
export const SCORE = Object.freeze({
  elimination: 100,
  headshot: 50,
  wave: 250,
});

export class GameSystem {
  declare ctx: EngineContext;
  declare ai: AiSystem;
  score: number = 0;
  kills: number = 0;
  _search: SearchState = { quietSince: -1, lastCueAt: -1 };

  static readonly id = 'game';
  static readonly deps: SystemId[] = ['ai'];

  async init(ctx: EngineContext): Promise<void> {
    this.ctx = ctx;
    this.ai = ctx.get('ai');

    // AI handles damage first (the dependency guarantees listener order) and
    // marks the shared payload `killed` when this hit actually ended the actor.
    ctx.events.on('damage:dealt', (e): void => {
      const target = e.target;
      if (
        !e.killed ||
        !target ||
        typeof target !== 'object' ||
        isPlayerActor(target) ||
        !isPlayerActor(e.source)
      )
        return;
      // Staged actors and the visual player corpse are not gameplay enemies.
      if (('staged' in target && target.staged) || ('silentDeath' in target && target.silentDeath))
        return;
      const points = SCORE.elimination + (e.headshot ? SCORE.headshot : 0);
      this.kills++;
      this.addScore(points, e.headshot ? 'headshot' : 'elimination');
    });

    ctx.events.on('wave:complete', (e): void => {
      this.addScore(e.wave * SCORE.wave, 'wave');
    });

    ctx.events.on('game:restart', (): void => this.reset());
  }

  addScore(points: number, reason: string): void {
    if (points <= 0) return;
    this.score += points;
    this.ctx.events.emit('score:change', {
      score: this.score,
      delta: points,
      reason,
      kills: this.kills,
    });
  }

  reset(): void {
    this.score = 0;
    this.kills = 0;
    resetSearchState(this._search);
    this.ctx.events.emit('score:change', {
      score: 0,
      delta: 0,
      reason: 'restart',
      kills: 0,
    });
  }

  /** Quiet-survivor search cue. Uses elapsed time so pause/shop cannot advance it. */
  update(_dt: number, ctx: EngineContext): void {
    if (ctx.config.deterministic) return;
    const player = ctx.get('player');
    if (player.dead) {
      resetSearchState(this._search);
      return;
    }
    const cue = tickSearchAssist(this._search, ctx.time.elapsed, this.ai.agents, player.position);
    if (!cue) return;
    const { x, z } = cue.position;
    ctx.events.emit('hud:search', {
      bearing: cue.bearing,
      building: ctx.get('world').queries.nearestBuilding(x, z),
      remaining: cue.remaining,
    });
  }

  /** Write the run's part of the HUD state. Polled by `ui` every lateUpdate. */
  fillHud(h: GameHudState): void {
    h.score = this.score;
    this.ai.fillHud(h);
  }
}
