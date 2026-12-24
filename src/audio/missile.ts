import type { Rng } from '../core/rng.ts';
import { biquad, gain, type NoiseBank } from './dsp.ts';
import type { SpatialField } from './spatial.ts';

export const MISSILE_MIX = {
  gain: 3,
  send: 0.08,
  priority: 0.65,
  /** Motor roar: pink noise below this corner; distance dulls it further. */
  cutoff: 2600,
  fadeIn: 0.35,
  fadeOut: 0.08,
  pauseFade: 0.08,
  positionSmooth: 0.035,
} as const;
export interface MissilePosition {
  x: number;
  y: number;
  z: number;
}
type MissileEmitter = NonNullable<ReturnType<SpatialField['acquire']>>;

/** One rocket-motor roar in the existing tracked spatial pool. No timers/fetches. */
export class MissileVoice {
  actx: BaseAudioContext;
  emitter: MissileEmitter;
  source: AudioBufferSourceNode;
  tone: BiquadFilterNode;
  node: GainNode;
  startTime: number;
  ended = false;
  stopping = false;
  paused = false;

  constructor(
    actx: BaseAudioContext,
    field: SpatialField,
    emitter: MissileEmitter,
    bank: NoiseBank,
    rng: Rng,
    when: number
  ) {
    this.actx = actx;
    this.emitter = emitter;
    this.startTime = when;
    this.node = gain(actx, 0);
    const source = bank.source('pink', rng, 1, true);
    this.source = source;
    this.tone = biquad(actx, 'lowpass', MISSILE_MIX.cutoff, 0.5);
    source.connect(this.tone);
    this.tone.connect(this.node);
    field.hold(emitter, this.node, Infinity);
    this.source.onended = (): void => this._finish();
    this.node.gain.setValueAtTime(0, when);
    this.node.gain.linearRampToValueAtTime(1, when + MISSILE_MIX.fadeIn);
    try {
      source.start(when, source._offset);
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  move(position: MissilePosition, paused = false): void {
    if (this.stopping || this.ended || !Number.isFinite(position.x + position.y + position.z))
      return;
    this.emitter.moveTo(position.x, position.y, position.z, MISSILE_MIX.positionSmooth);
    this.setPaused(paused);
  }

  setPaused(paused: boolean): void {
    if (this.ended || this.stopping || paused === this.paused) return;
    this.paused = paused;
    this._fade(paused ? 0 : 1, MISSILE_MIX.pauseFade);
  }

  _fade(level: number, seconds: number): void {
    const now = this.actx.currentTime;
    const current = this.node.gain.value;
    this.node.gain.cancelScheduledValues(now);
    this.node.gain.setValueAtTime(current, now);
    const start = level > 0 ? Math.max(now, this.startTime) : now;
    if (start > now) this.node.gain.setValueAtTime(current, start);
    this.node.gain.linearRampToValueAtTime(level, start + seconds);
  }

  stop(): void {
    if (this.stopping || this.ended) return;
    this.stopping = true;
    this._fade(0, MISSILE_MIX.fadeOut);
    this.source.stop(this.actx.currentTime + MISSILE_MIX.fadeOut);
    // Keep the fade in the pool's normal finite retirement path. A stolen slot
    // cannot be detached by our later onended callback (identity checked below).
    this.emitter.tracked = false;
    this.emitter.endTime = this.actx.currentTime + MISSILE_MIX.fadeOut + 0.02;
  }

  _finish(): void {
    if (this.ended) return;
    this.ended = true;
    this.source.onended = null;
    this.source.disconnect();
    this.tone.disconnect();
    this.node.disconnect();
    if (this.emitter.attached === this.node) this.emitter.detach();
  }

  /** Immediate shutdown for graph disposal/terminal errors, even during a fade. */
  dispose(): void {
    if (this.ended) return;
    try {
      this.source.stop();
    } catch {
      /* source may not have started */
    }
    this._finish();
  }
}
