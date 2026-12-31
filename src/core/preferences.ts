/** Menu settings and audio volumes kept in local storage as one JSON object, so they
 * survive reloads and new visits.
 */

import type { VolumeKey, VolumeSettings } from '../audio/settings.ts';
import { QUALITY_PRESETS } from './config.ts';
import type { RuntimeConfig } from './config.ts';
import { hasOwn } from './guards.ts';

export type Preferences = Pick<
  RuntimeConfig,
  'quality' | 'worldScale' | 'sensitivity' | 'fov' | 'invertY' | 'firingShake' | 'showFps'
>;

interface SavedSettings extends Partial<Preferences> {
  volumes?: Partial<VolumeSettings>;
}

type Edit = (saved: SavedSettings) => void;

const STORAGE_KEY = 'ow:preferences:v1';
/** Edits storage has refused. They last for this page, or until it accepts a write. */
let unsaved: Edit[] = [];

/** Blocked or corrupt storage gives nothing saved, so defaults apply. */
function loadStored(): SavedSettings {
  try {
    // oxlint-disable-next-line typescript/no-unsafe-assignment -- only this module writes this key.
    const saved: SavedSettings = JSON.parse(globalThis.localStorage.getItem(STORAGE_KEY) ?? '{}');
    // A preset removed in a later version would otherwise reach createConfig.
    const { quality, ...rest } = saved;
    return quality !== undefined && hasOwn(QUALITY_PRESETS, quality) ? saved : rest;
  } catch {
    return {};
  }
}

function loadSaved(): SavedSettings {
  const saved = loadStored();
  for (const edit of unsaved) edit(saved);
  return saved;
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
export function savePreference<K extends keyof Preferences>(key: K, value: Preferences[K]): void {
  write((saved): void => {
    saved[key] = value;
  });
}

/** Saves only this volume, so the others keep following the default mix. */
export function savePreferredVolume(key: VolumeKey, percent: number): void {
  write((saved): void => {
    saved.volumes = { ...saved.volumes, [key]: percent };
  });
}

/** Resets: forgotten settings follow the defaults, including later default changes. */
export function forgetPreferences(keys: readonly (keyof SavedSettings)[]): void {
  write((saved): void => {
    for (const key of keys) delete saved[key];
  });
}

function write(edit: Edit): void {
  unsaved.push(edit);
  try {
    globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(loadSaved()));
    unsaved = [];
  } catch {
    // Storage blocked: the edits stay in `unsaved`.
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
