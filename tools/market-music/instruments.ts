/** Studio-grade physically modeled & analog instruments for offline market music baking:
 *  - Double-course Levantine Oud (cubic fractional waveguide + cedar body + stereo room mic)
 *  - Fingerpicked Acoustic Nylon-Steel Guitar (left-stage organic counterpoint to the Oud)
 *  - Dark Velvet String Orchestra Section (wide stereo celli/violas/violins — true 2-part harmony)
 *  - Dark Muted Cinema Brass / French Horn Swells (2x-oversampled Moog ladder warmth)
 *  - Vintage Felt-Rhodes Suitcase EP (wide stereo keyboard staging + control-rate autopan)
 *  - Analog Moog Sub & Pulse Bass (dead-center mono sub + oversampled ladder grit + sidechain)
 *  - Dark Modular Tactical Arp (Sarah Schachner / MW2019 syncopated sequencer)
 *  - Wide Cinematic Analog Horizon Pad & Ethereal Glass-Harmonic Shimmer
 *  - AAA Tactical & Middle Eastern Percussion Ensemble (kick, war-drum/taiko, bendir, darbuka,
 *    stereo-slap hybrid snare, 6-oscillator bronze metallic hi-hats/cymbals, tactical clicks)
 */

import { clamp, clamp01, lerp, smoothstep, TAU } from '../../src/core/math.ts';
import type { Rng } from '../../src/core/rng.ts';
import {
  blepPulse,
  blepSaw,
  fastSin,
  fastTanh,
  midiToHz,
  MoogLadder,
  nextPow2,
  SvfFilter,
} from './dsp.ts';

const BRONZE_HAT_RATIOS = [1.0, 1.342, 1.231, 1.653, 1.952, 2.152] as const;

export interface MusicStems {
  sr: number;
  dryL: Float32Array;
  dryR: Float32Array;
  revL: Float32Array;
  revR: Float32Array;
  dlyL: Float32Array;
  dlyR: Float32Array;
  kickDuck: Float32Array;
}

export interface StringNote {
  midi: number;
  startSec: number;
  durSec: number;
  vel: number;
  slideFromMidi?: number | undefined;
  slideSec?: number | undefined;
}

function panGains(pan: number): [number, number] {
  const angle = (clamp(pan, -1, 1) + 1) * Math.PI * 0.25;
  return [Math.cos(angle), Math.sin(angle)];
}

/** Compute bounded sample window [startIdx, startIdx + n) inside `bufLen`; returns 0 len if too short. */
function clipWindow(
  bufLen: number,
  sr: number,
  startSec: number,
  durSec: number
): [startIdx: number, n: number] {
  const startIdx = Math.max(0, Math.round(startSec * sr));
  const n = Math.min(Math.round(durSec * sr), bufLen - startIdx);
  return [startIdx, n];
}

/** Smooth Hermite attack + quadratic release envelope shared by swells and pads. */
function swellEnv(i: number, attSamples: number, relIdx: number, relSamples: number): number {
  if (i < attSamples) return smoothstep(0, attSamples, i);
  if (i > relIdx) {
    const x = clamp01((i - relIdx) / relSamples);
    return (1 - x) * (1 - x);
  }
  return 1;
}

/** 4-point Catmull-Rom cubic fractional delay read from a power-of-2 ring buffer. */
function readCubicPow2(buf: Float32Array, wIdx: number, delay: number, mask: number): number {
  const pos = wIdx - delay;
  const fl = Math.floor(pos);
  const f = pos - fl;
  const i1 = fl & mask;
  const y0 = buf[(i1 - 1) & mask];
  const y1 = buf[i1];
  const y2 = buf[(i1 + 1) & mask];
  const y3 = buf[(i1 + 2) & mask];
  const c0 = y1;
  const c1 = 0.5 * (y2 - y0);
  const c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3;
  const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
  return ((c3 * f + c2) * f + c1) * f + c0;
}

