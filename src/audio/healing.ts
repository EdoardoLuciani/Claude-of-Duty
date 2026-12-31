import type { FoleyKind } from './foley-urls.ts';

/** One movement of the hand or cloth: a single swell, as long as the movement is.
 * Times in seconds, band edges in Hz. */
export interface HealStroke {
  /** Clothing unless it says otherwise. */
  take?: FoleyKind | 'radio-click';
  /** Always this one of its recordings, where the others differ too much. */
  only?: number;
  /** Delay after the beat. */
  at?: number;
  /** Loudest while the hand is fastest, silent where it stops. */
  rise: number;
  hold?: number;
  fall: number;
  /** Playback rate; gliding up to `rateTo` draws the cloth tighter. */
  rate: number;
  rateTo?: number;
  level: number;
  band: readonly [number, number];
}

/** Seconds two clothing takes overlap inside a stroke. Their edges are quiet, so the next is
 * fully in before the last starts to fade. */
export const HEAL_OVERLAP = 0.1;
/** Bandaging, one entry per beat of `bandage-motion.ts`, then the gun coming back up. */
export const HEAL_STROKES = {
  'heal:stow': [{ rise: 0.04, fall: 0.09, rate: 0.9, level: 0.2, band: [260, 5000] }],
  'heal:bring': [{ rise: 0.15, fall: 0.13, rate: 1, level: 0.4, band: [300, 8000] }],
  'heal:place': [
    { rise: 0.05, fall: 0.1, rate: 0.95, level: 0.17, band: [260, 8000] },
    {
      take: 'impact-fabric',
      at: 0.04,
      rise: 0.02,
      fall: 0.09,
      rate: 1.1,
      level: 0.08,
      band: [200, 2500],
    },
  ],
  'heal:wrap': [{ rise: 0.32, hold: 0.06, fall: 0.12, rate: 1, level: 0.5, band: [380, 11000] }],
  'heal:overlap': [
    { rise: 0.3, hold: 0.1, fall: 0.11, rate: 1.12, level: 0.5, band: [380, 11000] },
  ],
  'heal:cinch': [
    {
      rise: 0.08,
      hold: 0.07,
      fall: 0.08,
      rate: 0.9,
      rateTo: 1.45,
      level: 0.46,
      band: [450, 11000],
    },
  ],
  'heal:lay': [{ rise: 0.1, fall: 0.11, rate: 0.9, level: 0.16, band: [300, 7000] }],
  'heal:press': [
    {
      take: 'radio-click',
      only: 0,
      at: 0.01,
      rise: 0.002,
      fall: 0.09,
      rate: 1,
      level: 1.05,
      band: [500, 8000],
    },
    { rise: 0.05, fall: 0.1, rate: 0.95, level: 0.15, band: [280, 5000] },
  ],
  'heal:leave': [{ rise: 0.11, fall: 0.13, rate: 0.95, level: 0.36, band: [280, 7000] }],
  'heal:raise': [{ rise: 0.08, fall: 0.2, rate: 0.85, level: 0.24, band: [260, 6000] }],
} satisfies Record<string, readonly HealStroke[]>;
export type HealCue = keyof typeof HEAL_STROKES;
