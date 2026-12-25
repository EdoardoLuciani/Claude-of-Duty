/** Studio-grade physically modeled & analog instruments for offline market music baking:
 *  - Double-course Levantine Oud (cubic fractional waveguide + cedar body + stereo room mic)
 *  - Fingerpicked Acoustic Nylon-Steel Guitar (left-stage organic counterpoint to the Oud)
 *  - Dark Velvet String Orchestra Section (wide stereo celli/violas/violins — true 2-part harmony)
 *  - Dark Muted Cinema Brass / French Horn Swells (2x-oversampled Moog ladder warmth)
 *  - Vintage Felt-Rhodes Suitcase EP (wide stereo keyboard staging + autopan)
 *  - Analog Moog Sub & Pulse Bass (dead-center mono sub + oversampled ladder grit + sidechain)
 *  - Dark Modular Tactical Arp (Sarah Schachner / MW2019 syncopated sequencer)
 *  - Wide Cinematic Analog Horizon Pad & Ethereal Glass-Harmonic Shimmer
 *  - AAA Tactical & Middle Eastern Percussion Ensemble (kick, war-drum/taiko, bendir, darbuka,
 *    stereo-slap hybrid snare, 6-oscillator bronze metallic hi-hats/cymbals, tactical clicks)
 */

import { clamp } from '../../src/core/math.ts';
import type { Rng } from '../../src/core/rng.ts';
import { blepPulse, blepSaw, midiToHz, MoogLadder, SvfFilter } from './dsp.ts';

const TWO_PI = Math.PI * 2;
const CTRL_MASK = 15; // High-resolution 3 kHz control rate (offline bake has generous budget)