/** Physical-modeled double-course Levantine Oud (right-stage lead acoustic instrument). */
export function renderOudNote(
  stems: MusicStems,
  rng: Rng,
  midiNote: number,
  startSec: number,
  durSec: number,
  vel: number,
  pan: number,
  opts: {
    slideFromMidi?: number | undefined;
    slideSec?: number | undefined;
    revSend?: number | undefined;
    dlySend?: number | undefined;
  }
): void {
  const sr = stems.sr;
  const [startIdx, n] = clipWindow(stems.dryL.length, sr, startSec, durSec + 0.68);
  if (n <= 16) return;

  const targetHz = Math.max(55, midiToHz(midiNote));
  const startHz =
    opts.slideFromMidi !== undefined ? Math.max(55, midiToHz(opts.slideFromMidi)) : targetHz;
  const hasSlide = startHz !== targetHz;
  const slideSamples = Math.max(1, Math.round((opts.slideSec ?? 0.065) * sr));
  const minHz = Math.min(targetHz, startHz);

  const bufLen = nextPow2(Math.ceil(sr / minHz) + 12);
  const mask = bufLen - 1;
  const lineA = new Float32Array(bufLen);
  const lineB = new Float32Array(bufLen);
  const d0A = sr / startHz;

  const pickPos = 0.2 + rng.range(-0.04, 0.04);
  const excLen = Math.min(bufLen - 4, Math.max(12, Math.round(d0A)));
  const excLP = new SvfFilter(sr);
  excLP.set(2800 + vel * 4000, 0.78);
  const rawExc = new Float32Array(excLen);
  for (let i = 0; i < excLen; i++) {
    const win = Math.sin((Math.PI * i) / excLen);
    const noise = rng.signed() * 0.8 + Math.sin((TAU * i) / excLen) * 0.34;
    rawExc[i] = excLP.lp(noise) * win;
  }
  const combOff = Math.max(1, Math.round(excLen * pickPos));
  for (let i = 0; i < excLen; i++) {
    const cVal = rawExc[i] - 0.58 * rawExc[(i + combOff) % excLen];
    lineA[i] = cVal * vel;
    lineB[i] = (cVal * 0.88 + rng.signed() * 0.03 * vel) * vel;
  }

  const body1 = new SvfFilter(sr);
  const body2 = new SvfFilter(sr);
  const body3 = new SvfFilter(sr);
  const sparkle = new SvfFilter(sr);
  const hp = new SvfFilter(sr);
  body1.set(122, 3.2);
  body2.set(268, 3.6);
  body3.set(555, 2.9);
  sparkle.set(3100, 1.25);
  hp.set(115, 0.7);

  const [pL, pR] = panGains(pan);
  const [rL, rR] = panGains(-pan * 0.75);
  const mixL = pL * 0.9 + rL * 0.14;
  const mixR = pR * 0.9 + rR * 0.14;
  const revAmt = opts.revSend ?? 0.38;
  const dlyAmt = opts.dlySend ?? 0.42;
  const releaseStart = Math.round(durSec * sr);

  const loopDamp = clamp(0.9973 - (targetHz - 140) * 0.0000028, 0.993, 0.9976);
  const lpBlend = clamp(0.22 + vel * 0.22, 0.2, 0.48);
  const dryBlend = 1 - lpBlend;
  const maxSafeDelay = bufLen - 4;
  const finalDelayA = clamp(sr / targetHz - 0.5, 2, maxSafeDelay);
  const finalDelayB = clamp(sr / (targetHz * 1.0031) - 0.5, 2, maxSafeDelay);

  let w = excLen & mask;
  let prevA = 0;
  let prevB = 0;
  let delayA = finalDelayA;
  let delayB = finalDelayB;
  const { dryL, dryR, revL, revR, dlyL, dlyR } = stems;

  for (let i = 0; i < n; i++) {
    if (hasSlide && i < slideSamples) {
      const slideT = i / slideSamples;
      const ease = 1 - (1 - slideT) * (1 - slideT);
      const curHz = lerp(startHz, targetHz, ease);
      delayA = clamp(sr / curHz - 0.5, 2, maxSafeDelay);
      delayB = clamp(sr / (curHz * 1.0031) - 0.5, 2, maxSafeDelay);
    } else if (i === slideSamples) {
      delayA = finalDelayA;
      delayB = finalDelayB;
    }

    const sA = readCubicPow2(lineA, w, delayA, mask);
    const sB = readCubicPow2(lineB, w, delayB, mask);

    const relDamp = i > releaseStart ? 0.986 : loopDamp;
    lineA[w] = (sA * dryBlend + prevA * lpBlend) * relDamp;
    prevA = sA;
    lineB[w] = (sB * dryBlend + prevB * lpBlend) * relDamp;
    prevB = sB;
    w = (w + 1) & mask;

    const clean = hp.hp((sA + sB * 0.86) * 0.45);
    const woody =
      clean * 0.72 +
      body1.bp(clean) * 0.34 +
      body2.bp(clean) * 0.38 +
      body3.bp(clean) * 0.26 +
      sparkle.bp(clean) * 0.24;
    const out = woody * (i < 38 ? i / 38 : 1);

    const idx = startIdx + i;
    const vL = out * mixL;
    const vR = out * mixR;
    dryL[idx] += vL;
    dryR[idx] += vR;
    revL[idx] += vL * revAmt;
    revR[idx] += vR * revAmt;
    dlyL[idx] += vL * dlyAmt;
    dlyR[idx] += vR * dlyAmt;
  }
}

/** Warm Fingerpicked Nylon-String Acoustic Guitar (left-stage stereo foil to the Oud). */
export function renderNylonGuitarNote(
  stems: MusicStems,
  rng: Rng,
  midiNote: number,
  startSec: number,
  durSec: number,
  vel: number,
  pan: number
): void {
  const sr = stems.sr;
  const [startIdx, n] = clipWindow(stems.dryL.length, sr, startSec, durSec + 0.75);
  if (n <= 16) return;

  const hz = Math.max(60, midiToHz(midiNote));
  const bufLen = nextPow2(Math.ceil(sr / hz) + 10);
  const mask = bufLen - 1;
  const line = new Float32Array(bufLen);
  const delay = clamp(sr / hz - 0.5, 2, bufLen - 4);
  const excLen = Math.min(bufLen - 4, Math.max(12, Math.round(sr / hz)));

  const excLP = new SvfFilter(sr);
  excLP.set(1400 + vel * 1800, 0.72);
  for (let i = 0; i < excLen; i++) {
    const win = Math.sin((Math.PI * i) / excLen);
    line[i] = excLP.lp(rng.signed() * 0.65 + Math.sin((TAU * i) / excLen) * 0.45) * win * vel;
  }

  const bodyLo = new SvfFilter(sr);
  const bodyMid = new SvfFilter(sr);
  const hp = new SvfFilter(sr);
  bodyLo.set(104, 3.0);
  bodyMid.set(215, 2.8);
  hp.set(120, 0.7);

  const [pL, pR] = panGains(pan);
  const relStart = Math.round(durSec * sr);
  const loopDamp = clamp(0.9974 - (hz - 110) * 0.0000025, 0.9935, 0.9978);

  let w = excLen & mask;
  let prev = 0;
  const { dryL, dryR, revL, revR, dlyL, dlyR } = stems;

  for (let i = 0; i < n; i++) {
    const s = readCubicPow2(line, w, delay, mask);
    line[w] = (s * 0.68 + prev * 0.32) * (i > relStart ? 0.988 : loopDamp);
    prev = s;
    w = (w + 1) & mask;

    const clean = hp.hp(s * 0.55);
    const warm =
      (clean * 0.7 + bodyLo.bp(clean) * 0.42 + bodyMid.bp(clean) * 0.34) * (i < 64 ? i / 64 : 1);
    const idx = startIdx + i;
    const vL = warm * pL;
    const vR = warm * pR;
    dryL[idx] += vL;
    dryR[idx] += vR;
    revL[idx] += vL * 0.42;
    revR[idx] += vR * 0.42;
    dlyL[idx] += vL * 0.24;
    dlyR[idx] += vR * 0.24;
  }
}

