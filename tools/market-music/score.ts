/** 32-bar tactical desert-market score (D minor / Dorian / Hijaz inflections, 93.75 BPM).
 *  Exact Opus frame geometry:
 *    BEAT = 0.640 s (32 Opus 20 ms frames)
 *    BAR  = 2.560 s (128 Opus 20 ms frames)
 *    LOOP = 32 bars = 81.920 s (4,096 Opus 20 ms frames)
 *  Exported with 1 bar wrap-around lead-in + 1 bar lead-out (87.040 s total) so Opus MDCT
 *  priming and end-frame padding sit outside [loopStart, loopEnd] for zero-click looping.
 */

import { clamp } from '../../src/core/math.ts';
import type { Rng } from '../../src/core/rng.ts';
import {
  addAnalogAir,
  applyHallReverb,
  applyStereoChorus,
  applyTapeDelay,
  masterStereo,
} from './dsp.ts';
import {
  type MusicStems,
  renderBendir,
  renderBronzeHat,
  renderCinemaBrassSwell,
  renderCinematicPad,
  renderDarbukaTek,
  renderKick,
  renderModularArpNote,
  renderMoogBass,
  renderNylonGuitarNote,
  renderOudNote,
  renderRhodesNote,
  renderShimmerHarmonic,
  renderStringEnsemblePhrase,
  renderTacticalClick,
  renderTacticalSnare,
  renderTransitionSwell,
  renderWarDrum,
  type StringNote,
} from './instruments.ts';

export const MUSIC_SR = 48000;
const BEAT = 0.64; // 93.75 BPM -> exact 20 ms Opus frame alignment!
const MUSIC_BAR_SEC = BEAT * 4; // 2.560 s
const STEP = BEAT / 4; // 0.160 s
const MUSIC_BARS = 32;
const MUSIC_LOOP_SEC = MUSIC_BAR_SEC * MUSIC_BARS; // 81.920 s
const MUSIC_LEAD_IN_SEC = MUSIC_BAR_SEC; // 2.560 s (bar 31 wrap-around pre-roll)
const MUSIC_LEAD_OUT_SEC = MUSIC_BAR_SEC; // 2.560 s (bar 0 wrap-around post-roll)
const TAIL_SEC = 4.6;

interface BarHarmony {
  bass: number;
  bassAlt?: number | undefined;
  rhodes: readonly number[];
  pad: readonly number[];
  arp: readonly number[];
  guitar: readonly number[];
}

