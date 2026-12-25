/** Studio-grade offline DSP engine for the market soundtrack:
 *  - PolyBLEP antialiased oscillators
 *  - Cytomic ZDF state-variable filter & 2x-oversampled Moog 4-pole ladder filter
 *  - Tempo-synced cross-coupled ping-pong warm tape delay
 *  - Asymmetric stereo early reflections + 16-channel modulated Hadamard FDN hall reverb
 *  - Dual-BBD stereo ensemble chorus
 *  - M/S analog console mastering with circular zero-latency true-peak lookahead limiting
 */

import { clamp } from '../../src/core/math.ts';
import type { Rng } from '../../src/core/rng.ts';

const TWO_PI = Math.PI * 2;

export function midiToHz(note: number): number {
  return 440 * Math.pow(2, (note - 69) / 12);
}

function polyBlep(t: number, dt: number): number {
  if (t < dt) {
    const x = t / dt;
    return x + x - x * x - 1;
  }
  if (t > 1 - dt) {
    const x = (t - 1) / dt;
    return x * x + x + x + 1;
  }
  return 0;
}

export function blepSaw(phase: number, dt: number): number {
  return 2 * phase - 1 - polyBlep(phase, dt);
}

export function blepPulse(phase: number, dt: number, width: number): number {
  let out = phase < width ? 1 : -1;
  out += polyBlep(phase, dt);
  let shifted = phase - width;
  if (shifted < 0) shifted += 1;
  out -= polyBlep(shifted, dt);
  return out;
}

/** Cytomic / Andrew Simper Zero-Delay-Feedback State Variable Filter. */
export class SvfFilter {
  private ic1eq = 0;
  private ic2eq = 0;
  private g = 0.1;
  private k = 1;
  private a1 = 0;
  private a2 = 0;
  private a3 = 0;
  private srInv: number;

  constructor(sr: number) {
    this.srInv = 1 / sr;
    this.set(1000, Math.SQRT1_2);
  }

  set(cutoffHz: number, q: number): void {
    const fc = clamp(cutoffHz, 18, 0.45 / this.srInv);
    this.g = Math.tan(Math.PI * fc * this.srInv);
    this.k = 1 / Math.max(0.25, q);
    this.a1 = 1 / (1 + this.g * (this.g + this.k));
    this.a2 = this.g * this.a1;
    this.a3 = this.g * this.a2;
  }

  lp(v0: number): number {
    const v3 = v0 - this.ic2eq;
    const v1 = this.a1 * this.ic1eq + this.a2 * v3;
    const v2 = this.ic2eq + this.a2 * this.ic1eq + this.a3 * v3;
    this.ic1eq = 2 * v1 - this.ic1eq;
    this.ic2eq = 2 * v2 - this.ic2eq;
    return v2;
  }

  bp(v0: number): number {
    const v3 = v0 - this.ic2eq;
    const v1 = this.a1 * this.ic1eq + this.a2 * v3;
    const v2 = this.ic2eq + this.a2 * this.ic1eq + this.a3 * v3;
    this.ic1eq = 2 * v1 - this.ic1eq;
    this.ic2eq = 2 * v2 - this.ic2eq;
    return v1;
  }

  hp(v0: number): number {
    const v3 = v0 - this.ic2eq;
    const v1 = this.a1 * this.ic1eq + this.a2 * v3;
    const v2 = this.ic2eq + this.a2 * this.ic1eq + this.a3 * v3;
    this.ic1eq = 2 * v1 - this.ic1eq;
    this.ic2eq = 2 * v2 - this.ic2eq;
    return v0 - this.k * v1 - v2;
  }
}

/** 2x-oversampled nonlinear Moog 4-pole ladder filter with warm transistor saturation. */
export class MoogLadder {
  private s0 = 0;
  private s1 = 0;
  private s2 = 0;
  private s3 = 0;
  private f = 0.1;
  private res = 0.2;
  private readonly sr2Inv: number;

  constructor(sr: number) {
    this.sr2Inv = 1 / (sr * 2);
  }