/** Dark Velvet String Orchestra Section (6-voice wide stereo celli/violas/violins). */
export function renderStringEnsemblePhrase(
  stems: MusicStems,
  rng: Rng,
  notes: readonly StringNote[],
  opts: {
    level?: number | undefined;
    revSend?: number | undefined;
    octaveSub?: boolean | undefined;
    brightness?: number | undefined;
    panCenter?: number | undefined;
    panSpread?: number | undefined;
  }
): void {
  if (notes.length === 0) return;
  const sr = stems.sr;
  const srInv = 1 / sr;
  const level = opts.level ?? 0.2;
  const revSend = opts.revSend ?? 0.85;
  const brightness = opts.brightness ?? 0.5;
  const panCenter = opts.panCenter ?? 0;
  const panSpread = opts.panSpread ?? 0.78;
  const firstStart = notes[0].startSec;
  const lastNote = notes[notes.length - 1];
  const [startIdx, totalLen] = clipWindow(
    stems.dryL.length,
    sr,
    firstStart,
    lastNote.startSec + lastNote.durSec + 1.3 - firstStart
  );
  if (totalLen <= 32) return;

  const voices = [
    { detune: -0.0044, pan: panCenter - panSpread, vibRate: 4.75, vibOff: 0.2, oct: 1 },
    { detune: -0.0022, pan: panCenter - panSpread * 0.55, vibRate: 5.15, vibOff: 1.4, oct: 1 },
    {
      detune: -0.0006,
      pan: panCenter - panSpread * 0.15,
      vibRate: 4.92,
      vibOff: 2.7,
      oct: opts.octaveSub ? 0.5 : 1,
    },
    { detune: 0.0008, pan: panCenter + panSpread * 0.18, vibRate: 5.08, vibOff: 3.9, oct: 1 },
    {
      detune: 0.0025,
      pan: panCenter + panSpread * 0.58,
      vibRate: 4.82,
      vibOff: 4.8,
      oct: opts.octaveSub ? 0.5 : 1,
    },
    { detune: 0.0046, pan: panCenter + panSpread, vibRate: 5.24, vibOff: 5.7, oct: 1 },
  ];

  const { dryL, dryR, revL, revR, kickDuck } = stems;
  const attCoeff = 1 - Math.exp(-1 / (0.2 * sr));
  const relCoeff = 1 - Math.exp(-1 / (0.3 * sr));
  const ctrlStep = 64;

  for (const v of voices) {
    const [pL, pR] = panGains(v.pan);
    const lp1 = new SvfFilter(sr);
    const lp2 = new SvfFilter(sr);
    const warmth = new SvfFilter(sr);
    const hp = new SvfFilter(sr);
    const rosinBp = new SvfFilter(sr);

    warmth.set(245, 1.25);
    hp.set(95, 0.7);
    rosinBp.set(3500, 1.1);

    let noteIdx = 0;
    let ph1 = rng.float();
    let ph2 = rng.float();
    let vibPh = v.vibOff + rng.float() * 0.4;
    const vibInc = TAU * v.vibRate * ctrlStep * srInv;
    let curHz = midiToHz(notes[0].slideFromMidi ?? notes[0].midi) * v.oct;
    let targetHz = midiToHz(notes[0].midi) * v.oct;
    let env = 0;
    let targetEnv = 0;
    let noteAgeSec = 0;
    let pitchSlew = 1 - Math.exp(-1 / (0.065 * sr));
    let vibMul = 1 + v.detune;
    const voiceGain = (level / Math.sqrt(voices.length)) * (v.oct < 1 ? 0.76 : 1);

    for (let i = 0; i < totalLen; i++) {
      const tSec = firstStart + i * srInv;

      while (noteIdx + 1 < notes.length && tSec >= notes[noteIdx + 1].startSec) {
        noteIdx++;
        const n = notes[noteIdx];
        targetHz = midiToHz(n.midi) * v.oct;
        if (n.slideFromMidi !== undefined) curHz = midiToHz(n.slideFromMidi) * v.oct;
        noteAgeSec = 0;
        pitchSlew = 1 - Math.exp(-1 / (Math.max(0.02, n.slideSec ?? 0.075) * sr));
      }

      const active = notes[noteIdx];
      const localT = tSec - active.startSec;
      const isReleasing = localT > active.durSec;
      noteAgeSec += srInv;
      curHz += (targetHz - curHz) * pitchSlew;

      if ((i & 63) === 0) {
        vibPh += vibInc;
        const vibDepth = clamp01((noteAgeSec - 0.22) / 0.44) * 0.0026;
        vibMul = 1 + v.detune + fastSin(vibPh) * vibDepth;
        if (isReleasing) {
          targetEnv = 0;
        } else {
          const frac = clamp01(localT / Math.max(0.1, active.durSec));
          targetEnv = active.vel * (0.74 + 0.3 * fastSin(frac * Math.PI * 0.9));
        }
        const cut = 700 + brightness * 960 + env * 720 + curHz * 1.1;
        lp1.set(cut, 0.68);
        lp2.set(cut * 1.25, 0.65);
      }

      env += (targetEnv - env) * (targetEnv > env ? attCoeff : relCoeff);
      if (env < 1e-5 && isReleasing) continue;

      const dt = curHz * vibMul * srInv;
      ph1 += dt;
      if (ph1 >= 1) ph1 -= 1;
      ph2 += dt * 2;
      if (ph2 >= 1) ph2 -= 1;

      const saw = blepSaw(ph1, dt);
      const fund = fastSin(ph1 * TAU);
      const oct = fastSin(ph2 * TAU);
      const rosin = rosinBp.bp(rng.signed()) * 0.03;
      const raw = saw * 0.42 + fund * 0.44 + oct * 0.14 + rosin;

      const smooth = lp2.lp(lp1.lp(raw));
      const warm = hp.hp(smooth + warmth.bp(smooth) * 0.22);

      const idx = startIdx + i;
      const out = warm * env * voiceGain * (1 - kickDuck[idx] * 0.18);
      const sL = out * pL;
      const sR = out * pR;
      dryL[idx] += sL * 0.68;
      dryR[idx] += sR * 0.68;
      revL[idx] += sL * revSend;
      revR[idx] += sR * revSend;
    }
  }
}

