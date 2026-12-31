/**
 * Intentional synthetic UI cues and the intel alarm. Physical sounds are
 * recordings played by WeaponSampleBank; do not synthesize missing assets.
 */

import type { Rng } from '../core/rng.ts';
import { ad, biquad, gain, hit, osc, series, sweep } from './dsp.ts';
import type { NoiseBank } from './dsp.ts';
import type { AudioVoice, CueOptions } from './types.ts';

/** One synth voice: start time and duration in seconds, optional lowpass in Hz. */
interface Tone {
  wave: OscillatorType;
  hz: number;
  at: number;
  dur: number;
  level: number;
  attack?: number;
  decay: number;
  lp?: number;
  q?: number;
}

/** One burst of filtered noise; times in seconds, band centre in Hz. */
interface Rustle {
  at: number;
  dur: number;
  level: number;
  from: number;
  to: number;
  q: number;
  attack: number;
}

/** Non-diegetic feedback. Short, dry, and deliberately synthetic. */
export function uiSound(
  actx: BaseAudioContext,
  bank: NoiseBank,
  rng: Rng,
  kind: string,
  o: CueOptions
): AudioVoice {
  const t0 = o.when;
  const out = gain(actx, 1);
  const lvl = o.level ?? 1;
  /** One oscillator voice into `out`; without `attack` the level is an instant hit. */
  const tone = ({ wave, hz, at, dur, level, attack, decay, lp, q }: Tone): void => {
    const source = osc(actx, wave, hz);
    const g = gain(actx, 0);
    const filter = lp === undefined ? null : biquad(actx, 'lowpass', lp, q);
    source.connect(g);
    if (filter) series(g, filter).connect(out);
    else g.connect(out);
    if (attack === undefined) hit(g.gain, at, level * lvl, decay);
    else ad(g.gain, at, level * lvl, attack, decay);
    source.start(at);
    source.stop(at + dur);
  };
  /** One band of noise moving `from` a pitch `to` another: cloth, foil and skin. */
  const cloth = ({ at, dur, level, from, to, q, attack }: Rustle): void => {
    const { node, offset } = bank.source('white', rng, 1);
    const filter = biquad(actx, 'bandpass', from, q);
    const g = gain(actx, 0);
    series(node, filter, g, out);
    sweep(filter.frequency, at, from, to, dur);
    ad(g.gain, at, level * lvl, attack, dur * 0.7);
    node.start(at, offset, dur * 2 + 0.05);
  };
  switch (kind) {
    case 'hitmarker': {
      tone({
        wave: 'square',
        hz: 2400,
        at: t0,
        dur: 0.06,
        level: 0.55,
        decay: 0.022,
        lp: 5200,
        q: 0.7,
      });
      break;
    }
    case 'headshot': {
      const o1 = osc(actx, 'square', 3200);
      const o2 = osc(actx, 'square', 4800);
      const g = gain(actx, 0);
      o1.connect(g);
      o2.connect(g);
      g.connect(out);
      hit(g.gain, t0, 0.34 * lvl, 0.05);
      o1.start(t0);
      o2.start(t0 + 0.03);
      o1.stop(t0 + 0.12);
      o2.stop(t0 + 0.14);
      break;
    }
    case 'kill': {
      for (let i = 0; i < 3; i++) {
        const t = t0 + i * 0.055;
        tone({
          wave: 'triangle',
          hz: 900 * Math.pow(1.5, i),
          at: t,
          dur: 0.2,
          level: 0.3,
          attack: 0.004,
          decay: 0.09,
        });
      }
      break;
    }
    case 'market_open': {
      // Radio click, then a short fifth — the tent set coming on.
      const { node: src, offset } = bank.source('white', rng, 0.9);
      const bp = biquad(actx, 'bandpass', 1800, 0.85);
      const g = gain(actx, 0);
      series(src, bp, g, out);
      ad(g.gain, t0, 0.42 * lvl, 0.005, 0.14);
      src.start(t0, offset, 0.35);
      tone({
        wave: 'triangle',
        hz: 294,
        at: t0 + 0.1,
        dur: 0.32,
        level: 0.16,
        attack: 0.006,
        decay: 0.18,
        lp: 2400,
        q: 0.8,
      });
      tone({
        wave: 'triangle',
        hz: 440,
        at: t0 + 0.2,
        dur: 0.32,
        level: 0.12,
        attack: 0.006,
        decay: 0.18,
        lp: 2400,
        q: 0.8,
      });
      break;
    }
    case 'market_close': {
      // Squelch: noise burst plus a falling tone as the set cuts out.
      const { node: src, offset } = bank.source('white', rng, 1.05);
      const bp = biquad(actx, 'bandpass', 1600, 0.8);
      const g = gain(actx, 0);
      series(src, bp, g, out);
      ad(g.gain, t0, 0.38 * lvl, 0.004, 0.12);
      src.start(t0, offset, 0.3);
      const o = osc(actx, 'square', 520);
      const og = gain(actx, 0);
      series(o, og, biquad(actx, 'lowpass', 1800, 0.7), out);
      sweep(o.frequency, t0, 520, 160, 0.18);
      ad(og.gain, t0, 0.14 * lvl, 0.004, 0.16);
      o.start(t0);
      o.stop(t0 + 0.28);
      break;
    }
    case 'market_hover': {
      tone({
        wave: 'square',
        hz: 1760,
        at: t0,
        dur: 0.06,
        level: 0.12,
        attack: 0.002,
        decay: 0.03,
        lp: 3600,
        q: 0.8,
      });
      break;
    }
    case 'market_deny': {
      tone({
        wave: 'sawtooth',
        hz: 138,
        at: t0,
        dur: 0.24,
        level: 0.32,
        attack: 0.005,
        decay: 0.12,
        lp: 640,
        q: 1.1,
      });
      tone({
        wave: 'sawtooth',
        hz: 104,
        at: t0 + 0.1,
        dur: 0.22,
        level: 0.22,
        attack: 0.005,
        decay: 0.12,
      });
      break;
    }
    case 'radio_open': {
      // Physical switch/static are required recordings; retain the functional tone.
      tone({
        wave: 'square',
        hz: 880,
        at: t0 + 0.11,
        dur: 0.17,
        level: 0.14,
        attack: 0.004,
        decay: 0.06,
      });
      break;
    }
    case 'radio_denied': {
      tone({
        wave: 'sawtooth',
        hz: 150,
        at: t0,
        dur: 0.32,
        level: 0.4,
        attack: 0.006,
        decay: 0.16,
        lp: 700,
        q: 1.2,
      });
      tone({
        wave: 'sawtooth',
        hz: 112,
        at: t0 + 0.14,
        dur: 0.28,
        level: 0.3,
        attack: 0.006,
        decay: 0.14,
      });
      break;
    }
    case 'radio_strike': {
      // Recorded transmission texture is composed with these acknowledgment tones.
      for (let i = 0; i < 2; i++) {
        const bt = t0 + 0.16 + i * 0.13;
        tone({
          wave: 'square',
          hz: 660 * Math.pow(1.35, i),
          at: bt,
          dur: 0.2,
          level: 0.26,
          attack: 0.004,
          decay: 0.09,
        });
      }
      break;
    }
    case 'bandage': {
      // Soft filtered swell when a bandage completes. Deliberately unpitched.
      const { node: src, offset } = bank.source('pink', rng, 0.9);
      const bp = biquad(actx, 'bandpass', 700, 1.1);
      const g = gain(actx, 0);
      series(src, bp, g, out);
      ad(g.gain, t0, 0.3 * lvl, 0.15, 0.45);
      src.start(t0, offset, 0.9);
      sweep(bp.frequency, t0, 500, 1900, 0.5);
      const o1 = osc(actx, 'sine', 420);
      const og = gain(actx, 0);
      series(o1, og, out);
      sweep(o1.frequency, t0, 380, 640, 0.45);
      ad(og.gain, t0, 0.12 * lvl, 0.14, 0.4);
      o1.start(t0);
      o1.stop(t0 + 0.8);
      break;
    }
    case 'heal:rip': {
      // Foil tearing: a rising hiss broken into irregular crackles.
      cloth({ at: t0, dur: 0.17, level: 0.5, from: 2600, to: 6800, q: 0.9, attack: 0.03 });
      for (let i = 0; i < 9; i++)
        cloth({
          at: t0 + 0.012 + i * 0.015 + rng.range(0, 0.008),
          dur: 0.014,
          level: rng.range(0.25, 0.75),
          from: rng.range(2800, 7200),
          to: 2400,
          q: 2.4,
          attack: 0.001,
        });
      break;
    }
    case 'heal:slap': {
      // Palm and pad onto the arm: a dull body hit, a wet slap and settling cloth.
      const thump = osc(actx, 'sine', 130);
      const body = gain(actx, 0);
      series(thump, body, out);
      sweep(thump.frequency, t0, 150, 52, 0.09);
      ad(body.gain, t0, 0.62 * lvl, 0.002, 0.1);
      thump.start(t0);
      thump.stop(t0 + 0.2);
      cloth({ at: t0, dur: 0.05, level: 0.85, from: 1500, to: 620, q: 0.7, attack: 0.001 });
      cloth({ at: t0 + 0.05, dur: 0.14, level: 0.16, from: 900, to: 420, q: 0.8, attack: 0.02 });
      break;
    }
    case 'heal:wrap': {
      // Cloth paying off the roll and dragging over the sleeve.
      cloth({ at: t0, dur: 0.3, level: 0.3, from: 700, to: 2300, q: 0.8, attack: 0.1 });
      cloth({ at: t0 + 0.19, dur: 0.1, level: 0.24, from: 2900, to: 1300, q: 1.1, attack: 0.012 });
      break;
    }
    case 'heal:cinch': {
      // Elastic cotton hauled tight: a snap, then a strained, stuttering creak.
      cloth({ at: t0, dur: 0.07, level: 0.6, from: 1100, to: 2600, q: 0.8, attack: 0.004 });
      for (let i = 0; i < 7; i++)
        cloth({
          at: t0 + 0.05 + i * 0.024,
          dur: 0.03,
          level: 0.34 - i * 0.03,
          from: 1500 + i * 190,
          to: 1700 + i * 190,
          q: 5,
          attack: 0.004,
        });
      break;
    }
    case 'heal:press': {
      // The closure bar hooks on: two hard clicks under a palm.
      cloth({ at: t0, dur: 0.045, level: 0.55, from: 1200, to: 520, q: 0.7, attack: 0.001 });
      for (const [after, hz] of [
        [0.006, 2100],
        [0.036, 2900],
      ])
        tone({
          wave: 'triangle',
          hz,
          at: t0 + after,
          dur: 0.04,
          level: 0.2,
          decay: 0.01,
          lp: 6000,
        });
      break;
    }
    case 'intel_beep': {
      // Short detector ping. One spatial voice, not a doubled UI alarm.
      const o1 = osc(actx, 'square', 740);
      const o2 = osc(actx, 'square', 1480);
      const lp = biquad(actx, 'lowpass', 2800, 0.7);
      const g = gain(actx, 0);
      o1.connect(g);
      o2.connect(g);
      series(g, lp).connect(out);
      ad(g.gain, t0, 0.24 * lvl, 0.004, 0.08);
      o1.start(t0);
      o2.start(t0);
      o1.stop(t0 + 0.16);
      o2.stop(t0 + 0.16);
      break;
    }
    case 'intel_call': {
      // Recorded receive texture is separate; keep all three useful rising beeps.
      for (let i = 0; i < 3; i++) {
        const bt = t0 + 0.08 + i * 0.16;
        tone({
          wave: 'square',
          hz: 720 * Math.pow(1.28, i),
          at: bt,
          dur: 0.18,
          level: 0.7,
          attack: 0.004,
          decay: 0.1,
        });
      }
      break;
    }
  }
  return { node: out, end: t0 + 0.9, send: 0 };
}

