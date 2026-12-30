/** Shared deterministic Web Audio primitives for live audio synthesis.
 * Inject RNG; build reusable noise buffers once. Each voice owns a top gain for teardown.
 */

import { clamp } from '../core/math.ts';
import type { Rng } from '../core/rng.ts';
import type { AudioVoice } from './types.ts';

type NoiseKind = 'white' | 'pink';
interface NoiseSource {
  node: AudioBufferSourceNode;
  offset: number;
}

/**
 * Fill a Float32Array with one of the classic noise colours.
 *  white  — flat spectrum, the raw material of cracks and hiss
 *  pink   — -3 dB/oct (Paul Kellet's economy filter), city beds, tails
 */
function fillNoise(out: Float32Array, kind: NoiseKind, rng: Rng): void {
  const n = out.length;
  switch (kind) {
    case 'pink': {
      let b0 = 0,
        b1 = 0,
        b2 = 0,
        b3 = 0,
        b4 = 0,
        b5 = 0,
        b6 = 0;
      for (let i = 0; i < n; i++) {
        const w = rng.signed();
        b0 = 0.99886 * b0 + w * 0.0555179;
        b1 = 0.99332 * b1 + w * 0.0750759;
        b2 = 0.969 * b2 + w * 0.153852;
        b3 = 0.8665 * b3 + w * 0.3104856;
        b4 = 0.55 * b4 + w * 0.5329522;
        b5 = -0.7616 * b5 - w * 0.016898;
        out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
        b6 = w * 0.115926;
      }
      break;
    }
    default:
      for (let i = 0; i < n; i++) out[i] = rng.signed();
  }
}

/**
 * A small library of long noise buffers. Voices take a random slice at a random
 * playback rate, which is what keeps automatic fire from sounding like a loop
 * while costing nothing at runtime.
 */
export class NoiseBank {
  actx: BaseAudioContext;
  buffers: Record<NoiseKind, AudioBuffer>;

  constructor(actx: BaseAudioContext, rng: Rng, seconds: number) {
    this.actx = actx;
    const make = (kind: NoiseKind): AudioBuffer => {
      const buf = actx.createBuffer(2, Math.floor(actx.sampleRate * seconds), actx.sampleRate);
      // Two decorrelated channels so wide beds get real stereo width.
      fillNoise(buf.getChannelData(0), kind, rng);
      fillNoise(buf.getChannelData(1), kind, rng);
      return buf;
    };
    this.buffers = { white: make('white'), pink: make('pink') };
  }

  /** A one-shot source reading from a random offset. Caller starts/stops it. */
  source(kind: NoiseKind, rng: Rng, rate: number, loop = false): NoiseSource {
    const node = this.actx.createBufferSource();
    const buf = this.buffers[kind];
    node.buffer = buf;
    node.playbackRate.value = rate;
    node.loop = loop;
    return { node, offset: rng.range(0, buf.duration * 0.7) };
  }
}

const FLOOR = 1e-4;

/** Instant-attack exponential decay — the workhorse for transients. */
export function hit(param: AudioParam, t0: number, peak: number, decay: number): void {
  const p = Math.max(peak, FLOOR * 4);
  param.setValueAtTime(p, t0);
  param.exponentialRampToValueAtTime(FLOOR, t0 + decay);
  param.setValueAtTime(0, t0 + decay + 0.002);
}

/** Attack/decay with an exponential contour on both halves. */
export function ad(
  param: AudioParam,
  t0: number,
  peak: number,
  attack: number,
  decay: number
): void {
  const p = Math.max(peak, FLOOR * 4);
  param.setValueAtTime(FLOOR, t0);
  if (attack > 0.0008) param.exponentialRampToValueAtTime(p, t0 + attack);
  else param.setValueAtTime(p, t0 + 0.0004);
  param.exponentialRampToValueAtTime(FLOOR, t0 + attack + decay);
  param.setValueAtTime(0, t0 + attack + decay + 0.002);
}

/** Stop all automation at `time`, keeping the value reached so far, so a new envelope never jumps. */
export function holdParam(param: AudioParam, time: number): void {
  const value = param.value;
  param.cancelScheduledValues(time);
  param.setValueAtTime(value, time);
}

/** Exponential parameter sweep, guarded against zero/negative targets. */
export function sweep(param: AudioParam, t0: number, from: number, to: number, dur: number): void {
  param.setValueAtTime(Math.max(from, 1e-3), t0);
  param.exponentialRampToValueAtTime(Math.max(to, 1e-3), t0 + Math.max(dur, 0.001));
}

export function biquad(
  actx: BaseAudioContext,
  type: BiquadFilterType,
  freq: number,
  Q = Math.SQRT1_2
): BiquadFilterNode {
  const f = actx.createBiquadFilter();
  f.type = type;
  f.frequency.value = clamp(freq, 10, Math.min(20000, actx.sampleRate * 0.48));
  f.Q.value = Q;
  return f;
}

export function gain(actx: BaseAudioContext, value: number): GainNode {
  const g = actx.createGain();
  g.gain.value = value;
  return g;
}

export function osc(actx: BaseAudioContext, type: OscillatorType, freq: number): OscillatorNode {
  const o = actx.createOscillator();
  o.type = type;
  o.frequency.value = freq;
  return o;
}

/** One top gain over layers that share a clock; it ends with the last of them. */
export function mixLayers(
  actx: BaseAudioContext,
  level: number,
  send: number,
  layers: AudioVoice[]
): AudioVoice {
  const node = gain(actx, level);
  let end = 0;
  for (const layer of layers) {
    layer.node.connect(node);
    end = Math.max(end, layer.end);
  }
  return { node, end, send };
}

const chain = (prev: AudioNode, node: AudioNode): AudioNode => {
  prev.connect(node);
  return node;
};

/** Connect a list of nodes head-to-tail; returns the last one. */
export function series(...nodes: [AudioNode, ...AudioNode[]]): AudioNode {
  return nodes.reduce(chain);
}

/** Air absorption: how much high end survives `dist` metres of atmosphere. */
export function airCutoff(dist: number): number {
  // ~ -1.5 dB/100 m at 1 kHz, far more at 8 kHz. Tuned by ear against real
  // long-range gunfire recordings: 50 m still bright, 300 m is all boom.
  return clamp(20500 / (1 + dist * 0.055), 260, 20000);
}