/** Dark Cinema Low Brass / Muted French Horn Swell (2x-oversampled Moog ladder warmth). */
export function renderCinemaBrassSwell(
  stems: MusicStems,
  rng: Rng,
  midiNotes: readonly number[],
  startSec: number,
  durSec: number,
  level: number
): void {
  if (midiNotes.length === 0) return;
  const sr = stems.sr;
  const relSec = 1.4;
  const [startIdx, n] = clipWindow(stems.dryL.length, sr, startSec, durSec + relSec);
  if (n <= 32) return;

  const detunes = [-0.0052, -0.0018, 0.0019, 0.0055];
  const pans = [-0.58, -0.18, 0.18, 0.58];
  const attLen = Math.round(Math.min(1.1, durSec * 0.48) * sr);
  const relIdx = Math.round(durSec * sr);
  const relLen = Math.round(relSec * sr);
  const scale = level / Math.sqrt(midiNotes.length * detunes.length);
  const ctrlStep = 64;
  const { dryL, dryR, revL, revR, kickDuck } = stems;

  for (const midi of midiNotes) {
    const baseHz = midiToHz(midi);
    for (let d = 0; d < detunes.length; d++) {
      const [pL, pR] = panGains(pans[d]);
      const ladder = new MoogLadder(sr);
      const hp = new SvfFilter(sr);
      hp.set(78, 0.7);
      const dt = (baseHz * (1 + detunes[d])) / sr;
      let ph = rng.float();
      let driftPh = rng.float() * TAU;
      const driftInc = (TAU * rng.range(0.18, 0.35) * ctrlStep) / sr;
      let curDt = dt;

      for (let i = 0; i < n; i++) {
        const env = swellEnv(i, attLen, relIdx, relLen);
        if ((i & 63) === 0) {
          driftPh += driftInc;
          curDt = dt * (1 + fastSin(driftPh) * 0.0015);
          ladder.set(220 + env * env * 1350, 0.22);
        }

        ph += curDt;
        if (ph >= 1) ph -= 1;

        const raw = blepSaw(ph, curDt) * 0.78 + blepPulse(ph, curDt, 0.34) * 0.22;
        const warm = hp.hp(ladder.process(raw * 1.25));
        const idx = startIdx + i;
        const out = warm * env * scale * (1 - kickDuck[idx] * 0.32);
        const vL = out * pL;
        const vR = out * pR;
        dryL[idx] += vL * 0.74;
        dryR[idx] += vR * 0.74;
        revL[idx] += vL * 0.78;
        revR[idx] += vR * 0.78;
      }
    }
  }
}

/** Warm Tactical Felt-Rhodes Suitcase Electric Piano note (control-rate stereo autopan). */
export function renderRhodesNote(
  stems: MusicStems,
  rng: Rng,
  midiNote: number,
  startSec: number,
  durSec: number,
  vel: number,
  opts: {
    revSend?: number | undefined;
    dlySend?: number | undefined;
  } = {}
): void {
  const sr = stems.sr;
  const [startIdx, n] = clipWindow(stems.dryL.length, sr, startSec, durSec + 0.85);
  if (n <= 16) return;

  const hz = midiToHz(midiNote);
  const basePan = clamp((midiNote - 58) * 0.042, -0.78, 0.78);
  const revAmt = opts.revSend ?? 0.42;
  const dlyAmt = opts.dlySend ?? 0.18;

  const lp = new SvfFilter(sr);
  const hp = new SvfFilter(sr);
  lp.set(1750 + vel * 2500, 0.7);
  hp.set(130, 0.7);

  const w1 = (TAU * hz) / sr;
  const w2 = w1 * 2.0005;
  const w3 = w1 * 3.0012;
  const wTine = w1 * 7.01;
  const ctrlStep = 64;
  const tremInc = (TAU * 2.45 * ctrlStep) / sr;
  let tremPh = rng.float() * TAU;

  const releaseIdx = Math.round(durSec * sr);
  const attackSamples = Math.max(1, Math.round(0.008 * sr));
  const thumpSamples = Math.max(1, Math.round(sr * 0.011));
  const decaySec = Math.max(0.2, 1.42 + (72 - midiNote) * 0.025);
  const decayMul = 1 - 1 / (sr * decaySec);
  const relMul = 1 - 1 / (sr * 0.28);
  const tineMul = 1 - 1 / (sr * 0.078);
  const barkMul = 1 - 1 / (sr * 0.24);
  const drive = 1.05 + vel * 0.55;
  const levelGain = vel * 0.165;

  let ph1 = rng.float() * TAU;
  let ph2 = rng.float() * TAU;
  let ph3 = rng.float() * TAU;
  let phTine = rng.float() * TAU;
  let env = 1;
  let tineEnv = 1;
  let barkEnv = 1;
  let pL = 0.7;
  let pR = 0.7;

  const { dryL, dryR, revL, revR, dlyL, dlyR } = stems;

  for (let i = 0; i < n; i++) {
    if ((i & 63) === 0) {
      tremPh += tremInc;
      const angle = (clamp(basePan + fastSin(tremPh) * 0.22, -1, 1) + 1) * Math.PI * 0.25;
      pL = Math.cos(angle);
      pR = Math.sin(angle);
    }

    const att = i < attackSamples ? i / attackSamples : 1;
    env *= i > releaseIdx ? relMul : decayMul;
    tineEnv *= tineMul;
    barkEnv *= barkMul;

    ph1 += w1;
    ph2 += w2;
    ph3 += w3;
    phTine += wTine;

    const thump = i < thumpSamples ? rng.signed() * (1 - i / thumpSamples) * 0.14 * vel : 0;
    const body =
      fastSin(ph1) * 0.78 +
      fastSin(ph2) * (0.22 + 0.26 * vel * barkEnv) +
      fastSin(ph3) * (0.06 + 0.14 * vel * barkEnv) +
      fastSin(phTine) * (0.15 * vel * tineEnv) +
      thump;

    const sig = hp.hp(lp.lp(fastTanh(body * drive))) * att * env * levelGain;
    const idx = startIdx + i;
    const vL = sig * pL;
    const vR = sig * pR;
    dryL[idx] += vL;
    dryR[idx] += vR;
    revL[idx] += vL * revAmt;
    revR[idx] += vR * revAmt;
    dlyL[idx] += vL * dlyAmt;
    dlyR[idx] += vR * dlyAmt;
  }
}

/** Analog Moog Sub & Pulse Bass — dead-center mono sub + oversampled Moog ladder grit. */
export function renderMoogBass(
  stems: MusicStems,
  rng: Rng,
  midiNote: number,
  startSec: number,
  durSec: number,
  vel: number,
  grit: number
): void {
  const sr = stems.sr;
  const [startIdx, n] = clipWindow(stems.dryL.length, sr, startSec, durSec + 0.18);
  if (n <= 16) return;

  const hz = midiToHz(midiNote);
  const dt = hz / sr;
  const dtDet = (hz * 1.0028) / sr;
  const subInc = (TAU * hz) / sr;

  const ladder = new MoogLadder(sr);
  const attSamples = Math.max(1, Math.round(0.01 * sr));
  const relIdx = Math.round(durSec * sr);
  const relMul = 1 - 1 / (sr * 0.065);
  const fltMul = 1 - 1 / (sr * 0.22);
  const midDrive = 1.2 + grit * 0.9;
  const midMix = 0.42 + grit * 0.28;

  let phA = rng.float();
  let phB = rng.float();
  let phSub = 0;
  let ampEnv = 1;
  let fltEnv = 1;
  const { dryL, dryR, kickDuck } = stems;

  for (let i = 0; i < n; i++) {
    const att = i < attSamples ? i / attSamples : 1;
    if (i > relIdx) ampEnv *= relMul;
    fltEnv *= fltMul;

    phA += dt;
    if (phA >= 1) phA -= 1;
    phB += dtDet;
    if (phB >= 1) phB -= 1;
    phSub += subInc;

    if ((i & 31) === 0) {
      const cutoff = 125 + grit * 290 + fltEnv * (280 + grit * 860) * vel;
      ladder.set(cutoff, 0.28 + grit * 0.18);
    }

    const sub = fastSin(phSub);
    const oscMid = blepSaw(phA, dt) * 0.6 + blepPulse(phB, dtDet, 0.36) * 0.4;
    const combined = sub * 0.72 + ladder.process(oscMid * midDrive) * midMix;

    const idx = startIdx + i;
    const out = combined * att * ampEnv * vel * 0.37 * (1 - kickDuck[idx] * 0.64);
    dryL[idx] += out;
    dryR[idx] += out;
  }
}