const CHORDS: readonly BarHarmony[] = [
  // Section A (Bars 0-7): "The Safehouse" — dusk reconnaissance
  {
    bass: 38,
    rhodes: [50, 57, 60, 64, 65],
    pad: [50, 57, 62, 65],
    arp: [50, 57, 60, 64, 65, 69],
    guitar: [50, 57, 62, 65, 64],
  }, // 0: Dm9
  {
    bass: 34,
    rhodes: [46, 53, 57, 62, 64],
    pad: [46, 53, 58, 62],
    arp: [46, 53, 57, 62, 64, 69],
    guitar: [46, 53, 57, 62, 64],
  }, // 1: Bbmaj7#11
  {
    bass: 43,
    bassAlt: 31,
    rhodes: [43, 50, 53, 57, 60],
    pad: [43, 50, 55, 58],
    arp: [43, 50, 53, 58, 60, 65],
    guitar: [43, 50, 55, 58, 60],
  }, // 2: Gm11
  {
    bass: 33,
    bassAlt: 45,
    rhodes: [45, 52, 55, 61, 64],
    pad: [45, 52, 57, 61],
    arp: [45, 52, 55, 61, 64, 67],
    guitar: [45, 52, 55, 61, 64],
  }, // 3: A7
  {
    bass: 38,
    rhodes: [50, 57, 60, 64, 69],
    pad: [50, 57, 62, 65],
    arp: [50, 57, 60, 64, 65, 69],
    guitar: [50, 57, 60, 65, 69],
  }, // 4: Dm9
  {
    bass: 34,
    rhodes: [46, 53, 57, 60, 62],
    pad: [46, 53, 58, 62],
    arp: [46, 53, 57, 62, 65, 69],
    guitar: [46, 53, 57, 62, 65],
  }, // 5: Bbmaj7
  {
    bass: 31,
    bassAlt: 43,
    rhodes: [43, 50, 53, 57, 58],
    pad: [43, 50, 55, 58],
    arp: [43, 50, 53, 58, 62, 65],
    guitar: [43, 50, 53, 58, 62],
  }, // 6: Gm9
  {
    bass: 33,
    rhodes: [45, 52, 55, 58, 61],
    pad: [45, 52, 58, 61],
    arp: [45, 52, 55, 58, 61, 64],
    guitar: [45, 52, 58, 61, 64],
  }, // 7: A7(b9)

  // Section B (Bars 8-15): "Gunsmith Focus" — descending bass + velvet strings
  {
    bass: 38,
    rhodes: [50, 57, 60, 64, 65],
    pad: [50, 57, 62, 65],
    arp: [50, 57, 60, 64, 65, 69],
    guitar: [50, 57, 62, 65, 64],
  }, // 8: Dm9
  {
    bass: 36,
    rhodes: [48, 53, 57, 62, 64],
    pad: [48, 55, 60, 64],
    arp: [48, 55, 57, 62, 64, 67],
    guitar: [48, 55, 60, 62, 64],
  }, // 9: Dm/C
  {
    bass: 34,
    rhodes: [46, 53, 57, 62, 64],
    pad: [46, 53, 58, 62],
    arp: [46, 53, 57, 62, 64, 69],
    guitar: [46, 53, 57, 62, 64],
  }, // 10: Bbmaj7#11
  {
    bass: 33,
    bassAlt: 45,
    rhodes: [45, 52, 55, 61, 64],
    pad: [45, 52, 57, 61],
    arp: [45, 52, 55, 61, 64, 67],
    guitar: [45, 52, 55, 61, 64],
  }, // 11: A7
  {
    bass: 31,
    bassAlt: 43,
    rhodes: [43, 50, 53, 57, 58],
    pad: [43, 50, 55, 58],
    arp: [43, 50, 53, 58, 62, 65],
    guitar: [43, 50, 53, 58, 62],
  }, // 12: Gm9
  {
    bass: 41,
    bassAlt: 29,
    rhodes: [41, 50, 53, 57, 64],
    pad: [41, 50, 57, 62],
    arp: [41, 50, 53, 57, 62, 65],
    guitar: [41, 50, 57, 62, 64],
  }, // 13: Dm9/F
  {
    bass: 40,
    rhodes: [40, 46, 50, 55, 57],
    pad: [40, 46, 55, 57],
    arp: [40, 46, 50, 55, 57, 62],
    guitar: [40, 46, 50, 55, 62],
  }, // 14: Em7b5
  {
    bass: 33,
    rhodes: [45, 52, 55, 58, 61],
    pad: [45, 52, 58, 61],
    arp: [45, 52, 55, 58, 61, 67],
    guitar: [45, 52, 58, 61, 64],
  }, // 15: A7(b9)

  // Section C (Bars 16-23): "Lock & Load" — wide horizon climax + cinema brass + Levantine bII
  {
    bass: 34,
    rhodes: [46, 53, 57, 60, 62],
    pad: [58, 62, 65, 69],
    arp: [46, 53, 57, 62, 65, 69],
    guitar: [46, 53, 58, 62, 65],
  }, // 16: Bbmaj7(9)
  {
    bass: 36,
    rhodes: [48, 55, 57, 62, 64],
    pad: [60, 64, 67, 69],
    arp: [48, 55, 57, 62, 64, 67],
    guitar: [48, 55, 60, 64, 67],
  }, // 17: C6/9
  {
    bass: 38,
    rhodes: [50, 57, 60, 64, 65],
    pad: [62, 65, 69, 72],
    arp: [50, 57, 60, 64, 65, 69],
    guitar: [50, 57, 62, 65, 69],
  }, // 18: Dm9
  {
    bass: 33,
    bassAlt: 45,
    rhodes: [45, 53, 57, 60, 64],
    pad: [57, 60, 65, 69],
    arp: [45, 53, 57, 60, 64, 69],
    guitar: [45, 53, 57, 60, 64],
  }, // 19: Fmaj7/A
  {
    bass: 31,
    bassAlt: 43,
    rhodes: [43, 50, 53, 57, 58],
    pad: [55, 58, 62, 65],
    arp: [43, 50, 53, 58, 62, 65],
    guitar: [43, 50, 55, 58, 62],
  }, // 20: Gm9
  {
    bass: 41,
    rhodes: [41, 50, 53, 57, 64],
    pad: [53, 57, 62, 64],
    arp: [41, 50, 53, 57, 62, 65],
    guitar: [41, 50, 57, 62, 65],
  }, // 21: Dm9/F
  {
    bass: 39,
    rhodes: [51, 55, 58, 62, 69],
    pad: [51, 58, 62, 67],
    arp: [51, 55, 58, 62, 67, 70],
    guitar: [51, 55, 58, 62, 67],
  }, // 22: Ebmaj7#11 (Levantine chills!)
  {
    bass: 33,
    rhodes: [45, 52, 55, 58, 61],
    pad: [57, 61, 64, 67],
    arp: [45, 52, 55, 58, 61, 64],
    guitar: [45, 52, 58, 61, 64],
  }, // 23: A7(b9)

  // Section D (Bars 24-31): "After Dark" — nocturnal decompression wrapping into Bar 0
  {
    bass: 38,
    rhodes: [50, 57, 60, 64, 65],
    pad: [50, 57, 62, 65],
    arp: [50, 57, 60, 64, 65, 69],
    guitar: [50, 57, 62, 65, 64],
  }, // 24: Dm9
  {
    bass: 34,
    rhodes: [46, 53, 57, 62, 64],
    pad: [46, 53, 58, 62],
    arp: [46, 53, 57, 62, 64, 69],
    guitar: [46, 53, 57, 62, 64],
  }, // 25: Bbmaj7#11
  {
    bass: 43,
    rhodes: [43, 50, 53, 57, 60],
    pad: [43, 50, 55, 58],
    arp: [43, 50, 53, 58, 60, 65],
    guitar: [43, 50, 55, 58, 60],
  }, // 26: Gm11
  {
    bass: 33,
    rhodes: [45, 52, 55, 60, 62],
    pad: [45, 52, 57, 60],
    arp: [45, 52, 55, 60, 62, 67],
    guitar: [45, 52, 55, 60, 62],
  }, // 27: A7sus4
  {
    bass: 38,
    rhodes: [50, 57, 60, 64, 65],
    pad: [50, 57, 62, 65],
    arp: [50, 57, 60, 64, 65, 69],
    guitar: [50, 57, 62, 65, 64],
  }, // 28: Dm9
  {
    bass: 34,
    rhodes: [46, 53, 57, 60, 62],
    pad: [46, 53, 58, 62],
    arp: [46, 53, 57, 62, 65, 69],
    guitar: [46, 53, 57, 62, 65],
  }, // 29: Bbmaj7
  {
    bass: 43,
    rhodes: [43, 50, 53, 57, 58],
    pad: [43, 50, 55, 58],
    arp: [43, 50, 53, 58, 62, 65],
    guitar: [43, 50, 53, 58, 62],
  }, // 30: Gm9
  {
    bass: 33,
    rhodes: [45, 52, 55, 58, 61],
    pad: [45, 52, 57, 61],
    arp: [45, 52, 55, 58, 61, 64],
    guitar: [45, 52, 58, 61, 64],
  }, // 31: A7(b9) -> Bar 0
];

function jitter(rng: Rng, maxSec = 0.008): number {
  return rng.range(-maxSec, maxSec);
}

function macroCurve(bar: number): number {
  if (bar < 8) return 0.16 + (bar / 8) * 0.24;
  if (bar < 16) return 0.4 + ((bar - 8) / 8) * 0.34;
  if (bar < 24) return 0.78 + Math.sin(((bar - 16) / 8) * Math.PI) * 0.22;
  return 0.56 - ((bar - 24) / 7) * 0.4;
}