export interface MusicStems {
  sr: number;
  dryL: Float32Array;
  dryR: Float32Array;
  padL: Float32Array;
  padR: Float32Array;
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

/** 4-point Catmull-Rom cubic fractional delay read (glassy smooth highs & pitch slides). */
function readCubic(buf: Float32Array, pos: number, len: number): number {
  const i1 = pos | 0;
  const f = pos - i1;
  const i0 = (i1 - 1 + len) % len;
  const i2 = (i1 + 1) % len;
  const i3 = (i1 + 2) % len;
  const y0 = buf[i0];
  const y1 = buf[i1];
  const y2 = buf[i2];
  const y3 = buf[i3];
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
  } = {}
): void {
  const sr = stems.sr;
  const startIdx = Math.max(0, Math.round(startSec * sr));
  const totalSec = durSec + 0.68;
  const n = Math.min(Math.round(totalSec * sr), stems.dryL.length - startIdx);
  if (n <= 16) return;

  const targetHz = midiToHz(midiNote);
  const startHz = opts.slideFromMidi !== undefined ? midiToHz(opts.slideFromMidi) : targetHz;
  const slideSamples = Math.max(1, Math.round((opts.slideSec ?? 0.065) * sr));
  const minHz = Math.min(targetHz, startHz);

  const maxDelay = Math.ceil(sr / Math.max(55, minHz)) + 12;
  const lineA = new Float32Array(maxDelay);
  const lineB = new Float32Array(maxDelay);
  const d0A = sr / startHz;

  // Risha plectrum excitation with pick-position comb + subtle fingernail snap
  const pickPos = 0.2 + rng.range(-0.04, 0.04);
  const excLen = Math.min(maxDelay - 4, Math.max(12, Math.round(d0A)));
  const excLP = new SvfFilter(sr);
  excLP.set(2800 + vel * 4000, 0.78);
  const rawExc = new Float32Array(excLen);
  for (let i = 0; i < excLen; i++) {
    const win = Math.sin((Math.PI * i) / excLen);
    const noise = rng.signed() * 0.8 + Math.sin((TWO_PI * i) / excLen) * 0.34;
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
  const revAmt = opts.revSend ?? 0.38;
  const dlyAmt = opts.dlySend ?? 0.42;
  const releaseStart = Math.round(durSec * sr);

  const loopDamp = clamp(0.9973 - (targetHz - 140) * 0.0000028, 0.993, 0.9976);
  const lpBlend = clamp(0.22 + vel * 0.22, 0.2, 0.48);

  let wA = excLen % maxDelay;
  let wB = excLen % maxDelay;
  let prevA = 0;
  let prevB = 0;

  const { dryL, dryR, revL, revR, dlyL, dlyR } = stems;

  for (let i = 0; i < n; i++) {
    const slideT = i < slideSamples ? i / slideSamples : 1;
    const ease = 1 - (1 - slideT) * (1 - slideT);
    const curHz = startHz + (targetHz - startHz) * ease;
    const delayA = sr / curHz - 0.5;
    const delayB = sr / (curHz * 1.0031) - 0.5;

    let rA = wA - delayA;
    if (rA < 0) rA += maxDelay;
    const sA = readCubic(lineA, rA, maxDelay);

    let rB = wB - delayB;
    if (rB < 0) rB += maxDelay;
    const sB = readCubic(lineB, rB, maxDelay);

    const relDamp = i > releaseStart ? 0.986 : loopDamp;
    const nextA = (sA * (1 - lpBlend) + prevA * lpBlend) * relDamp;
    prevA = sA;
    const nextB = (sB * (1 - lpBlend) + prevB * lpBlend) * relDamp;
    prevB = sB;

    lineA[wA] = nextA;
    lineB[wB] = nextB;
    wA = (wA + 1) % maxDelay;
    wB = (wB + 1) % maxDelay;

    const raw = (sA + sB * 0.86) * 0.45;
    const clean = hp.hp(raw);
    const woody =
      clean * 0.72 +
      body1.bp(clean) * 0.34 +
      body2.bp(clean) * 0.38 +
      body3.bp(clean) * 0.26 +
      sparkle.bp(clean) * 0.24;
    const out = woody * (i < 38 ? i / 38 : 1);

    const idx = startIdx + i;
    const vL = out * (pL * 0.9 + rL * 0.14);
    const vR = out * (pR * 0.9 + rR * 0.14);
    dryL[idx] += vL;
    dryR[idx] += vR;
    revL[idx] += vL * revAmt;
    revR[idx] += vR * revAmt;
    dlyL[idx] += vL * dlyAmt;
    dlyR[idx] += vR * dlyAmt;
  }
}

/** Warm Fingerpicked Nylon-String Acoustic Guitar (left-stage organic stereo foil to the Oud). */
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
  const startIdx = Math.max(0, Math.round(startSec * sr));
  const n = Math.min(Math.round((durSec + 0.75) * sr), stems.dryL.length - startIdx);
  if (n <= 16) return;

  const hz = midiToHz(midiNote);
  const maxDelay = Math.ceil(sr / Math.max(60, hz)) + 10;
  const line = new Float32Array(maxDelay);
  const delay = sr / hz - 0.5;
  const excLen = Math.min(maxDelay - 4, Math.max(12, Math.round(sr / hz)));

  // Soft finger-pad pluck (warmer, rounder than the oud's risha plectrum)
  const excLP = new SvfFilter(sr);
  excLP.set(1400 + vel * 1800, 0.72);
  for (let i = 0; i < excLen; i++) {
    const win = Math.sin((Math.PI * i) / excLen);
    line[i] = excLP.lp(rng.signed() * 0.65 + Math.sin((TWO_PI * i) / excLen) * 0.45) * win * vel;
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

  let w = excLen % maxDelay;
  let prev = 0;
  const { dryL, dryR, revL, revR, dlyL, dlyR } = stems;

  for (let i = 0; i < n; i++) {
    let r = w - delay;
    if (r < 0) r += maxDelay;
    const s = readCubic(line, r, maxDelay);
    const next = (s * 0.68 + prev * 0.32) * (i > relStart ? 0.988 : loopDamp);
    prev = s;
    line[w] = next;
    w = (w + 1) % maxDelay;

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

/** Dark Velvet String Orchestra Section (6-voice wide stereo celli/violas/violins).
 *  Zero harsh sawtooth buzz — silk-smooth bowed harmonic contour seated inside the hall. */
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
  } = {}
): void {
  if (notes.length === 0) return;
  const sr = stems.sr;
  const level = opts.level ?? 0.2;
  const revSend = opts.revSend ?? 0.85;
  const brightness = opts.brightness ?? 0.5;
  const panCenter = opts.panCenter ?? 0;
  const panSpread = opts.panSpread ?? 0.78;
  const firstStart = notes[0].startSec;
  const lastNote = notes[notes.length - 1];
  const endSec = lastNote.startSec + lastNote.durSec + 1.3;
  const startIdx = Math.max(0, Math.round(firstStart * sr));
  const totalLen = Math.min(Math.round((endSec - firstStart) * sr), stems.dryL.length - startIdx);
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
    let curHz = midiToHz(notes[0].slideFromMidi ?? notes[0].midi) * v.oct;
    let targetHz = midiToHz(notes[0].midi) * v.oct;
    let env = 0;
    let noteAgeSec = 0;
    let pitchSlew = 1 - Math.exp(-1 / (0.065 * sr));
    const attCoeff = 1 - Math.exp(-1 / (0.2 * sr));
    const relCoeff = 1 - Math.exp(-1 / (0.3 * sr));
    const voiceGain = (level / Math.sqrt(voices.length)) * (v.oct < 1 ? 0.76 : 1);

    for (let i = 0; i < totalLen; i++) {
      const tSec = firstStart + i / sr;

      while (noteIdx + 1 < notes.length && tSec >= notes[noteIdx + 1].startSec) {
        noteIdx++;
        const n = notes[noteIdx];
        targetHz = midiToHz(n.midi) * v.oct;
        if (n.slideFromMidi !== undefined) curHz = midiToHz(n.slideFromMidi) * v.oct;
        noteAgeSec = 0;
        const slideSec = n.slideSec ?? 0.075;
        pitchSlew = 1 - Math.exp(-1 / (Math.max(0.02, slideSec) * sr));
      }

      const active = notes[noteIdx];
      const localT = tSec - active.startSec;
      const isReleasing = localT > active.durSec;
      noteAgeSec += 1 / sr;

      curHz += (targetHz - curHz) * pitchSlew;

      const vibDepth = clamp((noteAgeSec - 0.22) / 0.44, 0, 1) * 0.0026;
      vibPh += (TWO_PI * v.vibRate) / sr;
      const hz = curHz * (1 + v.detune + Math.sin(vibPh) * vibDepth);

      let targetEnv = 0;
      if (!isReleasing) {
        const frac = clamp(localT / Math.max(0.1, active.durSec), 0, 1);
        const swell = 0.74 + 0.3 * Math.sin(frac * Math.PI * 0.9);
        targetEnv = active.vel * swell;
      }
      env += (targetEnv - env) * (targetEnv > env ? attCoeff : relCoeff);
      if (env < 1e-5 && isReleasing) continue;

      const dt = hz / sr;
      ph1 += dt;
      if (ph1 >= 1) ph1 -= 1;
      ph2 += dt * 2;
      if (ph2 >= 1) ph2 -= 1;

      const saw = blepSaw(ph1, dt);
      const fund = Math.sin(ph1 * TWO_PI);
      const oct = Math.sin(ph2 * TWO_PI);
      const rosin = rosinBp.bp(rng.signed()) * 0.03;
      const raw = saw * 0.42 + fund * 0.44 + oct * 0.14 + rosin;

      if ((i & CTRL_MASK) === 0) {
        const cut = 700 + brightness * 960 + env * 720 + hz * 1.1;
        lp1.set(cut, 0.68);
        lp2.set(cut * 1.25, 0.65);
      }

      const smooth = lp2.lp(lp1.lp(raw));
      const warm = hp.hp(smooth + warmth.bp(smooth) * 0.22);

      const idx = startIdx + i;
      const duck = 1 - kickDuck[idx] * 0.18;
      const out = warm * env * voiceGain * duck;
      const sL = out * pL;
      const sR = out * pR;
      dryL[idx] += sL * 0.68;
      dryR[idx] += sR * 0.68;
      revL[idx] += sL * revSend;
      revR[idx] += sR * revSend;
    }
  }
}