/** Dark Modular Tactical Arp Pluck — Sarah Schachner / MW2019 gunsmith tension pulse. */
export function renderModularArpNote(
  stems: MusicStems,
  rng: Rng,
  midiNote: number,
  startSec: number,
  durSec: number,
  vel: number,
  macroOpen: number,
  pan: number
): void {
  const sr = stems.sr;
  const [startIdx, n] = clipWindow(stems.dryL.length, sr, startSec, durSec + 0.16);
  if (n <= 8) return;

  const hz = midiToHz(midiNote);
  const dt = hz / sr;
  const dt2 = (hz * 1.0045) / sr;
  const flt = new SvfFilter(sr);
  const hp = new SvfFilter(sr);
  hp.set(190, 0.7);

  const attSamples = Math.max(1, Math.round(0.0022 * sr));
  const ampMul = 1 - 1 / (sr * (0.088 + macroOpen * 0.085));
  const fltMul = 1 - 1 / (sr * (0.06 + macroOpen * 0.072));
  const [pL, pR] = panGains(pan);

  let ph1 = rng.float();
  let ph2 = rng.float();
  let amp = 1;
  let fEnv = 1;
  const { dryL, dryR, revL, revR, dlyL, dlyR } = stems;

  for (let i = 0; i < n; i++) {
    const att = i < attSamples ? i / attSamples : 1;
    amp *= ampMul;
    fEnv *= fltMul;

    ph1 += dt;
    if (ph1 >= 1) ph1 -= 1;
    ph2 += dt2;
    if (ph2 >= 1) ph2 -= 1;

    if ((i & 31) === 0) {
      const cut = 260 + macroOpen * 1750 + fEnv * (820 + macroOpen * 2900) * vel;
      flt.set(cut, 1.7 + macroOpen * 0.75);
    }

    const click = i < 34 ? rng.signed() * (1 - i / 34) * 0.28 : 0;
    const raw = blepSaw(ph1, dt) * 0.56 + blepPulse(ph2, dt2, 0.28) * 0.44 + click;
    const sig = fastTanh(hp.hp(flt.lp(raw)) * 1.25) * att * amp * vel * 0.175;

    const idx = startIdx + i;
    const vL = sig * pL;
    const vR = sig * pR;
    dryL[idx] += vL;
    dryR[idx] += vR;
    dlyL[idx] += vL * 0.62;
    dlyR[idx] += vR * 0.62;
    revL[idx] += vL * 0.28;
    revR[idx] += vR * 0.28;
  }
}

/** Wide 6-voice detuned stereo analog horizon pad (writes to local chorus bus + hall send). */
export function renderCinematicPad(
  padL: Float32Array,
  padR: Float32Array,
  stems: MusicStems,
  rng: Rng,
  midiNotes: readonly number[],
  startSec: number,
  durSec: number,
  level: number,
  brightness: number
): void {
  if (midiNotes.length === 0) return;
  const sr = stems.sr;
  const relSec = 1.65;
  const [startIdx, n] = clipWindow(padL.length, sr, startSec, durSec + relSec);
  if (n <= 32) return;

  const detunes = [-0.0074, -0.0035, -0.001, 0.0011, 0.0037, 0.0077];
  const pans = [-0.95, -0.62, -0.25, 0.25, 0.62, 0.95];
  const totalVoices = midiNotes.length * detunes.length;
  const ctrlStep = 64;

  const phases = new Float64Array(totalVoices);
  const baseDts = new Float64Array(totalVoices);
  const curDts = new Float64Array(totalVoices);
  const gL = new Float64Array(totalVoices);
  const gR = new Float64Array(totalVoices);
  const driftPh = new Float64Array(totalVoices);
  const driftInc = new Float64Array(totalVoices);

  let vi = 0;
  for (const m of midiNotes) {
    const baseHz = midiToHz(m);
    for (let d = 0; d < detunes.length; d++) {
      const dt = (baseHz * (1 + detunes[d])) / sr;
      phases[vi] = rng.float();
      baseDts[vi] = dt;
      curDts[vi] = dt;
      const [pL, pR] = panGains(pans[d]);
      gL[vi] = pL;
      gR[vi] = pR;
      driftPh[vi] = rng.float() * TAU;
      driftInc[vi] = (TAU * rng.range(0.14, 0.34) * ctrlStep) / sr;
      vi++;
    }
  }

  const fltL = new SvfFilter(sr);
  const fltR = new SvfFilter(sr);
  const hpL = new SvfFilter(sr);
  const hpR = new SvfFilter(sr);
  hpL.set(225, 0.7);
  hpR.set(225, 0.7);

  const attSamples = Math.max(1, Math.round(0.95 * sr));
  const relIdx = Math.round(durSec * sr);
  const relSamples = Math.max(1, Math.round(relSec * sr));
  const voiceScale = level / Math.sqrt(totalVoices);
  const { revL, revR, kickDuck } = stems;

  for (let i = 0; i < n; i++) {
    const env = swellEnv(i, attSamples, relIdx, relSamples);
    if ((i & 63) === 0) {
      const sweepPos = clamp01(i / Math.max(1, relIdx));
      const cutoff =
        450 + brightness * 1750 + fastSin(sweepPos * Math.PI) * (280 + brightness * 680);
      fltL.set(cutoff, 0.8);
      fltR.set(cutoff * 1.04, 0.8);
      for (let v = 0; v < totalVoices; v++) {
        driftPh[v] += driftInc[v];
        curDts[v] = baseDts[v] * (1 + fastSin(driftPh[v]) * 0.0012);
      }
    }

    let sumL = 0;
    let sumR = 0;
    for (let v = 0; v < totalVoices; v++) {
      const dt = curDts[v];
      let p = phases[v] + dt;
      if (p >= 1) p -= 1;
      phases[v] = p;
      const s = blepSaw(p, dt);
      sumL += s * gL[v];
      sumR += s * gR[v];
    }

    const idx = startIdx + i;
    const duck = 1 - kickDuck[idx] * 0.34;
    const outL = hpL.hp(fltL.lp(sumL)) * env * voiceScale * duck;
    const outR = hpR.hp(fltR.lp(sumR)) * env * voiceScale * duck;

    padL[idx] += outL;
    padR[idx] += outR;
    revL[idx] += outL * 0.58;
    revR[idx] += outR * 0.58;
  }
}