/** Layer 1: Tactical + Middle Eastern Percussion Ensemble. */
function renderPercussionLayer(stems: MusicStems, rng: Rng): void {
  const swing = (step: number): number => (step % 2 === 1 ? 0.011 : 0);

  // Bronze reverse-cymbal swells & thunderous war-drum double-hits at key pillars
  renderTransitionSwell(stems, rng, 8 * MUSIC_BAR_SEC, 2.3, 0.8);
  renderTransitionSwell(stems, rng, 16 * MUSIC_BAR_SEC, 2.9, 1.0);
  renderTransitionSwell(stems, rng, 24 * MUSIC_BAR_SEC, 2.1, 0.72);

  // Syncopated double-hit war-drum fills (boom-BOOM!)
  renderWarDrum(stems, rng, 7 * MUSIC_BAR_SEC + 14 * STEP, 0.65, -0.45);
  renderWarDrum(stems, rng, 8 * MUSIC_BAR_SEC, 0.84, 0.22);

  renderWarDrum(stems, rng, 15 * MUSIC_BAR_SEC + 12 * STEP, 0.62, -0.5);
  renderWarDrum(stems, rng, 15 * MUSIC_BAR_SEC + 14 * STEP, 0.78, 0.48);
  renderWarDrum(stems, rng, 16 * MUSIC_BAR_SEC, 1.0, -0.18);

  renderWarDrum(stems, rng, 18 * MUSIC_BAR_SEC, 0.82, 0.34);
  renderWarDrum(stems, rng, 19 * MUSIC_BAR_SEC + 14 * STEP, 0.68, -0.46);
  renderWarDrum(stems, rng, 20 * MUSIC_BAR_SEC, 0.88, 0.28);
  renderWarDrum(stems, rng, 21 * MUSIC_BAR_SEC + 14 * STEP, 0.74, 0.48);
  renderWarDrum(stems, rng, 22 * MUSIC_BAR_SEC, 0.98, -0.26); // Levantine drop!
  renderWarDrum(stems, rng, 24 * MUSIC_BAR_SEC, 0.76, 0.2);

  for (let bar = 0; bar < MUSIC_BARS; bar++) {
    const tBar = bar * MUSIC_BAR_SEC;
    const sec = Math.floor(bar / 8);
    const localBar = bar % 8;

    // --- KICK ---
    const kickSteps: Array<[step: number, vel: number]> =
      sec === 0 && localBar < 4
        ? [
            [0, 0.92],
            [10, 0.74],
          ]
        : sec === 2
          ? [
              [0, 1.0],
              [6, 0.64],
              [10, 0.9],
              ...(localBar % 2 === 1 ? [[14, 0.7] as [number, number]] : []),
            ]
          : sec === 3 && localBar >= 6
            ? [[0, 0.76], ...(localBar === 6 ? [[10, 0.58] as [number, number]] : [])]
            : [
                [0, 0.95],
                [10, 0.8],
                ...(localBar % 2 === 1 ? [[14, 0.58] as [number, number]] : []),
              ];

    for (const [st, v] of kickSteps) {
      renderKick(stems, rng, tBar + st * STEP + swing(st) + jitter(rng, 0.003), v);
    }

    // --- BENDIR / FRAME DRUM (left-stage desert bounce) ---
    if (bar >= 2 && bar < 30) {
      const bendirVel = sec === 2 ? 0.84 : sec === 3 ? 0.58 : 0.68;
      const bSteps: Array<[number, number, number]> = [
        [3, bendirVel * 0.74, 1.0],
        [7, bendirVel * 0.54, 1.08],
        [12, bendirVel * 0.86, 0.96],
      ];
      if (sec === 2 && localBar % 2 === 1) bSteps.push([15, bendirVel * 0.78, 1.12]);
      for (const [st, v, pitch] of bSteps) {
        renderBendir(
          stems,
          rng,
          tBar + st * STEP + swing(st) + jitter(rng, 0.005),
          v,
          -0.46 + rng.range(-0.08, 0.08),
          pitch
        );
      }
    }

    // --- DARBUKA TEK / KA (right-stage crisp rim syncopation) ---
    if (bar >= 1 && bar < 31) {
      const dScale = sec === 0 && localBar < 4 ? 0.58 : sec === 2 ? 0.96 : sec === 3 ? 0.64 : 0.78;
      const tekSteps: Array<[number, number, boolean]> = [
        [2, 0.52 * dScale, false],
        [6, 0.78 * dScale, true],
        [9, 0.44 * dScale, false],
        [14, 0.74 * dScale, true],
      ];
      if (bar % 4 === 3 && bar < 31) {
        tekSteps.push([13, 0.62 * dScale, false], [15, 0.9 * dScale, true]);
      }
      for (const [st, v, bright] of tekSteps) {
        renderDarbukaTek(
          stems,
          rng,
          tBar + st * STEP + swing(st) + jitter(rng, 0.005),
          v,
          bright ? 0.52 : -0.34,
          bright
        );
      }
    }

    // --- HYBRID TACTICAL SNARE / STEREO SLAP RIMSHOT ---
    if (bar >= 4 && bar < 29) {
      const rimOnly = sec === 0 || sec === 3;
      const snareVel = sec === 2 ? 0.96 : sec === 1 ? 0.84 : 0.68;
      renderTacticalSnare(
        stems,
        rng,
        tBar + 8 * STEP + jitter(rng, 0.004),
        snareVel,
        0.04,
        rimOnly
      );
      if (sec === 1 || sec === 2) {
        renderTacticalSnare(
          stems,
          rng,
          tBar + 15 * STEP + swing(15) + jitter(rng, 0.005),
          snareVel * 0.36,
          -0.28,
          true
        );
        if (sec === 2 && localBar % 2 === 1) {
          renderTacticalSnare(
            stems,
            rng,
            tBar + 5 * STEP + swing(5) + jitter(rng, 0.005),
            snareVel * 0.32,
            0.28,
            true
          );
        }
      }
    }

    // --- 6-OSC BRONZE METALLIC HI-HATS & TACTICAL BOLT CLICKS ---
    const hatsActive = bar >= 4 && bar < 30;
    for (let st = 0; st < 16; st++) {
      const t = tBar + st * STEP + swing(st) + jitter(rng, 0.004);
      if ((st === 4 || st === 12) && bar < 31) {
        const clickVel = sec === 2 ? 0.68 : 0.48;
        renderTacticalClick(stems, rng, t, clickVel, st === 4 ? -0.64 : 0.64);
      }
      if (!hatsActive) continue;
      const openLift = (sec === 1 || sec === 2) && localBar % 2 === 1 && st === 14;
      const accent = openLift ? 0.95 : st % 4 === 2 ? 0.86 : st % 2 === 0 ? 0.56 : 0.34;
      const secGain = sec === 2 ? 0.94 : sec === 3 ? 0.54 : 0.74;
      renderBronzeHat(
        stems,
        rng,
        t,
        accent * secGain * rng.range(0.86, 1.14),
        st % 2 === 0 ? -0.66 : 0.66,
        openLift
      );
    }
  }
}

/** Layer 2: Oversampled Analog Moog Sub & Pulse Bass. */
function renderBassLayer(stems: MusicStems, rng: Rng): void {
  for (let bar = 0; bar < MUSIC_BARS; bar++) {
    const tBar = bar * MUSIC_BAR_SEC;
    const ch = CHORDS[bar];
    const sec = Math.floor(bar / 8);
    const grit = sec === 2 ? 0.74 : sec === 1 ? 0.54 : 0.32;
    const alt = ch.bassAlt ?? ch.bass;

    if (sec === 0 && bar < 4) {
      renderMoogBass(stems, rng, ch.bass, tBar + 0.004, BEAT * 2.4, 0.92, 0.26);
      renderMoogBass(stems, rng, alt, tBar + BEAT * 2.5, BEAT * 1.4, 0.76, 0.3);
    } else if (sec === 2) {
      renderMoogBass(stems, rng, ch.bass, tBar + 0.004, BEAT * 1.35, 0.98, grit);
      renderMoogBass(stems, rng, ch.bass, tBar + STEP * 6, STEP * 3.5, 0.8, grit * 0.95);
      renderMoogBass(stems, rng, alt, tBar + STEP * 10, STEP * 3.6, 0.9, grit);
      renderMoogBass(stems, rng, ch.bass + 12, tBar + STEP * 14, STEP * 1.8, 0.66, grit * 1.1);
    } else if (sec === 3 && bar >= 29) {
      renderMoogBass(stems, rng, ch.bass, tBar + 0.004, MUSIC_BAR_SEC * 0.94, 0.82, 0.22);
    } else {
      renderMoogBass(stems, rng, ch.bass, tBar + 0.004, BEAT * 2.2, 0.94, grit);
      renderMoogBass(stems, rng, alt, tBar + STEP * 10, BEAT * 1.0, 0.8, grit);
      if (bar % 2 === 1) {
        renderMoogBass(stems, rng, ch.bass + 7, tBar + STEP * 14, STEP * 1.8, 0.6, grit * 0.85);
      }
    }
  }
}