/** Dark Cinema Low Brass / Muted French Horn Swell (Hans Zimmer / Sicario / MW2019 weight!).
 *  Driven through 2x-oversampled Moog 4-pole ladder filter for golden analog warmth. */
export function renderCinemaBrassSwell(
  stems: MusicStems,
  rng: Rng,
  midiNotes: readonly number[],
  startSec: number,
  durSec: number,
  level: number
): void {
  const sr = stems.sr;
  const startIdx = Math.max(0, Math.round(startSec * sr));
  const relSec = 1.4;
  const n = Math.min(Math.round((durSec + relSec) * sr), stems.dryL.length - startIdx);
  if (n <= 32) return;

  const detunes = [-0.0052, -0.0018, 0.0019, 0.0055];
  const pans = [-0.58, -0.18, 0.18, 0.58];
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
      let driftPh = rng.float() * TWO_PI;
      const driftInc = (TWO_PI * rng.range(0.18, 0.35)) / sr;
      const attLen = Math.round(Math.min(1.1, durSec * 0.48) * sr);
      const relIdx = Math.round(durSec * sr);
      const relLen = Math.round(relSec * sr);
      const scale = level / Math.sqrt(midiNotes.length * detunes.length);

      for (let i = 0; i < n; i++) {
        let env = 1;
        if (i < attLen) {
          const x = i / attLen;
          env = x * x * (3 - 2 * x);
        } else if (i > relIdx) {
          const x = clamp((i - relIdx) / relLen, 0, 1);
          env = (1 - x) * (1 - x);
        }

        driftPh += driftInc;
        const curDt = dt * (1 + Math.sin(driftPh) * 0.0015);
        ph += curDt;
        if (ph >= 1) ph -= 1;

        if ((i & CTRL_MASK) === 0) {
          // Brass bloom: cutoff swells open with the dynamic arc
          ladder.set(220 + env * env * 1350, 0.22);
        }

        const raw = blepSaw(ph, curDt) * 0.78 + blepPulse(ph, curDt, 0.34) * 0.22;
        const warm = hp.hp(ladder.process(raw * 1.25));
        const idx = startIdx + i;
        const duck = 1 - kickDuck[idx] * 0.32;
        const out = warm * env * scale * duck;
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

/** Warm Tactical Felt-Rhodes Suitcase Electric Piano note. */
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
  const startIdx = Math.max(0, Math.round(startSec * sr));
  const releaseSec = 0.85;
  const n = Math.min(Math.round((durSec + releaseSec) * sr), stems.dryL.length - startIdx);
  if (n <= 16) return;

  const hz = midiToHz(midiNote);
  const basePan = clamp((midiNote - 58) * 0.042, -0.78, 0.78);
  const revAmt = opts.revSend ?? 0.42;
  const dlyAmt = opts.dlySend ?? 0.18;

  const lp = new SvfFilter(sr);
  const hp = new SvfFilter(sr);
  lp.set(1750 + vel * 2500, 0.7);
  hp.set(130, 0.7);

  const w1 = (TWO_PI * hz) / sr;
  const w2 = w1 * 2.0005;
  const w3 = w1 * 3.0012;
  const wTine = w1 * 7.01;
  const tremInc = (TWO_PI * 2.45) / sr;
  let tremPh = rng.float() * TWO_PI;

  const releaseIdx = Math.round(durSec * sr);
  const attackSamples = Math.max(1, Math.round(0.008 * sr));
  const decayRate = 1 / (sr * (1.42 + (72 - midiNote) * 0.025));
  const tineDecay = 1 / (sr * 0.078);
  const barkDecay = 1 / (sr * 0.24);
  const relRate = 1 / (sr * 0.28);

  let ph1 = rng.float() * TWO_PI;
  let ph2 = rng.float() * TWO_PI;
  let ph3 = rng.float() * TWO_PI;
  let phTine = rng.float() * TWO_PI;
  let env = 1;
  let tineEnv = 1;
  let barkEnv = 1;

  const { dryL, dryR, revL, revR, dlyL, dlyR } = stems;

  for (let i = 0; i < n; i++) {
    const att = i < attackSamples ? i / attackSamples : 1;
    env *= i > releaseIdx ? 1 - relRate : 1 - decayRate;
    tineEnv *= 1 - tineDecay;
    barkEnv *= 1 - barkDecay;

    ph1 += w1;
    ph2 += w2;
    ph3 += w3;
    phTine += wTine;
    tremPh += tremInc;

    const thump = i < sr * 0.011 ? rng.signed() * (1 - i / (sr * 0.011)) * 0.14 * vel : 0;
    const body =
      Math.sin(ph1) * 0.78 +
      Math.sin(ph2) * (0.22 + 0.26 * vel * barkEnv) +
      Math.sin(ph3) * (0.06 + 0.14 * vel * barkEnv) +
      Math.sin(phTine) * (0.15 * vel * tineEnv) +
      thump;

    const driven = Math.tanh(body * (1.05 + vel * 0.55));
    const sig = hp.hp(lp.lp(driven)) * att * env * vel * 0.165;

    const curPan = basePan + Math.sin(tremPh) * 0.22;
    const [pL, pR] = panGains(curPan);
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

/** Analog Moog Sub & Pulse Bass — dead-center mono sub + 2x-oversampled Moog ladder grit. */
export function renderMoogBass(
  stems: MusicStems,
  rng: Rng,
  midiNote: number,
  startSec: number,
  durSec: number,
  vel: number,
  grit = 0.4
): void {
  const sr = stems.sr;
  const startIdx = Math.max(0, Math.round(startSec * sr));
  const relSec = 0.18;
  const n = Math.min(Math.round((durSec + relSec) * sr), stems.dryL.length - startIdx);
  if (n <= 16) return;

  const hz = midiToHz(midiNote);
  const dt = hz / sr;
  const dtDet = (hz * 1.0028) / sr;
  const subInc = (TWO_PI * hz) / sr;

  const ladder = new MoogLadder(sr);
  const attSamples = Math.max(1, Math.round(0.01 * sr));
  const relIdx = Math.round(durSec * sr);
  const relRate = 1 / (sr * 0.065);
  const fltDecay = 1 / (sr * 0.22);

  let phA = rng.float();
  let phB = rng.float();
  let phSub = 0;
  let ampEnv = 1;
  let fltEnv = 1;

  const { dryL, dryR, kickDuck } = stems;

  for (let i = 0; i < n; i++) {
    const att = i < attSamples ? i / attSamples : 1;
    if (i > relIdx) ampEnv *= 1 - relRate;
    fltEnv *= 1 - fltDecay;

    phA += dt;
    if (phA >= 1) phA -= 1;
    phB += dtDet;
    if (phB >= 1) phB -= 1;
    phSub += subInc;

    if ((i & CTRL_MASK) === 0) {
      const cutoff = 125 + grit * 290 + fltEnv * (280 + grit * 860) * vel;
      ladder.set(cutoff, 0.28 + grit * 0.18);
    }

    const sub = Math.sin(phSub);
    const oscMid = blepSaw(phA, dt) * 0.6 + blepPulse(phB, dtDet, 0.36) * 0.4;
    const filtered = ladder.process(oscMid * (1.2 + grit * 0.9));
    const combined = sub * 0.72 + filtered * (0.42 + grit * 0.28);

    const idx = startIdx + i;
    const sidechain = 1 - kickDuck[idx] * 0.64;
    const out = combined * att * ampEnv * vel * 0.37 * sidechain;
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
  const startIdx = Math.max(0, Math.round(startSec * sr));
  const n = Math.min(Math.round((durSec + 0.16) * sr), stems.dryL.length - startIdx);
  if (n <= 8) return;

  const hz = midiToHz(midiNote);
  const dt = hz / sr;
  const dt2 = (hz * 1.0045) / sr;
  const flt = new SvfFilter(sr);
  const hp = new SvfFilter(sr);
  hp.set(190, 0.7);

  const attSamples = Math.max(1, Math.round(0.0022 * sr));
  const ampDecay = 1 / (sr * (0.088 + macroOpen * 0.085));
  const fltDecay = 1 / (sr * (0.06 + macroOpen * 0.072));
  const [pL, pR] = panGains(pan);

  let ph1 = rng.float();
  let ph2 = rng.float();
  let amp = 1;
  let fEnv = 1;

  const { dryL, dryR, revL, revR, dlyL, dlyR } = stems;

  for (let i = 0; i < n; i++) {
    const att = i < attSamples ? i / attSamples : 1;
    amp *= 1 - ampDecay;
    fEnv *= 1 - fltDecay;

    ph1 += dt;
    if (ph1 >= 1) ph1 -= 1;
    ph2 += dt2;
    if (ph2 >= 1) ph2 -= 1;

    if ((i & CTRL_MASK) === 0) {
      const cut = 260 + macroOpen * 1750 + fEnv * (820 + macroOpen * 2900) * vel;
      flt.set(cut, 1.7 + macroOpen * 0.75);
    }

    const click = i < 34 ? rng.signed() * (1 - i / 34) * 0.28 : 0;
    const raw = blepSaw(ph1, dt) * 0.56 + blepPulse(ph2, dt2, 0.28) * 0.44 + click;
    const sig = Math.tanh(hp.hp(flt.lp(raw)) * 1.25) * att * amp * vel * 0.175;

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

/** Wide 6-voice detuned stereo analog horizon pad (routed to pad bus for dual-BBD chorus). */
export function renderCinematicPad(
  stems: MusicStems,
  rng: Rng,
  midiNotes: readonly number[],
  startSec: number,
  durSec: number,
  level: number,
  brightness: number
): void {
  const sr = stems.sr;
  const startIdx = Math.max(0, Math.round(startSec * sr));
  const relSec = 1.65;
  const n = Math.min(Math.round((durSec + relSec) * sr), stems.padL.length - startIdx);
  if (n <= 32) return;

  const detunes = [-0.0074, -0.0035, -0.001, 0.0011, 0.0037, 0.0077];
  const pans = [-0.95, -0.62, -0.25, 0.25, 0.62, 0.95];
  const totalVoices = midiNotes.length * detunes.length;

  const phases = new Float64Array(totalVoices);
  const dts = new Float64Array(totalVoices);
  const gL = new Float64Array(totalVoices);
  const gR = new Float64Array(totalVoices);
  const driftPh = new Float64Array(totalVoices);
  const driftInc = new Float64Array(totalVoices);

  let vi = 0;
  for (const m of midiNotes) {
    const baseHz = midiToHz(m);
    for (let d = 0; d < detunes.length; d++) {
      phases[vi] = rng.float();
      dts[vi] = (baseHz * (1 + detunes[d])) / sr;
      const [pL, pR] = panGains(pans[d]);
      gL[vi] = pL;
      gR[vi] = pR;
      driftPh[vi] = rng.float() * TWO_PI;
      driftInc[vi] = (TWO_PI * rng.range(0.14, 0.34)) / sr;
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
  const { padL, padR, revL, revR, kickDuck } = stems;

  for (let i = 0; i < n; i++) {
    let env = 1;
    if (i < attSamples) {
      const x = i / attSamples;
      env = x * x * (3 - 2 * x);
    } else if (i > relIdx) {
      const x = clamp((i - relIdx) / relSamples, 0, 1);
      env = (1 - x) * (1 - x);
    }

    if ((i & CTRL_MASK) === 0) {
      const sweepPos = clamp(i / Math.max(1, relIdx), 0, 1);
      const cutoff =
        450 + brightness * 1750 + Math.sin(sweepPos * Math.PI) * (280 + brightness * 680);
      fltL.set(cutoff, 0.8);
      fltR.set(cutoff * 1.04, 0.8);
    }

    let sumL = 0;
    let sumR = 0;
    for (let v = 0; v < totalVoices; v++) {
      driftPh[v] += driftInc[v];
      const dt = dts[v] * (1 + Math.sin(driftPh[v]) * 0.0012);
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
  const startIdx = Math.max(0, Math.round(startSec * sr));
  const n = Math.min(Math.round(2.5 * sr), stems.dryL.length - startIdx);
  if (n <= 16) return;

  const hz = midiToHz(midiNote);
  const w1 = (TWO_PI * hz) / sr;
  const w2 = (TWO_PI * hz * 2.001) / sr;
  const [pL, pR] = panGains(pan);
  let ph1 = rng.float() * TWO_PI;
  let ph2 = rng.float() * TWO_PI;
  const { dryL, dryR, revL, revR, dlyL, dlyR } = stems;

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const env = (i < 320 ? i / 320 : 1) * Math.exp(-t * 1.55);
    ph1 += w1;
    ph2 += w2;
    const sig =
      (Math.sin(ph1) * 0.78 + Math.sin(ph2) * 0.22 * Math.exp(-t * 3.5)) * env * vel * 0.085;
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
  const startIdx = Math.max(0, Math.round(startSec * sr));
  const n = Math.min(Math.round(0.48 * sr), stems.dryL.length - startIdx);
  if (n <= 8) return;

  const clickLp = new SvfFilter(sr);
  clickLp.set(2900, 0.85);

  let phase = 0;
  let knockPh = 0;
  const { dryL, dryR, kickDuck } = stems;

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const hz = 40 + 130 * Math.exp(-t * 42);
    phase += (TWO_PI * hz) / sr;
    knockPh += (TWO_PI * 105) / sr;
    const bodyEnv = Math.exp(-t * 7.5) * (i < 32 ? i / 32 : 1);
    const knockEnv = Math.exp(-t * 44);
    const clickEnv = Math.exp(-t * 195);
    const click =
      clickLp.lp(rng.signed() * 0.52 + Math.sin(t * TWO_PI * 1700) * 0.48) * clickEnv * 0.5;
    const sig =
      Math.tanh((Math.sin(phase) * bodyEnv + Math.sin(knockPh) * knockEnv * 0.36 + click) * 1.52) *
      vel *
      0.56;

    const idx = startIdx + i;
    dryL[idx] += sig;
    dryR[idx] += sig;

    const sc = Math.exp(-t * 10.6) * vel;
    if (sc > kickDuck[idx]) kickDuck[idx] = sc;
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
  const startIdx = Math.max(0, Math.round(startSec * sr));
  const n = Math.min(Math.round(1.15 * sr), stems.dryL.length - startIdx);
  if (n <= 8) return;

  const skinLp = new SvfFilter(sr);
  skinLp.set(1050, 0.9);
  const [pL, pR] = panGains(pan);

  let ph1 = 0,
    ph2 = 0;
  const { dryL, dryR, revL, revR } = stems;

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const hz = 54 + 52 * Math.exp(-t * 22);
    ph1 += (TWO_PI * hz) / sr;
    ph2 += (TWO_PI * hz * 1.56) / sr;
    const skin = skinLp.lp(rng.signed()) * Math.exp(-t * 32) * 0.65;
    const body = Math.sin(ph1) * Math.exp(-t * 3.6) + Math.sin(ph2) * Math.exp(-t * 8.2) * 0.44;
    const sig = Math.tanh((body + skin) * 1.5) * (i < 56 ? i / 56 : 1) * vel * 0.46;
    const idx = startIdx + i;
    const vL = sig * pL;
    const vR = sig * pR;
    dryL[idx] += vL;
    dryR[idx] += vR;
    revL[idx] += vL * 0.92;
    revR[idx] += vR * 0.92;
  }
}

/** Middle Eastern Bendir / Frame Drum (low warm "Doum" + subtle snare-gut buzz). */
export function renderBendir(
  stems: MusicStems,
  rng: Rng,
  startSec: number,
  vel: number,
  pan: number,
  pitchScale = 1
): void {
  const sr = stems.sr;
  const startIdx = Math.max(0, Math.round(startSec * sr));
  const n = Math.min(Math.round(0.52 * sr), stems.dryL.length - startIdx);
  if (n <= 8) return;

  const f0 = 86 * pitchScale;
  const buzzBp = new SvfFilter(sr);
  buzzBp.set(1750, 1.8);
  const [pL, pR] = panGains(pan);

  let ph1 = 0,
    ph2 = 0,
    ph3 = 0;
  const { dryL, dryR, revL, revR } = stems;

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const att = i < 80 ? i / 80 : 1;
    const bend = 1 + 0.14 * vel * Math.exp(-t * 28);
    ph1 += (TWO_PI * f0 * bend) / sr;
    ph2 += (TWO_PI * f0 * 1.594 * bend) / sr;
    ph3 += (TWO_PI * f0 * 2.136) / sr;

    const e1 = Math.exp(-t * 6.8);
    const e2 = Math.exp(-t * 14.5);
    const e3 = Math.exp(-t * 24);
    const buzz = buzzBp.bp(rng.signed()) * Math.exp(-t * 18) * 0.18 * vel;
    const sig =
      Math.tanh(
        (Math.sin(ph1) * e1 * 0.78 + Math.sin(ph2) * e2 * 0.34 + Math.sin(ph3) * e3 * 0.18 + buzz) *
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
  }
}

/** Crisp Darbuka / Goblet Drum "Tek" or "Ka" rim articulation. */
export function renderDarbukaTek(
  stems: MusicStems,
  rng: Rng,
  startSec: number,
  vel: number,
  pan: number,
  bright = true
): void {
  const sr = stems.sr;
  const startIdx = Math.max(0, Math.round(startSec * sr));
  const n = Math.min(Math.round(0.15 * sr), stems.dryL.length - startIdx);
  if (n <= 8) return;

  const base = bright ? 575 : 445;
  const slapBp = new SvfFilter(sr);
  slapBp.set(bright ? 3800 : 2550, 1.5);
  const [pL, pR] = panGains(pan);

  let ph1 = 0,
    ph2 = 0,
    ph3 = 0;
  const { dryL, dryR, revL, revR, dlyL, dlyR } = stems;

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    ph1 += (TWO_PI * base) / sr;
    ph2 += (TWO_PI * base * 2.18) / sr;
    ph3 += (TWO_PI * base * 3.74) / sr;

    const ring =
      Math.sin(ph1) * Math.exp(-t * 32) * 0.55 +
      Math.sin(ph2) * Math.exp(-t * 52) * 0.38 +
      Math.sin(ph3) * Math.exp(-t * 78) * 0.22;
    const slap = slapBp.bp(rng.signed()) * Math.exp(-t * 95) * 0.78;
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
  }
}

/** Hybrid Tactical Snare / Rimshot with micro-delayed stereo slap spread & dark hall crack. */
export function renderTacticalSnare(
  stems: MusicStems,
  rng: Rng,
  startSec: number,
  vel: number,
  pan = 0,
  rimOnly = false
): void {
  const sr = stems.sr;
  const startIdx = Math.max(0, Math.round(startSec * sr));
  const n = Math.min(Math.round((rimOnly ? 0.15 : 0.32) * sr), stems.dryL.length - startIdx);
  if (n <= 8) return;

  const wireBpL = new SvfFilter(sr);
  const wireBpR = new SvfFilter(sr);
  const rimBp = new SvfFilter(sr);
  wireBpL.set(2500, 0.78);
  wireBpR.set(2700, 0.78);
  rimBp.set(980, 3.5);
  const [pL, pR] = panGains(pan);

  let phTone = 0;
  let phRim = 0;
  const { dryL, dryR, revL, revR } = stems;

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const toneHz = 195 + 118 * Math.exp(-t * 70);
    phTone += (TWO_PI * toneHz) / sr;
    phRim += (TWO_PI * 1460) / sr;

    const rim = (Math.sin(phRim) * 0.46 + rimBp.bp(rng.signed()) * 0.9) * Math.exp(-t * 74);
    const body = rimOnly ? 0 : Math.sin(phTone) * Math.exp(-t * 22) * 0.68;

    // 3-tap micro-delayed stereo clap/wire burst gives genuine AAA studio snare width!
    const slapEnv =
      Math.exp(-t * 15) * 0.75 +
      (t > 0.007 ? Math.exp(-(t - 0.007) * 58) * 0.45 : 0) +
      (t > 0.013 ? Math.exp(-(t - 0.013) * 42) * 0.35 : 0);
    const wDecay = rimOnly ? Math.exp(-t * 48) * 0.34 : slapEnv;
    const wireL = wireBpL.bp(rng.signed()) * wDecay;
    const wireR = wireBpR.bp(rng.signed()) * wDecay;

    const core = rim * 0.8 + body;
    const outL = Math.tanh((core * pL + wireL * 0.85) * 1.32) * vel * 0.34;
    const outR = Math.tanh((core * pR + wireR * 0.85) * 1.32) * vel * 0.34;

    const idx = startIdx + i;
    dryL[idx] += outL;
    dryR[idx] += outR;
    revL[idx] += outL * (rimOnly ? 0.4 : 0.64);
    revR[idx] += outR * (rimOnly ? 0.4 : 0.64);
  }
}

/** 6-Oscillator Inharmonic Metallic Bronze Hi-Hat (closed or half-open) + Tactical Micro-Click. */
export function renderBronzeHat(
  stems: MusicStems,
  rng: Rng,
  startSec: number,
  vel: number,
  pan: number,
  open = false
): void {
  const sr = stems.sr;
  const startIdx = Math.max(0, Math.round(startSec * sr));
  const dur = open ? 0.24 : 0.058;
  const n = Math.min(Math.round(dur * sr), stems.dryL.length - startIdx);
  if (n <= 8) return;

  // Classic bronze inharmonic frequency ratios (TR-808 / real metallic cymbal partials)
  const ratios = [1.0, 1.342, 1.231, 1.653, 1.952, 2.152];
  const base = 335 + rng.range(-12, 12);
  const incs = ratios.map((r): number => (TWO_PI * base * r) / sr);
  const phs = new Float64Array(6);
  for (let k = 0; k < 6; k++) phs[k] = rng.float() * TWO_PI;

  const hp = new SvfFilter(sr);
  const bp = new SvfFilter(sr);
  hp.set(6200, 0.8);
  bp.set(9400, 1.3);
  const [pL, pR] = panGains(pan);
  const decay = open ? 13.5 : 58;
  const { dryL, dryR, revL, revR } = stems;

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let metal = 0;
    for (let k = 0; k < 6; k++) {
      phs[k] += incs[k];
      metal += Math.sin(phs[k]) > 0 ? 1 : -1;
    }
    const raw = metal * 0.14 + rng.signed() * 0.55;
    const filtered = hp.hp(raw) * 0.55 + bp.bp(raw) * 0.65;
    const env = (i < 24 ? i / 24 : 1) * Math.exp(-t * decay);
    const sig = filtered * env * vel * (open ? 0.12 : 0.11);

    const idx = startIdx + i;
    const vL = sig * pL;
    const vR = sig * pR;
    dryL[idx] += vL;
    dryR[idx] += vR;
    revL[idx] += vL * (open ? 0.42 : 0.18);
    revR[idx] += vR * (open ? 0.42 : 0.18);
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
  const startIdx = Math.max(0, Math.round(startSec * sr));
  const n = Math.min(Math.round(0.036 * sr), stems.dryL.length - startIdx);
  if (n <= 8) return;

  const bp = new SvfFilter(sr);
  bp.set(5900 + rng.range(-400, 500), 4.2);
  const [pL, pR] = panGains(pan);
  const { dryL, dryR, revL, revR } = stems;

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const env = (i < 16 ? i / 16 : 1) * Math.exp(-t * 115);
    const sig = bp.bp(rng.signed()) * env * vel * 0.15;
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
  const swellStart = Math.max(0, impactSec - swellDurSec);
  const startIdx = Math.round(swellStart * sr);
  const impactIdx = Math.round(impactSec * sr);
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
    if ((i & CTRL_MASK) === 0) {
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
    revL[idx] += sL * 1.0;
    revR[idx] += sR * 1.0;
  }

  const boomLen = Math.min(Math.round(1.7 * sr), dryL.length - impactIdx);
  let ph = 0;
  for (let i = 0; i < boomLen; i++) {
    const idx = impactIdx + i;
    if (idx < 0 || idx >= dryL.length) continue;
    const t = i / sr;
    const hz = 33 + 68 * Math.exp(-t * 14);
    ph += (TWO_PI * hz) / sr;
    const env = Math.exp(-t * 2.4) * (i < 90 ? i / 90 : 1);
    const sig = Math.tanh(Math.sin(ph) * 1.48) * env * level * 0.38;
    dryL[idx] += sig;
    dryR[idx] += sig;
    revL[idx] += sig * 0.3;
    revR[idx] += sig * 0.3;
  }
}