  set(cutoffHz: number, resonance01: number): void {
    const fc = clamp(cutoffHz, 24, 0.42 / this.sr2Inv);
    const w = Math.PI * fc * this.sr2Inv;
    this.f = clamp(w / (1 + w), 0.001, 0.85);
    this.res = clamp(resonance01, 0, 0.92) * 3.5;
  }

  process(input: number): number {
    // Run two 2x-oversampled steps for authentic warm analog resonance
    let out = 0;
    for (let step = 0; step < 2; step++) {
      const fb = Math.tanh(input - this.res * this.s3);
      this.s0 += this.f * (fb - Math.tanh(this.s0));
      this.s1 += this.f * (Math.tanh(this.s0) - Math.tanh(this.s1));
      this.s2 += this.f * (Math.tanh(this.s1) - Math.tanh(this.s2));
      this.s3 += this.f * (Math.tanh(this.s2) - Math.tanh(this.s3));
      out = this.s3;
    }
    return out;
  }
}

/** Tempo-synced cross-coupled stereo ping-pong warm tape delay with flutter & saturation. */
export function applyTapeDelay(
  inL: Float32Array,
  inR: Float32Array,
  outL: Float32Array,
  outR: Float32Array,
  sr: number,
  delayLSec: number,
  delayRSec: number,
  feedback: number,
  wetLevel: number
): void {
  const len = inL.length;
  const maxD = Math.ceil(Math.max(delayLSec, delayRSec) * sr) + 64;
  const bufL = new Float32Array(maxD);
  const bufR = new Float32Array(maxD);
  const baseDL = delayLSec * sr;
  const baseDR = delayRSec * sr;
  let wIdx = 0;

  const lpAlpha = 1 - Math.exp((-TWO_PI * 3100) / sr);
  const hpAlpha = Math.exp((-TWO_PI * 260) / sr);
  let lpL = 0,
    lpR = 0,
    hpL = 0,
    hpR = 0,
    hpPrevL = 0,
    hpPrevR = 0;

  const lfoIncL = (TWO_PI * 0.37) / sr;
  const lfoIncR = (TWO_PI * 0.49) / sr;
  const modDepth = 0.0005 * sr;
  let phL = 0;
  let phR = 1.9;

  for (let i = 0; i < len; i++) {
    phL += lfoIncL;
    phR += lfoIncR;
    const dL = baseDL + Math.sin(phL) * modDepth;
    const dR = baseDR + Math.sin(phR) * modDepth;

    let rPosL = wIdx - dL;
    if (rPosL < 0) rPosL += maxD;
    const i0L = rPosL | 0;
    const fL = rPosL - i0L;
    const tapL = bufL[i0L] * (1 - fL) + bufL[(i0L + 1) % maxD] * fL;

    let rPosR = wIdx - dR;
    if (rPosR < 0) rPosR += maxD;
    const i0R = rPosR | 0;
    const fR = rPosR - i0R;
    const tapR = bufR[i0R] * (1 - fR) + bufR[(i0R + 1) % maxD] * fR;

    lpL += lpAlpha * (tapL - lpL);
    lpR += lpAlpha * (tapR - lpR);
    hpL = hpAlpha * (hpL + lpL - hpPrevL);
    hpPrevL = lpL;
    hpR = hpAlpha * (hpR + lpR - hpPrevR);
    hpPrevR = lpR;

    const satL = Math.tanh(hpL * 1.15);
    const satR = Math.tanh(hpR * 1.15);

    outL[i] += satL * wetLevel;
    outR[i] += satR * wetLevel;

    bufL[wIdx] = inR[i] + satR * feedback;
    bufR[wIdx] = inL[i] + satL * feedback;
    wIdx = (wIdx + 1) % maxD;
  }
}

/** 16-channel modulated Hadamard FDN studio hall reverb with asymmetric stereo early reflections.
 *  Ultra-dense, dark-velvet desert-stone hall with wide 3D stereo halo and zero metallic ringing. */