/** Layer 3: Felt Rhodes Suitcase EP + Left-Stage Fingerpicked Nylon Guitar + Glass Shimmer. */
function renderKeysAndGuitarLayer(stems: MusicStems, rng: Rng): void {
  for (let bar = 0; bar < MUSIC_BARS; bar++) {
    const tBar = bar * MUSIC_BAR_SEC;
    const ch = CHORDS[bar];
    const sec = Math.floor(bar / 8);
    const velBase = sec === 2 ? 0.72 : sec === 3 ? 0.68 : 0.64;

    for (let i = 0; i < ch.rhodes.length; i++) {
      const strum = i * 0.022 + jitter(rng, 0.004);
      const v = velBase * (1 - i * 0.055) * rng.range(0.92, 1.06);
      renderRhodesNote(stems, rng, ch.rhodes[i], tBar + 0.005 + strum, MUSIC_BAR_SEC * 0.84, v);
    }

    if (sec !== 2 && bar % 2 === 1) {
      const topIdx = ch.rhodes.length - 1;
      const tComp = tBar + STEP * 11 + jitter(rng, 0.006);
      renderRhodesNote(stems, rng, ch.rhodes[topIdx], tComp, BEAT * 1.1, 0.44, {
        dlySend: 0.32,
        revSend: 0.5,
      });
      renderRhodesNote(stems, rng, ch.rhodes[topIdx - 1], tComp + 0.018, BEAT * 1.1, 0.38, {
        dlySend: 0.28,
        revSend: 0.46,
      });
    }

    // Left-stage fingerpicked nylon-string acoustic guitar arpeggio (wide stereo foil to the right-stage Oud!)
    const gPattern: Array<[step: number, idx: number, vel: number]> =
      sec === 2
        ? [
            [0, 0, 0.76],
            [2, 2, 0.64],
            [4, 3, 0.72],
            [6, 1, 0.62],
            [8, 4, 0.78],
            [10, 2, 0.66],
            [12, 3, 0.74],
            [14, 1, 0.6],
          ]
        : [
            [0, 0, 0.66],
            [4, 2, 0.58],
            [7, 3, 0.62],
            [10, 4, 0.68],
            [13, 2, 0.54],
          ];
    const gScale = bar >= 30 ? 0.65 : sec === 2 ? 0.92 : 0.78;
    for (const [st, slot, v] of gPattern) {
      renderNylonGuitarNote(
        stems,
        rng,
        ch.guitar[slot % ch.guitar.length],
        tBar + st * STEP + jitter(rng, 0.006),
        STEP * 2.8,
        v * gScale,
        -0.52 + rng.range(-0.08, 0.08)
      );
    }
  }

  // Sparse cavernous glass-harmonic pings
  const shimmers: Array<[bar: number, beat: number, midi: number, pan: number]> = [
    [0, 0.0, 81, -0.72],
    [3, 3.0, 76, 0.68],
    [7, 3.0, 85, -0.66],
    [11, 2.5, 81, 0.72],
    [16, 0.0, 86, -0.74],
    [22, 0.0, 82, 0.74],
    [24, 0.0, 81, -0.68],
    [31, 2.0, 76, 0.64],
  ];
  for (const [bar, beat, midi, pan] of shimmers) {
    renderShimmerHarmonic(stems, rng, midi, bar * MUSIC_BAR_SEC + beat * BEAT, 0.84, pan);
  }
}

/** Layer 4: Dark Modular Tactical Sequencer Arp. */
function renderModularArpLayer(stems: MusicStems, rng: Rng): void {
  const pattern: Array<[step: number, noteSlot: number, accent: number]> = [
    [0, 0, 0.86],
    [2, 2, 0.6],
    [3, 4, 0.76],
    [6, 1, 0.68],
    [8, 3, 0.82],
    [10, 5, 0.74],
    [11, 2, 0.56],
    [14, 4, 0.78],
  ];

  for (let bar = 2; bar < 30; bar++) {
    const tBar = bar * MUSIC_BAR_SEC;
    const ch = CHORDS[bar];
    const open = macroCurve(bar);
    const edgeFade = bar < 4 ? (bar - 1) / 3 : bar >= 28 ? (30 - bar) / 2.5 : 1;

    for (const [st, slot, acc] of pattern) {
      const note = ch.arp[slot % ch.arp.length];
      const lifted = bar >= 16 && bar < 24 && st === 10 ? note + 12 : note;
      const pan = Math.sin((bar * 16 + st) * 0.56) * 0.74;
      renderModularArpNote(
        stems,
        rng,
        lifted,
        tBar + st * STEP + jitter(rng, 0.003),
        STEP * 0.9,
        acc * edgeFade * (0.64 + open * 0.36),
        open,
        pan
      );
    }
  }
}

/** Layer 5: Wide Analog Horizon Pad + Dark Cinema Low Brass / French Horn Swells. */
function renderPadAndBrassLayer(stems: MusicStems, rng: Rng): void {
  for (let bar = 4; bar < 30; bar++) {
    const sec = Math.floor(bar / 8);
    const ch = CHORDS[bar];
    const level = sec === 0 ? 0.08 : sec === 1 ? 0.125 : sec === 2 ? 0.21 : bar < 28 ? 0.11 : 0.07;
    const bright = sec === 0 ? 0.18 : sec === 1 ? 0.38 : sec === 2 ? 0.82 : 0.26;
    renderCinematicPad(
      stems,
      rng,
      ch.pad,
      bar * MUSIC_BAR_SEC,
      MUSIC_BAR_SEC * 0.98,
      level,
      bright
    );
  }

  // Golden dark cinema low brass swells on major Climax pillars (Hans Zimmer / Sicario chills!)
  renderCinemaBrassSwell(stems, rng, [46, 53, 58], 16 * MUSIC_BAR_SEC, MUSIC_BAR_SEC * 1.85, 0.17); // Bb power swell
  renderCinemaBrassSwell(stems, rng, [50, 57, 62], 18 * MUSIC_BAR_SEC, MUSIC_BAR_SEC * 1.85, 0.19); // Dm heroic pillar
  renderCinemaBrassSwell(stems, rng, [43, 50, 55], 20 * MUSIC_BAR_SEC, MUSIC_BAR_SEC * 1.8, 0.17); // Gm deep stride
  // Bar 22 (Ebmaj7#11) -> Bar 23 (A7b9): spine-tingling Levantine brass swell!
  renderCinemaBrassSwell(stems, rng, [51, 58, 62], 22 * MUSIC_BAR_SEC, MUSIC_BAR_SEC * 0.98, 0.22);
  renderCinemaBrassSwell(stems, rng, [45, 52, 61], 23 * MUSIC_BAR_SEC, MUSIC_BAR_SEC * 0.96, 0.2);
}

