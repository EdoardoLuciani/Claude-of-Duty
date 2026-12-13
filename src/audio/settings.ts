/** Player volume settings: whole percentages, saved with the other settings.
 * 100% is the authored mix and 0% is silence. Each halving of a percentage is
 * -10 dB, which listeners hear as roughly half as loud.
 */

import { clamp } from '../core/math.ts';
import { loadSavedVolumes, savePreference } from '../core/preferences.ts';
import { BUS_NAMES, type BusName } from './mixer.ts';

export type VolumeKey = 'master' | BusName;
export type VolumeSettings = Record<VolumeKey, number>;

export const VOLUME_KEYS: readonly VolumeKey[] = ['master', ...BUS_NAMES];
const LOUDNESS_EXPONENT = Math.log2(10) / 2;

export function defaultVolumes(): VolumeSettings {
  const full = 100;
  return {
    master: full,
    weapons: full,
    explosions: full,
    foley: full,
    voice: full,
    ambience: full,
    ui: full,
    music: full,
  };
}

function clampVolume(percent: number): number {
  return Math.round(clamp(percent, 0, 100));
}

/** Linear gain for a validated percentage. */
export function volumeGain(percent: number): number {
  return Math.pow(percent / 100, LOUDNESS_EXPONENT);
}

export function loadVolumes(): VolumeSettings {
  return { ...defaultVolumes(), ...loadSavedVolumes() };
}

/** Store one percentage; false when it was already set. */
export function storeVolume(volumes: VolumeSettings, key: VolumeKey, percent: number): boolean {
  const value = clampVolume(percent);
  if (volumes[key] === value) return false;
  volumes[key] = value;
  return true;
}

/** Saves only this volume, so the others keep following the default mix. */
export function saveVolume(volumes: VolumeSettings, key: VolumeKey): void {
  savePreference('volumes', { ...loadSavedVolumes(), [key]: volumes[key] });
}
