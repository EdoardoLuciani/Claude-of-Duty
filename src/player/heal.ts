/**
 * Player-activated bandage: inventory, hold-to-heal timer, cancel/complete.
 * Gameplay is authoritative — the viewmodel follows progress and never heals.
 */

import type { EngineEventMap } from '../core/events.ts';
import type { Input } from '../core/input.ts';
import type { PlayerSystem } from './index.ts';
import { HEALING } from './tuning.ts';

type HealPayload = EngineEventMap['player:heal'];

export interface HealHudState {
  bandages: number;
  healing: boolean;
  healProgress: number;
}

export class HealController {
  declare player: PlayerSystem;

  bandages: number = HEALING.startCount;
  active: boolean = false;
  progress: number = 0;
  elapsed: number = 0;
  _payload: HealPayload = {
    phase: 'start',
    amount: 0,
    health: 0,
    bandages: HEALING.startCount,
    reason: '',
  };

  constructor(player: PlayerSystem) {
    this.player = player;
  }

  reset(): void {
    this.cancel('reset');
    this.bandages = HEALING.startCount;
  }

  /** @returns {number} bandages actually added */
  add(n: number): number {
    const want = Math.max(0, Math.floor(n));
    if (want <= 0) return 0;
    const before = this.bandages;
    this.bandages = Math.min(HEALING.maxCount, this.bandages + want);
    return this.bandages - before;
  }

  fillHud(h: HealHudState): void {
    h.bandages = this.bandages;
    h.healing = this.active;
    h.healProgress = this.progress;
  }

  canStart(): boolean {
    const p = this.player;
    const hp = p.health;
    if (this.active || !p.controlEnabled || hp.dead) return false;
    if (hp.value >= hp.max - 0.01 || this.bandages <= 0) return false;
    return !this._motionCancel();
  }

  tryStart(): boolean {
    if (!this.canStart() || !this.player.ctx.get('weapons').beginHeal()) {
      this._sfx('market_deny', 0.7);
      return false;
    }
    this.active = true;
    this.progress = 0;
    this.elapsed = 0;
    this._emit('start');
    return true;
  }

  cancel(reason: string): void {
    if (!this.active) return;
    this._stop();
    this.player.ctx.get('weapons').endHeal();
    this._emit('cancel', 0, reason);
  }

  complete(): void {
    const applied = this.player.health.heal(HEALING.amount);
    this.bandages--;
    this._stop();
    this.player.ctx.get('weapons').endHeal();
    this._sfx('bandage', 0.9);
    this._emit('complete', applied, 'complete');
  }

  update(dt: number): void {
    const p = this.player;
    const input = p.ctx.input;
    const live = p.controlEnabled && !p.health.dead && !input.frozen && input.enabled;

    if (this.active) {
      if (!live) {
        this.cancel('interrupt');
        return;
      }
      if (!input.action('heal')) {
        this.cancel('release');
        return;
      }
      if (this._motionCancel()) {
        this.cancel('move');
        return;
      }
      this.elapsed += dt;
      this.progress = Math.min(1, this.elapsed / HEALING.duration);
      p.ctx.get('weapons').setHealProgress(this.progress);
      if (this.progress >= 1) {
        if (this._busyInput(input)) this.cancel('interrupt');
        else this.complete();
      }
      return;
    }

    if (live && input.actionPressed('heal')) this.tryStart();
  }

  _stop(): void {
    this.active = false;
    this.progress = 0;
    this.elapsed = 0;
  }

  _motionCancel(): boolean {
    const p = this.player;
    return p.sprinting || p.sliding || p.mantling || p.airborne || p.movement.jumped;
  }

  /** Combat/pause requests on this frame — player.update runs before weapons/ui. */
  _busyInput(input: Input): boolean {
    return (
      input.fire ||
      input.firePressed ||
      input.ads ||
      input.actionPressed('reload') ||
      input.actionPressed('grenade') ||
      input.actionPressed('radio') ||
      input.actionPressed('pause') ||
      input.actionPressed('inspect') ||
      input.actionPressed('slot1') ||
      input.actionPressed('slot2') ||
      input.wheel !== 0
    );
  }

  _sfx(id: string, gain: number): void {
    this.player.ctx.get('audio').ui(id, gain);
  }

  _emit(phase: HealPayload['phase'], amount = 0, reason = ''): void {
    const p = this._payload;
    p.phase = phase;
    p.amount = amount;
    p.health = this.player.health.value;
    p.bandages = this.bandages;
    p.reason = reason;
    this.player.ctx.events.emit('player:heal', p);
  }
}