/** Layer 6: Right-Stage Double-Course Levantine Oud (with virtuosic 32nd risha tremolos!). */
function renderOudLayer(stems: MusicStems, rng: Rng): void {
  type OudHit = {
    bar: number;
    step: number;
    midi: number;
    durSteps: number;
    vel: number;
    slideFrom?: number | undefined;
  };

  const hits: OudHit[] = [
    // Section A (Bars 0-7): Signature Desert Market Motif
    { bar: 0, step: 0, midi: 62, durSteps: 3, vel: 0.9, slideFrom: 61 },
    { bar: 0, step: 3, midi: 57, durSteps: 2, vel: 0.72 },
    { bar: 0, step: 6, midi: 65, durSteps: 3, vel: 0.94, slideFrom: 64 },
    { bar: 0, step: 10, midi: 64, durSteps: 2, vel: 0.76 },
    { bar: 0, step: 12, midi: 62, durSteps: 4, vel: 0.84 },

    { bar: 1, step: 0, midi: 62, durSteps: 3, vel: 0.82 },
    { bar: 1, step: 4, midi: 69, durSteps: 3, vel: 0.9, slideFrom: 67 },
    { bar: 1, step: 8, midi: 65, durSteps: 2, vel: 0.76 },
    { bar: 1, step: 11, midi: 64, durSteps: 2, vel: 0.72 },
    { bar: 1, step: 14, midi: 62, durSteps: 2, vel: 0.68 },

    { bar: 2, step: 0, midi: 60, durSteps: 3, vel: 0.86, slideFrom: 58 },
    { bar: 2, step: 3, midi: 58, durSteps: 3, vel: 0.76 },
    { bar: 2, step: 6, midi: 62, durSteps: 3, vel: 0.88 },
    { bar: 2, step: 10, midi: 60, durSteps: 3, vel: 0.78 },
    { bar: 2, step: 14, midi: 58, durSteps: 2, vel: 0.7 },

    // Bar 3 (A7): Hijaz ornament + 32nd risha double-pick flourish!
    { bar: 3, step: 0, midi: 61, durSteps: 4, vel: 0.92, slideFrom: 60 },
    { bar: 3, step: 6, midi: 64, durSteps: 2, vel: 0.82 },
    { bar: 3, step: 9, midi: 61, durSteps: 2, vel: 0.78 },
    { bar: 3, step: 12, midi: 58, durSteps: 1.5, vel: 0.74 },
    { bar: 3, step: 13.5, midi: 57, durSteps: 1, vel: 0.72 },
    { bar: 3, step: 14.5, midi: 58, durSteps: 0.75, vel: 0.7 },
    { bar: 3, step: 15.25, midi: 61, durSteps: 0.75, vel: 0.8 },

    // Bar 4-7
    { bar: 4, step: 0, midi: 62, durSteps: 2, vel: 0.88 },
    { bar: 4, step: 2, midi: 65, durSteps: 2, vel: 0.84 },
    { bar: 4, step: 4, midi: 69, durSteps: 4, vel: 0.96, slideFrom: 67 },
    { bar: 4, step: 9, midi: 67, durSteps: 2, vel: 0.78 },
    { bar: 4, step: 11, midi: 65, durSteps: 2, vel: 0.76 },
    { bar: 4, step: 14, midi: 64, durSteps: 2, vel: 0.72 },

    { bar: 5, step: 0, midi: 62, durSteps: 3, vel: 0.86 },
    { bar: 5, step: 4, midi: 58, durSteps: 2, vel: 0.74 },
    { bar: 5, step: 7, midi: 62, durSteps: 3, vel: 0.82 },
    { bar: 5, step: 10, midi: 65, durSteps: 3, vel: 0.9, slideFrom: 64 },
    { bar: 5, step: 14, midi: 62, durSteps: 2, vel: 0.74 },

    { bar: 6, step: 0, midi: 60, durSteps: 2, vel: 0.82 },
    { bar: 6, step: 3, midi: 58, durSteps: 2, vel: 0.76 },
    { bar: 6, step: 6, midi: 55, durSteps: 3, vel: 0.8 },
    { bar: 6, step: 10, midi: 58, durSteps: 3, vel: 0.82 },
    { bar: 6, step: 13, midi: 62, durSteps: 3, vel: 0.88 },

    // Bar 7: Hijaz cascade with fast risha turnaround into Section B
    { bar: 7, step: 0, midi: 61, durSteps: 3, vel: 0.94, slideFrom: 62 },
    { bar: 7, step: 4, midi: 64, durSteps: 2, vel: 0.86 },
    { bar: 7, step: 6, midi: 67, durSteps: 2, vel: 0.9 },
    { bar: 7, step: 9, midi: 65, durSteps: 2, vel: 0.8 },
    { bar: 7, step: 11, midi: 64, durSteps: 1.5, vel: 0.78 },
    { bar: 7, step: 12.5, midi: 61, durSteps: 1.5, vel: 0.84 },
    { bar: 7, step: 14, midi: 64, durSteps: 1, vel: 0.86 },
    { bar: 7, step: 15, midi: 61, durSteps: 1, vel: 0.9 },

    // Section B (Bars 8-15): Confident rhythmic dialogue with Strings
    { bar: 8, step: 0, midi: 50, durSteps: 3, vel: 0.82 },
    { bar: 8, step: 3, midi: 57, durSteps: 2, vel: 0.74 },
    { bar: 8, step: 6, midi: 62, durSteps: 3, vel: 0.84 },
    { bar: 8, step: 10, midi: 65, durSteps: 2, vel: 0.8 },
    { bar: 8, step: 14, midi: 64, durSteps: 2, vel: 0.74 },

    { bar: 9, step: 0, midi: 48, durSteps: 3, vel: 0.78 },
    { bar: 9, step: 4, midi: 60, durSteps: 3, vel: 0.8 },
    { bar: 9, step: 8, midi: 64, durSteps: 2, vel: 0.76 },
    { bar: 9, step: 12, midi: 62, durSteps: 3, vel: 0.76 },

    { bar: 10, step: 0, midi: 58, durSteps: 3, vel: 0.82 },
    { bar: 10, step: 6, midi: 65, durSteps: 3, vel: 0.82 },
    { bar: 10, step: 11, midi: 64, durSteps: 2, vel: 0.76 },
    { bar: 10, step: 14, midi: 62, durSteps: 2, vel: 0.72 },

    { bar: 11, step: 0, midi: 61, durSteps: 3, vel: 0.84, slideFrom: 60 },
    { bar: 11, step: 6, midi: 64, durSteps: 2, vel: 0.78 },
    { bar: 11, step: 10, midi: 67, durSteps: 3, vel: 0.84 },
    { bar: 11, step: 14, midi: 64, durSteps: 2, vel: 0.74 },

    { bar: 12, step: 0, midi: 55, durSteps: 3, vel: 0.82 },
    { bar: 12, step: 6, midi: 62, durSteps: 2, vel: 0.8 },
    { bar: 12, step: 10, midi: 65, durSteps: 3, vel: 0.84 },
    { bar: 12, step: 14, midi: 62, durSteps: 2, vel: 0.74 },

    { bar: 13, step: 2, midi: 62, durSteps: 3, vel: 0.8 },
    { bar: 13, step: 8, midi: 69, durSteps: 3, vel: 0.86, slideFrom: 67 },
    { bar: 13, step: 12, midi: 65, durSteps: 3, vel: 0.8 },

    { bar: 14, step: 0, midi: 58, durSteps: 3, vel: 0.84 },
    { bar: 14, step: 6, midi: 64, durSteps: 3, vel: 0.82 },
    { bar: 14, step: 11, midi: 62, durSteps: 3, vel: 0.78 },

    // Bar 15: Virtuosic ascending Hijaz run launching Climax!
    { bar: 15, step: 0, midi: 61, durSteps: 2, vel: 0.86 },
    { bar: 15, step: 4, midi: 64, durSteps: 2, vel: 0.88 },
    { bar: 15, step: 8, midi: 67, durSteps: 2, vel: 0.92 },
    { bar: 15, step: 10, midi: 69, durSteps: 1.5, vel: 0.94 },
    { bar: 15, step: 11.5, midi: 70, durSteps: 1.5, vel: 0.96 },
    { bar: 15, step: 13, midi: 73, durSteps: 1.5, vel: 0.98 },
    { bar: 15, step: 14.5, midi: 74, durSteps: 1.5, vel: 1.0 },

    // Section D (Bars 24-31): Intimate Nocturnal Return
    { bar: 24, step: 0, midi: 62, durSteps: 3, vel: 0.88, slideFrom: 61 },
    { bar: 24, step: 3, midi: 57, durSteps: 2, vel: 0.7 },
    { bar: 24, step: 6, midi: 65, durSteps: 3, vel: 0.9, slideFrom: 64 },
    { bar: 24, step: 10, midi: 64, durSteps: 2, vel: 0.74 },
    { bar: 24, step: 12, midi: 62, durSteps: 4, vel: 0.8 },

    { bar: 25, step: 0, midi: 62, durSteps: 3, vel: 0.82 },
    { bar: 25, step: 4, midi: 69, durSteps: 4, vel: 0.88, slideFrom: 67 },
    { bar: 25, step: 10, midi: 65, durSteps: 3, vel: 0.76 },
    { bar: 25, step: 14, midi: 64, durSteps: 2, vel: 0.7 },

    { bar: 26, step: 0, midi: 60, durSteps: 3, vel: 0.82 },
    { bar: 26, step: 4, midi: 58, durSteps: 3, vel: 0.74 },
    { bar: 26, step: 8, midi: 62, durSteps: 3, vel: 0.82 },
    { bar: 26, step: 12, midi: 60, durSteps: 4, vel: 0.76 },

    { bar: 27, step: 0, midi: 62, durSteps: 3, vel: 0.8 },
    { bar: 27, step: 4, midi: 60, durSteps: 3, vel: 0.74 },
    { bar: 27, step: 8, midi: 57, durSteps: 4, vel: 0.78 },
    { bar: 27, step: 13, midi: 64, durSteps: 3, vel: 0.74 },

    { bar: 28, step: 2, midi: 65, durSteps: 4, vel: 0.78, slideFrom: 64 },
    { bar: 28, step: 8, midi: 64, durSteps: 3, vel: 0.72 },
    { bar: 28, step: 12, midi: 62, durSteps: 4, vel: 0.74 },

    { bar: 29, step: 2, midi: 62, durSteps: 4, vel: 0.74 },
    { bar: 29, step: 8, midi: 65, durSteps: 4, vel: 0.76 },

    { bar: 30, step: 0, midi: 60, durSteps: 4, vel: 0.74 },
    { bar: 30, step: 6, midi: 58, durSteps: 4, vel: 0.7 },
    { bar: 30, step: 12, midi: 62, durSteps: 4, vel: 0.72 },

    { bar: 31, step: 0, midi: 61, durSteps: 4, vel: 0.8, slideFrom: 62 },
    { bar: 31, step: 8, midi: 64, durSteps: 3, vel: 0.74 },
    { bar: 31, step: 12, midi: 61, durSteps: 4, vel: 0.78 },
  ];

  for (const h of hits) {
    renderOudNote(
      stems,
      rng,
      h.midi,
      h.bar * MUSIC_BAR_SEC + h.step * STEP + jitter(rng, 0.005),
      h.durSteps * STEP,
      h.vel,
      0.42 + rng.range(-0.08, 0.08),
      {
        slideFromMidi: h.slideFrom,
        slideSec: 0.065,
        revSend: 0.4,
        dlySend: 0.44,
      }
    );
  }

  // Section C (Bars 16-23): Virtuosic Climax Oud Counter-Arpeggios
  const climaxPattern = [0, 3, 2, 4, 1, 5, 3, 4];
  for (let bar = 16; bar < 24; bar++) {
    const ch = CHORDS[bar];
    for (let i = 0; i < 8; i++) {
      const st = i * 2;
      const baseNote = ch.arp[climaxPattern[i] % ch.arp.length];
      const midi = baseNote < 52 ? baseNote + 12 : baseNote;
      const accent = i === 0 || i === 3 || i === 6 ? 0.96 : 0.74;
      renderOudNote(
        stems,
        rng,
        midi,
        bar * MUSIC_BAR_SEC + st * STEP + jitter(rng, 0.005),
        STEP * 1.9,
        accent,
        0.46 + (i % 2 === 0 ? 0.08 : -0.08),
        {
          slideFromMidi: i === 0 && bar === 22 ? midi + 1 : undefined,
          revSend: 0.38,
          dlySend: 0.48,
        }
      );
    }
  }
}