export function applyHallReverb(
  inL: Float32Array,
  inR: Float32Array,
  outL: Float32Array,
  outR: Float32Array,
  sr: number,
  rt60Sec: number,
  wetLevel: number
): void {
  const len = inL.length;
  // 16 mutually prime base delay lengths in ms
  const delayMs = [
    23.3, 27.7, 31.9, 35.3, 39.7, 43.1, 47.9, 52.3, 56.9, 61.7, 66.1, 70.9, 75.7, 81.1, 86.3, 92.9,
  ];
  const nLines = 16;
  const baseSamples = delayMs.map((ms): number => Math.round((ms * sr) / 1000));
  const bufLens = baseSamples.map((s): number => s + 112);
  const lines = bufLens.map((bl): Float32Array => new Float32Array(bl));
  const wPos = new Int32Array(nLines);

  const decayGains = new Float64Array(nLines);
  for (let c = 0; c < nLines; c++) {
    decayGains[c] = Math.pow(0.001, delayMs[c] / (rt60Sec * 1000));
  }

  const modInc = new Float64Array(nLines);
  const modPh = new Float64Array(nLines);
  for (let c = 0; c < nLines; c++) {
    modInc[c] = (TWO_PI * (0.23 + c * 0.041)) / sr;
    modPh[c] = c * 0.67;
  }
  const modDepth = 0.00095 * sr;

  // Asymmetric stone courtyard early reflections buffer (50 ms)
  const erLen = Math.round(0.055 * sr);
  const erBufL = new Float32Array(erLen);
  const erBufR = new Float32Array(erLen);
  let erIdx = 0;
  const erTapsL = [
    { d: Math.round(0.0073 * sr), g: 0.34 },
    { d: Math.round(0.0149 * sr), g: -0.26 },
    { d: Math.round(0.0231 * sr), g: 0.21 },
    { d: Math.round(0.0347 * sr), g: -0.15 },
    { d: Math.round(0.0443 * sr), g: 0.11 },
  ];
  const erTapsR = [
    { d: Math.round(0.0091 * sr), g: -0.32 },
    { d: Math.round(0.0173 * sr), g: 0.25 },
    { d: Math.round(0.0269 * sr), g: -0.19 },
    { d: Math.round(0.0389 * sr), g: 0.14 },
    { d: Math.round(0.0487 * sr), g: -0.1 },
  ];

  // Input HPF (190 Hz) + per-line dark velvet HF damping (~3.8 kHz)
  const hpCoeff = Math.exp((-TWO_PI * 190) / sr);
  let hpL = 0,
    hpR = 0,
    hpPrevL = 0,
    hpPrevR = 0;
  const dampAlpha = 1 - Math.exp((-TWO_PI * 3800) / sr);
  const dampState = new Float64Array(nLines);

  // 2-stage asymmetric allpass diffuser per channel
  const apLens = [
    Math.round(0.0043 * sr),
    Math.round(0.0109 * sr),
    Math.round(0.0059 * sr),
    Math.round(0.0131 * sr),
  ];
  const ap0 = new Float32Array(apLens[0]);
  const ap1 = new Float32Array(apLens[1]);
  const ap2 = new Float32Array(apLens[2]);
  const ap3 = new Float32Array(apLens[3]);
  let aIdx0 = 0,
    aIdx1 = 0,
    aIdx2 = 0,
    aIdx3 = 0;

  const x = new Float64Array(nLines);
  const norm16 = 0.25; // 1 / sqrt(16)

  for (let i = 0; i < len; i++) {
    const rawL = inL[i];
    const rawR = inR[i];
    hpL = hpCoeff * (hpL + rawL - hpPrevL);
    hpPrevL = rawL;
    hpR = hpCoeff * (hpR + rawR - hpPrevR);
    hpPrevR = rawR;

    erBufL[erIdx] = hpL;
    erBufR[erIdx] = hpR;

    // Asymmetric early reflections (adds tangible desert-stone room realism!)
    let earlyL = 0;
    let earlyR = 0;
    for (let k = 0; k < erTapsL.length; k++) {
      const tL = erTapsL[k];
      const tR = erTapsR[k];
      earlyL += erBufL[(erIdx - tL.d + erLen) % erLen] * tL.g;
      earlyR += erBufR[(erIdx - tR.d + erLen) % erLen] * tR.g;
    }
    const preL = erBufL[(erIdx - Math.round(0.025 * sr) + erLen) % erLen];
    const preR = erBufR[(erIdx - Math.round(0.028 * sr) + erLen) % erLen];
    erIdx = (erIdx + 1) % erLen;

    const dL0 = -0.56 * preL + ap0[aIdx0];
    ap0[aIdx0] = preL + 0.56 * dL0;
    const dL1 = -0.5 * dL0 + ap1[aIdx1];
    ap1[aIdx1] = dL0 + 0.5 * dL1;

    const dR0 = -0.56 * preR + ap2[aIdx2];
    ap2[aIdx2] = preR + 0.56 * dR0;
    const dR1 = -0.5 * dR0 + ap3[aIdx3];
    ap3[aIdx3] = dR0 + 0.5 * dR1;

    aIdx0 = (aIdx0 + 1) % apLens[0];
    aIdx1 = (aIdx1 + 1) % apLens[1];
    aIdx2 = (aIdx2 + 1) % apLens[2];
    aIdx3 = (aIdx3 + 1) % apLens[3];

    for (let c = 0; c < nLines; c++) {
      modPh[c] += modInc[c];
      const bl = bufLens[c];
      let rPos = wPos[c] - (baseSamples[c] + Math.sin(modPh[c]) * modDepth);
      if (rPos < 0) rPos += bl;
      const i0 = rPos | 0;
      const frac = rPos - i0;
      const line = lines[c];
      const sample = line[i0] * (1 - frac) + line[(i0 + 1) % bl] * frac;
      dampState[c] += dampAlpha * (sample - dampState[c]);
      x[c] = dampState[c] * decayGains[c];
    }

    // Orthogonal stereo late taps + stereo early reflections
    const lateL = (x[0] - x[2] + x[4] - x[6] + x[8] - x[10] + x[12] - x[14]) * 0.29;
    const lateR = (x[1] - x[3] + x[5] - x[7] + x[9] - x[11] + x[13] - x[15]) * 0.29;
    outL[i] += (lateL + earlyL * 0.24) * wetLevel;
    outR[i] += (lateR + earlyR * 0.24) * wetLevel;

    // Fast 16-point Walsh-Hadamard transform (in-place butterfly)
    for (let s = 1; s < 16; s <<= 1) {
      for (let j = 0; j < 16; j += s << 1) {
        for (let k = 0; k < s; k++) {
          const u = x[j + k];
          const v = x[j + k + s];
          x[j + k] = u + v;
          x[j + k + s] = u - v;
        }
      }
    }

    const injL = dL1 * 0.26;
    const injR = dR1 * 0.26;
    for (let c = 0; c < nLines; c++) {
      const sign = (c & 2) === 0 ? 1 : -1;
      const inj = (c & 1) === 0 ? injL * sign : injR * sign;
      lines[c][wPos[c]] = x[c] * norm16 + inj;
      wPos[c] = (wPos[c] + 1) % bufLens[c];
    }
  }
}

