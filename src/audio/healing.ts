import type { FoleyKind } from './foley-urls.ts';

/** One recording shaped into part of a movement; times in seconds, band edges in Hz. */
interface HealLayer {
  take: FoleyKind | 'radio-click';
  /** Always this one of its recordings, where the others differ too much. */
  only?: number;
  at: number;
  /** Total length, and how much of it swells in. */
  len: number;
  swell: number;
  /** Playback rate; a pair glides, which draws the cloth tighter. */
  rate: number | readonly [number, number];
  level: number;
  band: readonly [number, number];
}

/** Bandaging, one entry per beat of `bandage-motion.ts`; `bandage` is the gun coming back up.
 * Short overlapping cloth takes make one steady movement and never repeat the same way. */
export const HEAL_LAYERS: Record<HealCue, readonly HealLayer[]> = {
  'heal:stow': [
    { take: 'cloth', at: 0, len: 0.2, swell: 0.03, rate: 1, level: 0.2, band: [280, 7000] },
  ],
  'heal:bring': [
    { take: 'cloth', at: 0, len: 0.28, swell: 0.1, rate: 0.9, level: 0.13, band: [300, 8000] },
    { take: 'cloth', at: 0.18, len: 0.26, swell: 0.09, rate: 1, level: 0.15, band: [300, 8000] },
    { take: 'cloth', at: 0.35, len: 0.28, swell: 0.09, rate: 0.9, level: 0.1, band: [300, 8000] },
  ],
  'heal:place': [
    { take: 'cloth', at: 0, len: 0.2, swell: 0.06, rate: 1, level: 0.32, band: [260, 9000] },
    {
      take: 'impact-fabric',
      at: 0.04,
      len: 0.14,
      swell: 0.02,
      rate: 1.1,
      level: 0.12,
      band: [200, 2500],
    },
    { take: 'cloth', at: 0.14, len: 0.3, swell: 0.08, rate: 0.85, level: 0.1, band: [300, 7000] },
    { take: 'cloth', at: 0.3, len: 0.28, swell: 0.08, rate: 0.9, level: 0.1, band: [300, 7000] },
  ],
  'heal:wrap': [
    { take: 'cloth', at: 0, len: 0.23, swell: 0.07, rate: 1.1, level: 0.34, band: [380, 11000] },
    { take: 'cloth', at: 0.13, len: 0.25, swell: 0.08, rate: 1, level: 0.33, band: [380, 11000] },
    { take: 'cloth', at: 0.27, len: 0.28, swell: 0.08, rate: 0.9, level: 0.1, band: [320, 8000] },
  ],
  'heal:overlap': [
    { take: 'cloth', at: 0, len: 0.21, swell: 0.06, rate: 1.2, level: 0.34, band: [380, 11000] },
    { take: 'cloth', at: 0.11, len: 0.23, swell: 0.08, rate: 1.1, level: 0.37, band: [380, 11000] },
    { take: 'cloth', at: 0.25, len: 0.26, swell: 0.08, rate: 0.95, level: 0.11, band: [320, 8000] },
  ],
  'heal:cinch': [
    {
      take: 'cloth',
      at: 0,
      len: 0.24,
      swell: 0.05,
      rate: [0.9, 1.45],
      level: 0.38,
      band: [450, 11000],
    },
    {
      take: 'cloth',
      at: 0.05,
      len: 0.25,
      swell: 0.06,
      rate: [0.7, 1.05],
      level: 0.2,
      band: [450, 5000],
    },
    { take: 'cloth', at: 0.22, len: 0.28, swell: 0.07, rate: 0.9, level: 0.13, band: [300, 7000] },
  ],
  'heal:press': [
    { take: 'cloth', at: 0, len: 0.2, swell: 0.03, rate: 0.95, level: 0.2, band: [280, 5000] },
    {
      take: 'radio-click',
      only: 0,
      at: 0.03,
      len: 0.09,
      swell: 0.002,
      rate: 1,
      level: 1.05,
      band: [500, 8000],
    },
    { take: 'cloth', at: 0.12, len: 0.28, swell: 0.08, rate: 0.9, level: 0.09, band: [300, 7000] },
  ],
  'heal:leave': [
    { take: 'cloth', at: 0, len: 0.28, swell: 0.09, rate: 0.9, level: 0.13, band: [280, 7000] },
    { take: 'cloth', at: 0.17, len: 0.28, swell: 0.08, rate: 0.9, level: 0.1, band: [280, 7000] },
  ],
  bandage: [
    { take: 'cloth', at: 0, len: 0.28, swell: 0.06, rate: 0.9, level: 0.17, band: [260, 6000] },
    { take: 'cloth', at: 0.14, len: 0.32, swell: 0.06, rate: 0.8, level: 0.12, band: [240, 4000] },
  ],
};
export type HealCue =
  | `heal:${'stow' | 'bring' | 'place' | 'wrap' | 'overlap' | 'cinch' | 'press' | 'leave'}`
  | 'bandage';