/** Layer 7: Dark Velvet String Orchestra — Main Melody + True 2-Part Counter-Harmony! */
function renderStringLayer(stems: MusicStems, rng: Rng): void {
  const n = (
    bar: number,
    beat: number,
    midi: number,
    durBeats: number,
    vel: number,
    slideFromMidi?: number,
    slideSec?: number
  ): StringNote => ({
    midi,
    startSec: bar * MUSIC_BAR_SEC + beat * BEAT,
    durSec: durBeats * BEAT,
    vel,
    slideFromMidi,
    slideSec,
  });

  // Phrase 1 (Bars 8-11): Brooding lower-mid string theme
  renderStringEnsemblePhrase(
    stems,
    rng,
    [
      n(8, 0.0, 57, 2.5, 0.78, 55, 0.14),
      n(8, 2.5, 58, 0.75, 0.72),
      n(8, 3.25, 57, 0.75, 0.68),
      n(9, 0.0, 53, 1.5, 0.72),
      n(9, 1.5, 55, 1.0, 0.76),
      n(9, 2.5, 57, 1.5, 0.82),
      n(10, 0.0, 53, 1.5, 0.76),
      n(10, 1.5, 62, 1.75, 0.88, undefined, 0.14),
      n(10, 3.25, 60, 0.75, 0.78),
      n(11, 0.0, 58, 1.5, 0.8),
      n(11, 1.5, 57, 2.2, 0.84),
    ],
    {
      level: 0.21,
      revSend: 0.85,
      octaveSub: false,
      brightness: 0.42,
      panCenter: -0.14,
      panSpread: 0.65,
    }
  );

  // Phrase 2 (Bars 12-15): Rising tension + warm inner counter-harmony
  renderStringEnsemblePhrase(
    stems,
    rng,
    [
      n(12, 0.0, 55, 1.5, 0.78),
      n(12, 1.5, 57, 1.0, 0.8),
      n(12, 2.5, 58, 0.75, 0.84),
      n(12, 3.25, 62, 0.75, 0.88),
      n(13, 0.0, 60, 2.0, 0.84),
      n(13, 2.0, 57, 1.0, 0.76),
      n(13, 3.0, 53, 1.0, 0.72),
      n(14, 0.0, 55, 1.5, 0.8),
      n(14, 1.5, 58, 1.0, 0.84),
      n(14, 2.5, 57, 0.75, 0.78),
      n(14, 3.25, 55, 0.75, 0.74),
      n(15, 0.0, 52, 1.5, 0.8),
      n(15, 1.5, 57, 1.25, 0.88, undefined, 0.12),
      n(15, 2.75, 61, 1.25, 0.94, undefined, 0.1),
    ],
    {
      level: 0.21,
      revSend: 0.86,
      octaveSub: true,
      brightness: 0.52,
      panCenter: -0.12,
      panSpread: 0.68,
    }
  );

  // Inner Viola/Cello Counter-Harmony for Bars 12-15 (right-weighted stereo!)
  renderStringEnsemblePhrase(
    stems,
    rng,
    [
      n(12, 0.0, 50, 4.0, 0.68), // D3
      n(13, 0.0, 53, 4.0, 0.72), // F3
      n(14, 0.0, 50, 2.5, 0.74), // D3
      n(14, 2.5, 52, 1.5, 0.76), // E3
      n(15, 0.0, 55, 2.0, 0.8), // G3
      n(15, 2.0, 57, 2.0, 0.86), // A3 -> lifts into Climax!
    ],
    {
      level: 0.14,
      revSend: 0.9,
      octaveSub: false,
      brightness: 0.36,
      panCenter: 0.24,
      panSpread: 0.52,
    }
  );

  // Phrase 3 (Bars 16-19): CLIMAX Part 1 — Sweeping Octave Melody Strings
  renderStringEnsemblePhrase(
    stems,
    rng,
    [
      n(16, 0.0, 62, 1.5, 0.92, 61, 0.09),
      n(16, 1.5, 65, 1.25, 0.96),
      n(16, 2.75, 64, 0.75, 0.88),
      n(16, 3.5, 62, 0.5, 0.82),
      n(17, 0.0, 64, 1.75, 0.94),
      n(17, 1.75, 67, 1.5, 0.98, undefined, 0.11),
      n(17, 3.25, 64, 0.75, 0.86),
      n(18, 0.0, 65, 1.25, 0.94),
      n(18, 1.25, 69, 1.75, 1.0, undefined, 0.13),
      n(18, 3.0, 67, 0.5, 0.9),
      n(18, 3.5, 65, 0.5, 0.86),
      n(19, 0.0, 64, 2.0, 0.9),
      n(19, 2.0, 60, 1.0, 0.82),
      n(19, 3.0, 62, 1.0, 0.88),
    ],
    {
      level: 0.23,
      revSend: 0.88,
      octaveSub: true,
      brightness: 0.68,
      panCenter: -0.1,
      panSpread: 0.74,
    }
  );

  // CLIMAX Part 1 Lush Counter-Harmony (warm lower 3rds/6ths — instant Hollywood orchestra!)
  renderStringEnsemblePhrase(
    stems,
    rng,
    [
      n(16, 0.0, 58, 2.0, 0.78), // Bb3
      n(16, 2.0, 57, 2.0, 0.76), // A3
      n(17, 0.0, 60, 2.0, 0.82), // C4
      n(17, 2.0, 62, 2.0, 0.84), // D4
      n(18, 0.0, 62, 1.5, 0.84), // D4
      n(18, 1.5, 65, 2.5, 0.88), // F4 (harmonic 3rd below A4!)
      n(19, 0.0, 60, 2.0, 0.82), // C4
      n(19, 2.0, 57, 2.0, 0.78), // A3
    ],
    {
      level: 0.15,
      revSend: 0.92,
      octaveSub: false,
      brightness: 0.48,
      panCenter: 0.26,
      panSpread: 0.58,
    }
  );

  // Phrase 4 (Bars 20-23): CLIMAX Part 2 — Peak -> Levantine Ebmaj7#11 Chills!
  renderStringEnsemblePhrase(
    stems,
    rng,
    [
      n(20, 0.0, 70, 1.5, 0.96, 69, 0.11),
      n(20, 1.5, 69, 1.0, 0.92),
      n(20, 2.5, 67, 0.75, 0.88),
      n(20, 3.25, 65, 0.75, 0.84),
      n(21, 0.0, 69, 1.75, 0.92),
      n(21, 1.75, 65, 1.25, 0.86),
      n(21, 3.0, 62, 1.0, 0.82),
      // Bar 22 (Ebmaj7#11): G4 -> haunting velvet slide to Eb4 -> D4 -> Bb3!
      n(22, 0.0, 67, 1.5, 0.96),
      n(22, 1.5, 63, 1.5, 0.98, 65, 0.14),
      n(22, 3.0, 62, 0.5, 0.86),
      n(22, 3.5, 58, 0.5, 0.8),
      // Bar 23 (A7b9): C#4 -> E4 -> A3
      n(23, 0.0, 61, 1.5, 0.92),
      n(23, 1.5, 64, 1.25, 0.9),
      n(23, 2.75, 57, 1.3, 0.8),
    ],
    {
      level: 0.23,
      revSend: 0.9,
      octaveSub: true,
      brightness: 0.66,
      panCenter: -0.1,
      panSpread: 0.74,
    }
  );

  // CLIMAX Part 2 Counter-Harmony (spine-chilling suspension on Bar 22 Ebmaj7#11!)
  renderStringEnsemblePhrase(
    stems,
    rng,
    [
      n(20, 0.0, 62, 2.0, 0.84), // D4
      n(20, 2.0, 58, 2.0, 0.8), // Bb3
      n(21, 0.0, 62, 2.0, 0.82), // D4
      n(21, 2.0, 57, 2.0, 0.78), // A3
      n(22, 0.0, 62, 1.5, 0.88), // D4 (maj7 over Eb!)
      n(22, 1.5, 58, 2.5, 0.86), // Bb3 (5th over Eb!)
      n(23, 0.0, 55, 2.0, 0.82), // G3 (b7 over A7!)
      n(23, 2.0, 52, 2.0, 0.76), // E3
    ],
    {
      level: 0.15,
      revSend: 0.92,
      octaveSub: false,
      brightness: 0.46,
      panCenter: 0.26,
      panSpread: 0.58,
    }
  );

  // Phrase 5 (Bars 28-31): Intimate Nocturnal Coda sighing cleanly back into Bar 0
  renderStringEnsemblePhrase(
    stems,
    rng,
    [
      n(28, 0.0, 57, 2.5, 0.68, 55, 0.16),
      n(28, 2.5, 53, 1.5, 0.62),
      n(29, 0.0, 62, 2.25, 0.7, undefined, 0.15),
      n(29, 2.25, 57, 1.75, 0.64),
      n(30, 0.0, 55, 2.25, 0.62),
      n(30, 2.25, 53, 1.75, 0.58),
      n(31, 0.0, 52, 2.0, 0.56),
      n(31, 2.0, 50, 1.9, 0.52),
    ],
    {
      level: 0.18,
      revSend: 0.88,
      octaveSub: false,
      brightness: 0.34,
      panCenter: -0.18,
      panSpread: 0.64,
    }
  );
}