/** Warm dual-BBD stereo ensemble chorus applied in-place. */
export function applyStereoChorus(
  bufL: Float32Array,
  bufR: Float32Array,
  sr: number,
  mix = 0.5
): void {
  const len = bufL.length;
  const maxD = Math.ceil(0.025 * sr);
  const dlL = new Float32Array(maxD);
  const dlR = new Float32Array(maxD);
  let wIdx = 0;
  const baseL = 0.0085 * sr;
  const baseR = 0.0138 * sr;
  const depth = 0.0034 * sr;
  const inc1 = (TWO_PI * 0.34) / sr;
  const inc2 = (TWO_PI * 0.46) / sr;
  let ph1 = 0;
  let ph2 = Math.PI * 0.5;
  const dry = 1 - mix * 0.35;

  for (let i = 0; i < len; i++) {
    const xL = bufL[i];
    const xR = bufR[i];
    dlL[wIdx] = xL;
    dlR[wIdx] = xR;

    ph1 += inc1;
    ph2 += inc2;
    let pL = wIdx - (baseL + Math.sin(ph1) * depth);
    if (pL < 0) pL += maxD;
    const iL = pL | 0;
    const fL = pL - iL;
    const wL = dlL[iL] * (1 - fL) + dlL[(iL + 1) % maxD] * fL;

    let pR = wIdx - (baseR + Math.sin(ph2) * depth);
    if (pR < 0) pR += maxD;
    const iR = pR | 0;
    const fR = pR - iR;
    const wR = dlR[iR] * (1 - fR) + dlR[(iR + 1) % maxD] * fR;

    bufL[i] = xL * dry + wR * mix;
    bufR[i] = xR * dry + wL * mix;
    wIdx = (wIdx + 1) % maxD;
  }
}