/** Ethereal Cavernous Glass-Harmonic Shimmer (MW2019 spatial glint). */
export function renderShimmerHarmonic(
  stems: MusicStems,
  rng: Rng,
  midiNote: number,
  startSec: number,
  vel: number,
  pan: number
): void {
  const sr = stems.sr;
  const [startIdx, n] = clipWindow(stems.dryL.length, sr, startSec, 2.5);
  if (n <= 16) return;

  const hz = midiToHz(midiNote);
  const w1 = (TAU * hz) / sr;
  const w2 = (TAU * hz * 2.001) / sr;
  const [pL, pR] = panGains(pan);
  const envMul = Math.exp(-1.55 / sr);
  const h2Mul = Math.exp(-3.5 / sr);
  let ph1 = rng.float() * TAU;
  let ph2 = rng.float() * TAU;
  let env = 1;
  let h2Env = 1;
  const { dryL, dryR, revL, revR, dlyL, dlyR } = stems;

  for (let i = 0; i < n; i++) {
    const att = i < 320 ? i / 320 : 1;
    ph1 += w1;
    ph2 += w2;
    const sig = (fastSin(ph1) * 0.78 + fastSin(ph2) * 0.22 * h2Env) * att * env * vel * 0.085;
    env *= envMul;
    h2Env *= h2Mul;
    const idx = startIdx + i;
    const vL = sig * pL;
    const vR = sig * pR;
    dryL[idx] += vL * 0.52;
    dryR[idx] += vR * 0.52;
    revL[idx] += vL * 1.15;
    revR[idx] += vR * 1.15;
    dlyL[idx] += vL * 0.8;
    dlyR[idx] += vR * 0.8;
  }
}

/** Deep Tactical Sub-Kick: chest-felt sub punch + beater knock + tight sidechain envelope. */
export function renderKick(stems: MusicStems, rng: Rng, startSec: number, vel: number): void {
  const sr = stems.sr;
  const [startIdx, n] = clipWindow(stems.dryL.length, sr, startSec, 0.48);
  if (n <= 8) return;

  const clickLp = new SvfFilter(sr);
  clickLp.set(2900, 0.85);
  const pitchMul = Math.exp(-42 / sr);
  const bodyMul = Math.exp(-7.5 / sr);
  const knockMul = Math.exp(-44 / sr);
  const clickMul = Math.exp(-195 / sr);
  const scMul = Math.exp(-10.6 / sr);
  const knockInc = (TAU * 105) / sr;
  const clickToneInc = (TAU * 1700) / sr;

  let phase = 0;
  let knockPh = 0;
  let clickPh = 0;
  let pitchEnv = 1;
  let bodyEnv = 1;
  let knockEnv = 1;
  let clickEnv = 1;
  let sc = vel;
  const { dryL, dryR, kickDuck } = stems;

  for (let i = 0; i < n; i++) {
    const att = i < 32 ? i / 32 : 1;
    const hz = 40 + 130 * pitchEnv;
    phase += (TAU * hz) / sr;
    knockPh += knockInc;
    clickPh += clickToneInc;
    const click = clickLp.lp(rng.signed() * 0.52 + fastSin(clickPh) * 0.48) * clickEnv * 0.5;
    const sig =
      fastTanh((fastSin(phase) * bodyEnv + fastSin(knockPh) * knockEnv * 0.36 + click) * 1.52) *
      att *
      vel *
      0.56;

    const idx = startIdx + i;
    dryL[idx] += sig;
    dryR[idx] += sig;
    if (sc > kickDuck[idx]) kickDuck[idx] = sc;

    pitchEnv *= pitchMul;
    bodyEnv *= bodyMul;
    knockEnv *= knockMul;
    clickEnv *= clickMul;
    sc *= scMul;
  }
}

/** Thunderous Cinematic War-Drum / Surdo Slam (wide stereo desert-hall impact). */
export function renderWarDrum(
  stems: MusicStems,
  rng: Rng,
  startSec: number,
  vel: number,
  pan: number
): void {
  const sr = stems.sr;
  const [startIdx, n] = clipWindow(stems.dryL.length, sr, startSec, 1.15);
  if (n <= 8) return;

  const skinLp = new SvfFilter(sr);
  skinLp.set(1050, 0.9);
  const [pL, pR] = panGains(pan);
  const pitchMul = Math.exp(-22 / sr);
  const skinMul = Math.exp(-32 / sr);
  const b1Mul = Math.exp(-3.6 / sr);
  const b2Mul = Math.exp(-8.2 / sr);

  let ph1 = 0;
  let ph2 = 0;
  let pitchEnv = 1;
  let skinEnv = 1;
  let b1Env = 1;
  let b2Env = 1;
  const { dryL, dryR, revL, revR } = stems;

  for (let i = 0; i < n; i++) {
    const hz = 54 + 52 * pitchEnv;
    ph1 += (TAU * hz) / sr;
    ph2 += (TAU * hz * 1.56) / sr;
    const skin = skinLp.lp(rng.signed()) * skinEnv * 0.65;
    const body = fastSin(ph1) * b1Env + fastSin(ph2) * b2Env * 0.44;
    const sig = fastTanh((body + skin) * 1.5) * (i < 56 ? i / 56 : 1) * vel * 0.46;
    const idx = startIdx + i;
    const vL = sig * pL;
    const vR = sig * pR;
    dryL[idx] += vL;
    dryR[idx] += vR;
    revL[idx] += vL * 0.92;
    revR[idx] += vR * 0.92;

    pitchEnv *= pitchMul;
    skinEnv *= skinMul;
    b1Env *= b1Mul;
    b2Env *= b2Mul;
  }
}

