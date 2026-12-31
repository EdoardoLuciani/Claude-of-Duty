import type { FoleyKind } from './foley-urls.ts';

/** One movement of the hand or cloth: a single swell, as long as the movement is.
 * Times in seconds, band edges in Hz. */
interface HealStroke {
  take: FoleyKind | 'radio-click';
  /** Always this one of its recordings, where the others differ too much. */
  only?: number;
  at: number;
  /** Loudest while the hand is fastest, silent where it stops. */
  rise: number;
  hold?: number;
  fall: number;
  /** Playback rate; a pair glides, which draws the cloth tighter. */
  rate: number | readonly [number, number];
  level: number;
  band: readonly [number, number];
}

/** Bandaging, one entry per beat of `bandage-motion.ts`; `bandage` is the gun coming back up. */
export const HEAL_STROKES: Record<HealCue, readonly HealStroke[]> = {
  'heal:stow': [
    { take: 'cloth', at: 0, rise: 0.04, fall: 0.09, rate: 0.9, level: 0.2, band: [260, 5000] },
  ],
  'heal:bring': [
    { take: 'cloth', at: 0, rise: 0.15, fall: 0.13, rate: 1, level: 0.4, band: [300, 8000] },
  ],
  'heal:place': [
    { take: 'cloth', at: 0, rise: 0.05, fall: 0.14, rate: 0.95, level: 0.17, band: [260, 8000] },
    {
      take: 'impact-fabric',
      at: 0.04,
      rise: 0.02,
      fall: 0.12,
      rate: 1.1,
      level: 0.08,
      band: [200, 2500],
    },
  ],
  'heal:wrap': [
    {
      take: 'cloth',
      at: 0,
      rise: 0.32,
      hold: 0.06,
      fall: 0.12,
      rate: 1,
      level: 0.5,
      band: [380, 11000],
    },
  ],
  'heal:overlap': [
    {
      take: 'cloth',
      at: 0,
      rise: 0.3,
      hold: 0.1,
      fall: 0.11,
      rate: 1.12,
      level: 0.5,
      band: [380, 11000],
    },
  ],
  'heal:cinch': [
    {
      take: 'cloth',
      at: 0,
      rise: 0.14,
      fall: 0.09,
      rate: [0.9, 1.45],
      level: 0.46,
      band: [450, 11000],
    },
  ],
  'heal:lay': [
    { take: 'cloth', at: 0, rise: 0.1, fall: 0.11, rate: 0.9, level: 0.16, band: [300, 7000] },
  ],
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
    { take: 'cloth', at: 0, rise: 0.05, fall: 0.1, rate: 0.95, level: 0.15, band: [280, 5000] },
  ],
  'heal:leave': [
    { take: 'cloth', at: 0, rise: 0.11, fall: 0.13, rate: 0.95, level: 0.36, band: [280, 7000] },
  ],
  bandage: [
    { take: 'cloth', at: 0, rise: 0.08, fall: 0.2, rate: 0.85, level: 0.24, band: [260, 6000] },
  ],
};
export type HealCue =
  | `heal:${'stow' | 'bring' | 'place' | 'wrap' | 'overlap' | 'cinch' | 'lay' | 'press' | 'leave'}`
  | 'bandage';