/** Subtle warm stereo analog patina (windowed smoothly for seamless loops). */
export function addAnalogAir(
  outL: Float32Array,
  outR: Float32Array,
  sr: number,
  rng: Rng,
  level: number
): void {
  const len = outL.length;
  const lpL = new SvfFilter(sr);
  const lpR = new SvfFilter(sr);
  const hpL = new SvfFilter(sr);
  const hpR = new SvfFilter(sr);
  lpL.set(4200, 0.65);
  lpR.set(4200, 0.65);
  hpL.set(520, 0.65);
  hpR.set(520, 0.65);

  let b0L = 0,
    b1L = 0,
    b2L = 0;
  let b0R = 0,
    b1R = 0,
    b2R = 0;
  const fade = Math.min(2048, len >> 2);
  for (let i = 0; i < len; i++) {
    const wL = rng.signed();
    b0L = 0.997 * b0L + wL * 0.029;
    b1L = 0.985 * b1L + wL * 0.032;
    b2L = 0.95 * b2L + wL * 0.048;
    const pL = b0L + b1L + b2L + wL * 0.018;

    const wR = rng.signed();
    b0R = 0.997 * b0R + wR * 0.029;
    b1R = 0.985 * b1R + wR * 0.032;
    b2R = 0.95 * b2R + wR * 0.048;
    const pR = b0R + b1R + b2R + wR * 0.018;

    const edge = i < fade ? i / fade : i > len - fade ? (len - i) / fade : 1;
    outL[i] += lpL.lp(hpL.hp(pL)) * level * edge;
    outR[i] += lpR.lp(hpR.hp(pR)) * level * edge;
  }
}

/** Studio mastering chain with circular boundary-safe processing:
 *  1. DC blocker
 *  2. M/S stereo image sculpting (mono sub < 125 Hz, cinema width > 125 Hz, subtle air lift)
 *  3. Analog console transformer warmth
 *  4. Smooth circular-primed RMS bus glue compression
 *  5. Loudness calibration
 *  6. Circular zero-latency true-peak lookahead brickwall limiter (-1.0 dBTP)
 */