/** Middle Eastern Bendir / Frame Drum (low warm "Doum" + subtle snare-gut buzz). */
export function renderBendir(
  stems: MusicStems,
  rng: Rng,
  startSec: number,
  vel: number,
  pan: number,
  pitchScale: number
): void {
  const sr = stems.sr;
  const [startIdx, n] = clipWindow(stems.dryL.length, sr, startSec, 0.52);
  if (n <= 8) return;

  const f0 = 86 * pitchScale;
  const buzzBp = new SvfFilter(sr);
  buzzBp.set(1750, 1.8);
  const [pL, pR] = panGains(pan);
  const bendMul = Math.exp(-28 / sr);
  const e1Mul = Math.exp(-6.8 / sr);
  const e2Mul = Math.exp(-14.5 / sr);
  const e3Mul = Math.exp(-24 / sr);
  const buzzMul = Math.exp(-18 / sr);
  const ph3Inc = (TAU * f0 * 2.136) / sr;

  let ph1 = 0;
  let ph2 = 0;
  let ph3 = 0;
  let bendEnv = 1;
  let e1 = 1;
  let e2 = 1;
  let e3 = 1;
  let buzzEnv = 1;
  const { dryL, dryR, revL, revR } = stems;

  for (let i = 0; i < n; i++) {
    const att = i < 80 ? i / 80 : 1;
    const bend = 1 + 0.14 * vel * bendEnv;
    ph1 += (TAU * f0 * bend) / sr;
    ph2 += (TAU * f0 * 1.594 * bend) / sr;
    ph3 += ph3Inc;

    const buzz = buzzBp.bp(rng.signed()) * buzzEnv * 0.18 * vel;
    const sig =
      fastTanh(
        (fastSin(ph1) * e1 * 0.78 + fastSin(ph2) * e2 * 0.34 + fastSin(ph3) * e3 * 0.18 + buzz) *
          1.28
      ) *
      att *
      vel *
      0.34;

    const idx = startIdx + i;
    const vL = sig * pL;
    const vR = sig * pR;
    dryL[idx] += vL;
    dryR[idx] += vR;
    revL[idx] += vL * 0.42;
    revR[idx] += vR * 0.42;

    bendEnv *= bendMul;
    e1 *= e1Mul;
    e2 *= e2Mul;
    e3 *= e3Mul;
    buzzEnv *= buzzMul;
  }
}

/** Crisp Darbuka / Goblet Drum "Tek" or "Ka" rim articulation. */
export function renderDarbukaTek(
  stems: MusicStems,
  rng: Rng,
  startSec: number,
  vel: number,
  pan: number,
  bright: boolean
): void {
  const sr = stems.sr;
  const [startIdx, n] = clipWindow(stems.dryL.length, sr, startSec, 0.15);
  if (n <= 8) return;

  const base = bright ? 575 : 445;
  const slapBp = new SvfFilter(sr);
  slapBp.set(bright ? 3800 : 2550, 1.5);
  const [pL, pR] = panGains(pan);
  const inc1 = (TAU * base) / sr;
  const inc2 = inc1 * 2.18;
  const inc3 = inc1 * 3.74;
  const m1 = Math.exp(-32 / sr);
  const m2 = Math.exp(-52 / sr);
  const m3 = Math.exp(-78 / sr);
  const mSlap = Math.exp(-95 / sr);

  let ph1 = 0;
  let ph2 = 0;
  let ph3 = 0;
  let e1 = 1;
  let e2 = 1;
  let e3 = 1;
  let eSlap = 1;
  const { dryL, dryR, revL, revR, dlyL, dlyR } = stems;

  for (let i = 0; i < n; i++) {
    ph1 += inc1;
    ph2 += inc2;
    ph3 += inc3;

    const ring = fastSin(ph1) * e1 * 0.55 + fastSin(ph2) * e2 * 0.38 + fastSin(ph3) * e3 * 0.22;
    const slap = slapBp.bp(rng.signed()) * eSlap * 0.78;
    const sig = (ring + slap) * vel * 0.23;

    const idx = startIdx + i;
    const vL = sig * pL;
    const vR = sig * pR;
    dryL[idx] += vL;
    dryR[idx] += vR;
    revL[idx] += vL * 0.34;
    revR[idx] += vR * 0.34;
    dlyL[idx] += vL * 0.18;
    dlyR[idx] += vR * 0.18;

    e1 *= m1;
    e2 *= m2;
    e3 *= m3;
    eSlap *= mSlap;
  }
}

/** Hybrid Tactical Snare / Rimshot with micro-delayed stereo slap spread & dark hall crack. */
export function renderTacticalSnare(
  stems: MusicStems,
  rng: Rng,
  startSec: number,
  vel: number,
  pan: number,
  rimOnly: boolean
): void {
  const sr = stems.sr;
  const [startIdx, n] = clipWindow(stems.dryL.length, sr, startSec, rimOnly ? 0.15 : 0.32);
  if (n <= 8) return;

  const wireBpL = new SvfFilter(sr);
  const wireBpR = new SvfFilter(sr);
  const rimBp = new SvfFilter(sr);
  wireBpL.set(2500, 0.78);
  wireBpR.set(2700, 0.78);
  rimBp.set(980, 3.5);
  const [pL, pR] = panGains(pan);
  const revSend = rimOnly ? 0.4 : 0.64;

  const toneMul = Math.exp(-70 / sr);
  const rimMul = Math.exp(-74 / sr);
  const bodyMul = Math.exp(-22 / sr);
  const w0Mul = Math.exp((rimOnly ? -48 : -15) / sr);
  const w1Mul = Math.exp(-58 / sr);
  const w2Mul = Math.exp(-42 / sr);
  const slap1Start = Math.round(0.007 * sr);
  const slap2Start = Math.round(0.013 * sr);
  const rimInc = (TAU * 1460) / sr;

  let phTone = 0;
  let phRim = 0;
  let toneEnv = 1;
  let rimEnv = 1;
  let bodyEnv = 1;
  let w0Env = 1;
  let w1Env = 1;
  let w2Env = 1;
  const { dryL, dryR, revL, revR } = stems;

  for (let i = 0; i < n; i++) {
    const toneHz = 195 + 118 * toneEnv;
    phTone += (TAU * toneHz) / sr;
    phRim += rimInc;

    const rim = (fastSin(phRim) * 0.46 + rimBp.bp(rng.signed()) * 0.9) * rimEnv;
    const body = rimOnly ? 0 : fastSin(phTone) * bodyEnv * 0.68;

    let wDecay = w0Env * (rimOnly ? 0.34 : 0.75);
    if (!rimOnly) {
      if (i >= slap1Start) {
        wDecay += w1Env * 0.45;
        w1Env *= w1Mul;
      }
      if (i >= slap2Start) {
        wDecay += w2Env * 0.35;
        w2Env *= w2Mul;
      }
    }
    const wireL = wireBpL.bp(rng.signed()) * wDecay;
    const wireR = wireBpR.bp(rng.signed()) * wDecay;

    const core = rim * 0.8 + body;
    const outL = fastTanh((core * pL + wireL * 0.85) * 1.32) * vel * 0.34;
    const outR = fastTanh((core * pR + wireR * 0.85) * 1.32) * vel * 0.34;

    const idx = startIdx + i;
    dryL[idx] += outL;
    dryR[idx] += outR;
    revL[idx] += outL * revSend;
    revR[idx] += outR * revSend;

    toneEnv *= toneMul;
    rimEnv *= rimMul;
    bodyEnv *= bodyMul;
    w0Env *= w0Mul;
  }
}