// Generated gain envelope only, shared per context; no recorded audio or timers.
const intelCadences = new WeakMap<BaseAudioContext, AudioBuffer>();

/** Fictional phone-alert-style cabinet alarm: fixed buzzy tones, not a sweep.
 * Intentionally NOT the real WEA pitches/cadence (853+960 Hz, long-short-short).
 * 740+880 Hz double pulses keep the urgent character but distinguish the game cue.
 * Reference: https://freesound.org/people/HVR_EAS/sounds/532937/
 * The mixer protects output; interruption kills the actual loop within 30 ms.
 */
export function intelSiren(actx: BaseAudioContext): { node: GainNode; stop(): void } {
  const now = actx.currentTime;
  const level = 0.22; // audible warning, not gunfire-level sustained energy
  const envelope = intelCadences.getOrInsertComputed(actx, (context): AudioBuffer => {
    const rate = context.sampleRate;
    const buffer = context.createBuffer(1, Math.round(rate * 1.5), rate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
      const t = i / rate;
      const pulse = t < 0.7 ? t : t - 0.7;
      // 0.5 s ON / 0.2 s OFF / 0.5 s ON / 0.3 s OFF, with click-free edges.
      data[i] = pulse >= 0.5 ? 0 : Math.min(1, pulse / 0.008, (0.5 - pulse) / 0.008);
    }
    return buffer;
  });
  const cadence = actx.createBufferSource();
  cadence.buffer = envelope;
  cadence.loop = true;
  const out = gain(actx, 0);
  const gate = gain(actx, 0);
  const filter = biquad(actx, 'lowpass', 3200, 0.8);
  const bed = gain(actx, 0.45);
  const low = osc(actx, 'square', 740);
  const high = osc(actx, 'square', 880);
  low.connect(bed);
  high.connect(bed);
  bed.connect(filter);
  filter.connect(gate);
  cadence.connect(gate.gain);
  gate.connect(out);
  out.gain.linearRampToValueAtTime(level, now + 0.01);
  low.start(now);
  high.start(now);
  cadence.start(now);
  const nodes = [low, high, cadence, bed, filter, gate, out];
  let stopped = false;
  cadence.onended = (): void => {
    for (const node of nodes) node.disconnect();
  };
  return {
    node: out,
    stop(): void {
      if (stopped) return;
      stopped = true;
      const when = actx.currentTime;
      out.gain.cancelScheduledValues(when);
      out.gain.setValueAtTime(when > now + 0.01 ? level : 0, when);
      out.gain.linearRampToValueAtTime(0, when + 0.025);
      low.stop(when + 0.03);
      high.stop(when + 0.03);
      cadence.stop(when + 0.03);
    },
  };
}