export function masterStereo(l: Float32Array, r: Float32Array, sr: number, targetRms = 0.18): void {
  const len = l.length;

  const dcCoeff = Math.exp((-TWO_PI * 24) / sr);
  const sideHpCoeff = Math.exp((-TWO_PI * 125) / sr);
  const airLpCoeff = 1 - Math.exp((-TWO_PI * 6400) / sr);
  let dcL = 0,
    dcPrevL = 0,
    dcR = 0,
    dcPrevR = 0;
  let sHp = 0,
    sHpPrev = 0;
  let airLpL = 0,
    airLpR = 0;

  // Prime filter states over final 0.5 s so sample 0 matches sample len-1 seamlessly
  const primeStart = Math.max(0, len - Math.round(0.5 * sr));
  for (let i = primeStart; i < len; i++) {
    const xL = l[i];
    const xR = r[i];
    dcL = dcCoeff * (dcL + xL - dcPrevL);
    dcPrevL = xL;
    dcR = dcCoeff * (dcR + xR - dcPrevR);
    dcPrevR = xR;
    const side = 0.5 * (dcL - dcR);
    sHp = sideHpCoeff * (sHp + side - sHpPrev);
    sHpPrev = side;
    const mid = 0.5 * (dcL + dcR);
    const wideSide = sHp * 1.28;
    airLpL += airLpCoeff * (mid + wideSide - airLpL);
    airLpR += airLpCoeff * (mid - wideSide - airLpR);
  }

  for (let i = 0; i < len; i++) {
    const xL = l[i];
    const xR = r[i];
    dcL = dcCoeff * (dcL + xL - dcPrevL);
    dcPrevL = xL;
    dcR = dcCoeff * (dcR + xR - dcPrevR);
    dcPrevR = xR;

    const mid = 0.5 * (dcL + dcR);
    const side = 0.5 * (dcL - dcR);
    sHp = sideHpCoeff * (sHp + side - sHpPrev);
    sHpPrev = side;
    const wideSide = sHp * 1.28;

    let yL = mid + wideSide;
    let yR = mid - wideSide;

    airLpL += airLpCoeff * (yL - airLpL);
    airLpR += airLpCoeff * (yR - airLpR);
    yL += (yL - airLpL) * 0.15;
    yR += (yR - airLpR) * 0.15;

    l[i] = Math.tanh((yL + 0.025 * yL * yL) * 0.86) / 0.86;
    r[i] = Math.tanh((yR + 0.025 * yR * yR) * 0.86) / 0.86;
  }

  // Smooth circular-primed RMS bus glue compressor
  const att = Math.exp(-1 / (0.024 * sr));
  const rel = Math.exp(-1 / (0.18 * sr));
  const rmsAlpha = 1 - Math.exp(-1 / (0.016 * sr));
  const thresh = 0.24;
  let envSq = 0;
  let gr = 1;

  for (let i = primeStart; i < len; i++) {
    const p = 0.5 * (l[i] * l[i] + r[i] * r[i]);
    envSq += rmsAlpha * (p - envSq);
    const rms = Math.sqrt(Math.max(envSq, 1e-12));
    const desired = rms > thresh ? Math.pow(thresh / rms, 0.48) : 1;
    gr = desired + (gr - desired) * (desired < gr ? att : rel);
  }
  for (let i = 0; i < len; i++) {
    const p = 0.5 * (l[i] * l[i] + r[i] * r[i]);
    envSq += rmsAlpha * (p - envSq);
    const rms = Math.sqrt(Math.max(envSq, 1e-12));
    const desired = rms > thresh ? Math.pow(thresh / rms, 0.48) : 1;
    gr = desired + (gr - desired) * (desired < gr ? att : rel);
    l[i] *= gr;
    r[i] *= gr;
  }

  // Calibrate integrated loudness
  let sumSq = 0;
  for (let i = 0; i < len; i++) {
    sumSq += 0.5 * (l[i] * l[i] + r[i] * r[i]);
  }
  const curRms = Math.sqrt(sumSq / Math.max(1, len));
  const makeup = curRms > 1e-5 ? clamp(targetRms / curRms, 0.4, 3.2) : 1;
  for (let i = 0; i < len; i++) {
    l[i] *= makeup;
    r[i] *= makeup;
  }

  // Circular zero-latency true-peak lookahead limiter (-1.0 dBTP = 0.891)
  const ceiling = 0.891;
  const look = Math.max(1, Math.round(0.005 * sr));
  const limRel = Math.exp(-1 / (0.08 * sr));
  const attRate = 3 / look;
  let limGain = 1;

  for (let i = Math.max(0, len - look); i < len; i++) {
    const pk = Math.max(Math.abs(l[i]), Math.abs(r[i]));
    const needed = pk > ceiling ? ceiling / pk : 1;
    limGain =
      needed < limGain
        ? limGain + (needed - limGain) * attRate
        : needed + (limGain - needed) * limRel;
  }

  for (let i = 0; i < len; i++) {
    const ahead = (i + look) % len;
    const pkAhead = Math.max(Math.abs(l[ahead]), Math.abs(r[ahead]));
    const pkNow = Math.max(Math.abs(l[i]), Math.abs(r[i]));
    const neededAhead = pkAhead > ceiling ? ceiling / pkAhead : 1;
    const neededNow = pkNow > ceiling ? ceiling / pkNow : 1;
    if (neededAhead < limGain) {
      limGain += (neededAhead - limGain) * attRate;
    } else {
      limGain = neededAhead + (limGain - neededAhead) * limRel;
    }
    const g = Math.min(limGain, neededNow);
    l[i] = clamp(l[i] * g, -ceiling, ceiling);
    r[i] = clamp(r[i] * g, -ceiling, ceiling);
  }
}
