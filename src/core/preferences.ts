/** Menu settings and audio volumes kept in local storage as one JSON object, so they
 * survive reloads and new visits.
 */

import type { VolumeSettings } from '../audio/settings.ts';
import { QUALITY_PRESETS } from './config.ts';
import type { RuntimeConfig } from './config.ts';
import { hasOwn } from './guards.ts';

export type Preferences = Pick<
  RuntimeConfig,
  'quality' | 'worldScale' | 'sensitivity' | 'fov' | 'invertY' | 'firingShake'
>;

interface SavedSettings extends Partial<Preferences> {
  volumes?: Partial<VolumeSettings>;
}

/** Settings to write, undefined where forgotten. */
type Changes = { [K in keyof SavedSettings]: SavedSettings[K] | undefined };

const STORAGE_KEY = 'ow:preferences:v1';
/** Changes storage has refused. They last for this page, or until it accepts a write. */
let unsaved: Changes = {};

/** Blocked or corrupt storage gives nothing saved, so defaults apply. */
function loadStored(): SavedSettings {
  try {
    // oxlint-disable-next-line typescript/no-unsafe-assignment -- only savePreference writes this key.
    const saved: SavedSettings = JSON.parse(globalThis.localStorage.getItem(STORAGE_KEY) ?? '{}');
    // A preset removed in a later version would otherwise reach createConfig.
    const { quality, ...rest } = saved;
    return quality !== undefined && hasOwn(QUALITY_PRESETS, quality) ? saved : rest;
  } catch {
    return {};
  }
}

function loadSaved(): SavedSettings {
  return Object.fromEntries(
    Object.entries({ ...loadStored(), ...unsaved }).filter(
      ([, value]): boolean => value !== undefined
    )
  );
}

/** Saved config fields, ready to spread into createConfig. */
export function loadPreferences(): Partial<Preferences> {
  const { volumes: _volumes, ...prefs } = loadSaved();
  return prefs;
}

export function loadSavedVolumes(): Partial<VolumeSettings> {
  return loadSaved().volumes ?? {};
}

/** Saves the one setting the player changed, so defaults and URL overrides stay unsaved. */
export function savePreference<K extends keyof SavedSettings>(
  key: K,
  value: SavedSettings[K]
): void {
  write({ [key]: value });
}

/** Resets: forgotten settings follow the defaults, including later default changes. */
export function forgetPreferences(keys: readonly (keyof SavedSettings)[]): void {
  write(Object.fromEntries(keys.map((key): [string, undefined] => [key, undefined])));
}

function write(changes: Changes): void {
  unsaved = { ...unsaved, ...changes };
  try {
    globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(loadSaved()));
    unsaved = {};
  } catch {
    // Storage blocked: the changes stay in `unsaved`.
  }
}

/** First visit: save a preset suggested for this GPU unless the player has chosen one,
 * including while the suggestion was pending. */
export async function rememberSuggestedQuality(
  suggest: () => Promise<Preferences['quality'] | null>
): Promise<void> {
  if (loadPreferences().quality) return;
  const quality = await suggest();
  if (quality && !loadPreferences().quality) savePreference('quality', quality);
}
