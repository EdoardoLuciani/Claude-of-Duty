import { recordingUrls } from './recordings.ts';
import type { CueOptions } from './types.ts';
/** Authored physical contacts. Master edits/provenance: samples/hits/provenance.json. */
export const HIT_URLS = {
  flesh: recordingUrls('hits/flesh', 4),
  armour: recordingUrls('hits/armour', 3),
  break: recordingUrls('hits/break', 3),
} as const;
export interface DamageSoundOptions extends CueOptions {
  amount: number;
  armourAbsorbed: number;
  plateBreak: boolean;
}

// Incoming contacts are subjective, headlocked feedback on the existing UI bus.
// Enemy contacts use the same flesh bank through spatial foley instead.
export const HIT_MIX = {
  player: 2.3,
  plateBreak: 0.65,
  mixedHealth: 0.72,
  mixedArmour: 0.8,
  rateMin: 0.98,
  rateMax: 1.02,
  gainMin: 0.96,
  gainMax: 1.04,
  send: 0.25,
} as const;