/** 6-Oscillator Inharmonic Metallic Bronze Hi-Hat (phase-wrapped square partials, zero trig). */
export function renderBronzeHat(
  stems: MusicStems,
  rng: Rng,
  startSec: number,
  vel: number,
  pan: number,
  open: boolean
): void {
  const sr = stems.sr;
  const [startIdx, n] = clipWindow(stems.dryL.length, sr, startSec, open ? 0.24 : 0.058);
  if (n <= 8) return;

  const base = 335 + rng.range(-12, 12);
  const incs = new Float64Array(6);
  const phs = new Float64Array(6);
  for (let k = 0; k < 6; k++) {
    incs[k] = (base * BRONZE_HAT_RATIOS[k]) / sr;
    phs[k] = rng.float();
  }

  const hp = new SvfFilter(sr);
  const bp = new SvfFilter(sr);
  hp.set(6200, 0.8);
  bp.set(9400, 1.3);
  const [pL, pR] = panGains(pan);
  const envMul = Math.exp(-(open ? 13.5 : 58) / sr);
  const gainScale = vel * (open ? 0.12 : 0.11);
  const revSend = open ? 0.42 : 0.18;
  let env = 1;
  const { dryL, dryR, revL, revR } = stems;

  for (let i = 0; i < n; i++) {
    let metal = 0;
    for (let k = 0; k < 6; k++) {
      let p = phs[k] + incs[k];
      if (p >= 1) p -= 1;
      phs[k] = p;
      metal += p < 0.5 ? 1 : -1;
    }
    const raw = metal * 0.14 + rng.signed() * 0.55;
    const filtered = hp.hp(raw) * 0.55 + bp.bp(raw) * 0.65;
    const sig = filtered * (i < 24 ? i / 24 : 1) * env * gainScale;
    env *= envMul;

    const idx = startIdx + i;
    const vL = sig * pL;
    const vR = sig * pR;
    dryL[idx] += vL;
    dryR[idx] += vR;
    revL[idx] += vL * revSend;
    revR[idx] += vR * revSend;
  }
}

/** Tight metallic tactical bolt/latch micro-click. */
export function renderTacticalClick(
  stems: MusicStems,
  rng: Rng,
  startSec: number,
  vel: number,
  pan: number
): void {
  const sr = stems.sr;
  const [startIdx, n] = clipWindow(stems.dryL.length, sr, startSec, 0.036);
  if (n <= 8) return;

  const bp = new SvfFilter(sr);
  bp.set(5900 + rng.range(-400, 500), 4.2);
  const [pL, pR] = panGains(pan);
  const envMul = Math.exp(-115 / sr);
  let env = 1;
  const { dryL, dryR, revL, revR } = stems;

  for (let i = 0; i < n; i++) {
    const sig = bp.bp(rng.signed()) * (i < 16 ? i / 16 : 1) * env * vel * 0.15;
    env *= envMul;
    const idx = startIdx + i;
    const vL = sig * pL;
    const vR = sig * pR;
    dryL[idx] += vL;
    dryR[idx] += vR;
    revL[idx] += vL * 0.22;
    revR[idx] += vR * 0.22;
  }
}

/** Cinematic Reverse Bronze-Cymbal + Breath Swell + Sub-Boom on major section transitions. */
export function renderTransitionSwell(
  stems: MusicStems,
  rng: Rng,
  impactSec: number,
  swellDurSec: number,
  level: number
): void {
  const sr = stems.sr;
  const startIdx = Math.max(0, Math.round((impactSec - swellDurSec) * sr));
  const impactIdx = Math.max(0, Math.round(impactSec * sr));
  const nSwell = Math.min(impactIdx - startIdx, stems.revL.length - startIdx);

  const fltL = new SvfFilter(sr);
  const fltR = new SvfFilter(sr);
  const bronzeL = new SvfFilter(sr);
  const bronzeR = new SvfFilter(sr);
  bronzeL.set(5800, 2.2);
  bronzeR.set(6400, 2.2);
  const { dryL, dryR, revL, revR } = stems;

  for (let i = 0; i < nSwell; i++) {
    const p = i / Math.max(1, nSwell);
    const env = p * p * p * level * 0.14;
    if ((i & 31) === 0) {
      const cut = 260 + p * p * 4800;
      fltL.set(cut, 2.0);
      fltR.set(cut * 1.06, 2.0);
    }
    const nL = rng.signed();
    const nR = rng.signed();
    const sL = (fltL.bp(nL) + bronzeL.bp(nL) * 0.45 * p) * env;
    const sR = (fltR.bp(nR) + bronzeR.bp(nR) * 0.45 * p) * env;
    const idx = startIdx + i;
    dryL[idx] += sL * 0.48;
    dryR[idx] += sR * 0.48;
    revL[idx] += sL;
    revR[idx] += sR;
  }

  const boomLen = Math.min(Math.round(1.7 * sr), dryL.length - impactIdx);
  if (boomLen <= 0) return;
  const pitchMul = Math.exp(-14 / sr);
  const envMul = Math.exp(-2.4 / sr);
  let ph = 0;
  let pitchEnv = 1;
  let env = 1;
  for (let i = 0; i < boomLen; i++) {
    const idx = impactIdx + i;
    const hz = 33 + 68 * pitchEnv;
    ph += (TAU * hz) / sr;
    const sig = fastTanh(fastSin(ph) * 1.48) * env * (i < 90 ? i / 90 : 1) * level * 0.38;
    dryL[idx] += sig;
    dryR[idx] += sig;
    revL[idx] += sig * 0.3;
    revR[idx] += sig * 0.3;
    pitchEnv *= pitchMul;
    env *= envMul;
  }
}
