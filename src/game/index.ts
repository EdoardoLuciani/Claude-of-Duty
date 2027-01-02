/** Survival score and HUD run state; AI owns wave spawning/progression.
 * Search assistance names only the building nearest the last enemy, never an exact marker.
 */

import type { AiSystem, WaveHudState } from '../ai/index.ts';
import type { EngineContext, SystemId } from '../core/context.ts';
import { isPlayerActor } from '../core/guards.ts';
import { Contacts } from './contacts.ts';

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
  declare contacts: Contacts;

  static readonly id = 'game';
  static readonly deps: SystemId[] = ['ai'];

  async init(ctx: EngineContext): Promise<void> {
    this.ctx = ctx;
    this.ai = ctx.get('ai');
    this.contacts = new Contacts(ctx, this.ai);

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
      const points = SCORE.elimination + (e.headshot ? SCORE.headshot : 0);
      this.kills++;
      this.addScore(points);
    });

    ctx.events.on('wave:complete', (e): void => {
      this.addScore(e.wave * SCORE.wave);
    });

    ctx.events.on('game:restart', (): void => this.reset());
  }

  addScore(points: number): void {
    if (points <= 0) return;
    this.score += points;
    this.ctx.events.emit('score:change', { delta: points });
  }

  reset(): void {
    this.score = 0;
    this.kills = 0;
    this.contacts.reset();
  }

  update(_dt: number, ctx: EngineContext): void {
    if (ctx.config.deterministic) return;
    if (ctx.get('player').dead) this.contacts.reset();
    else this.contacts.update();
  }

  /** Write the run's part of the HUD state. Polled by `ui` every lateUpdate. */
  fillHud(h: GameHudState): void {
    h.score = this.score;
    this.ai.fillHud(h);
  }
}