/** Render the 32-bar seamless loop + wrap-around lead-in/lead-out for zero-click Opus encoding. */
export function renderMarketTrack(rng: Rng): {
  loopLeft: Float32Array;
  loopRight: Float32Array;
  encodedLeft: Float32Array;
  encodedRight: Float32Array;
  loopSamples: number;
  leadInSamples: number;
} {
  const sr = MUSIC_SR;
  const loopSamples = Math.round(MUSIC_LOOP_SEC * sr);
  const tailSamples = Math.round(TAIL_SEC * sr);
  const totalSamples = loopSamples + tailSamples;

  const stems: MusicStems = {
    sr,
    dryL: new Float32Array(totalSamples),
    dryR: new Float32Array(totalSamples),
    padL: new Float32Array(totalSamples),
    padR: new Float32Array(totalSamples),
    revL: new Float32Array(totalSamples),
    revR: new Float32Array(totalSamples),
    dlyL: new Float32Array(totalSamples),
    dlyR: new Float32Array(totalSamples),
    kickDuck: new Float32Array(totalSamples),
  };

  renderPercussionLayer(stems, rng.fork());
  renderBassLayer(stems, rng.fork());
  renderKeysAndGuitarLayer(stems, rng.fork());
  renderModularArpLayer(stems, rng.fork());
  renderPadAndBrassLayer(stems, rng.fork());
  renderOudLayer(stems, rng.fork());
  renderStringLayer(stems, rng.fork());

  // Dual-BBD stereo chorus on the horizon pad bus
  applyStereoChorus(stems.padL, stems.padR, sr, 0.52);
  for (let i = 0; i < totalSamples; i++) {
    stems.dryL[i] += stems.padL[i];
    stems.dryR[i] += stems.padR[i];
  }

  // Tempo-synced stereo ping-pong tape delay (dotted-eighth L, quarter R)
  const delayWetL = new Float32Array(totalSamples);
  const delayWetR = new Float32Array(totalSamples);
  applyTapeDelay(stems.dlyL, stems.dlyR, delayWetL, delayWetR, sr, STEP * 3, STEP * 4, 0.36, 0.62);
  for (let i = 0; i < totalSamples; i++) {
    stems.dryL[i] += delayWetL[i];
    stems.dryR[i] += delayWetR[i];
    stems.revL[i] += delayWetL[i] * 0.28;
    stems.revR[i] += delayWetR[i] * 0.28;
  }

  // 16-channel modulated Hadamard FDN + desert-stone early reflections hall (RT60 = 2.9 s)
  applyHallReverb(stems.revL, stems.revR, stems.dryL, stems.dryR, sr, 2.9, 0.8);

  // Circular tail fold onto bar 0
  const loopLeft = new Float32Array(loopSamples);
  const loopRight = new Float32Array(loopSamples);
  for (let i = 0; i < loopSamples; i++) {
    loopLeft[i] = stems.dryL[i];
    loopRight[i] = stems.dryR[i];
  }
  const wrapLen = Math.min(tailSamples, loopSamples);
  for (let i = 0; i < wrapLen; i++) {
    const fade = i > wrapLen - 2048 ? clamp((wrapLen - i) / 2048, 0, 1) : 1;
    loopLeft[i] += stems.dryL[loopSamples + i] * fade;
    loopRight[i] += stems.dryR[loopSamples + i] * fade;
  }

  addAnalogAir(loopLeft, loopRight, sr, rng.fork(), 0.0036);
  masterStereo(loopLeft, loopRight, sr, 0.18);

  // Build Opus-safe wrap-around stream: [Bar 31 lead-in] + [Bars 0..31] + [Bar 0 lead-out]
  const leadInSamples = Math.round(MUSIC_LEAD_IN_SEC * sr);
  const leadOutSamples = Math.round(MUSIC_LEAD_OUT_SEC * sr);
  const encLen = leadInSamples + loopSamples + leadOutSamples;
  const encodedLeft = new Float32Array(encLen);
  const encodedRight = new Float32Array(encLen);

  // Pre-roll: final bar (bar 31) with short fade-in at the very start of file
  for (let i = 0; i < leadInSamples; i++) {
    const srcIdx = loopSamples - leadInSamples + i;
    const f = i < 1024 ? i / 1024 : 1;
    encodedLeft[i] = loopLeft[srcIdx] * f;
    encodedRight[i] = loopRight[srcIdx] * f;
  }
  // Core 32-bar loop
  encodedLeft.set(loopLeft, leadInSamples);
  encodedRight.set(loopRight, leadInSamples);
  // Post-roll: opening bar (bar 0) with short fade-out at the very end of file
  for (let i = 0; i < leadOutSamples; i++) {
    const f = i > leadOutSamples - 1024 ? (leadOutSamples - i) / 1024 : 1;
    encodedLeft[leadInSamples + loopSamples + i] = loopLeft[i] * f;
    encodedRight[leadInSamples + loopSamples + i] = loopRight[i] * f;
  }

  return { loopLeft, loopRight, encodedLeft, encodedRight, loopSamples, leadInSamples };
}
