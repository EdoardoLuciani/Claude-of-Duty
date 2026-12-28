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

const STORAGE_KEY = 'ow:preferences:v1';
/** Settings for this page once storage refuses a write. */
let unsaved: SavedSettings | null = null;

/** Copy only defined, still-valid preference fields without mutating via `delete`. */
function sanitize(
  source: SavedSettings,
  skipVolumes = false,
  drop: readonly (keyof SavedSettings)[] = []
): SavedSettings {
  const out: SavedSettings = {};
  if (
    source.quality !== undefined &&
    !drop.includes('quality') &&
    hasOwn(QUALITY_PRESETS, source.quality)
  )
    out.quality = source.quality;
  if (source.worldScale !== undefined && !drop.includes('worldScale'))
    out.worldScale = source.worldScale;
  if (source.sensitivity !== undefined && !drop.includes('sensitivity'))
    out.sensitivity = source.sensitivity;
  if (source.fov !== undefined && !drop.includes('fov')) out.fov = source.fov;
  if (source.invertY !== undefined && !drop.includes('invertY')) out.invertY = source.invertY;
  if (source.firingShake !== undefined && !drop.includes('firingShake'))
    out.firingShake = source.firingShake;
  if (!skipVolumes && source.volumes !== undefined && !drop.includes('volumes'))
    out.volumes = source.volumes;
  return out;
}

/** Blocked or corrupt storage gives nothing saved, so defaults apply. */
function loadSaved(skipVolumes = false): SavedSettings {
  if (unsaved) return sanitize(unsaved, skipVolumes);
  try {
    // oxlint-disable-next-line typescript/no-unsafe-assignment -- only savePreference writes this key.
    const saved: SavedSettings = JSON.parse(globalThis.localStorage.getItem(STORAGE_KEY) ?? '{}');
    return sanitize(saved, skipVolumes);
  } catch {
    return {};
  }
}

/** Saved config fields, ready to spread into createConfig. */
export function loadPreferences(): Partial<Preferences> {
  return loadSaved(true);
}

export function loadSavedVolumes(): Partial<VolumeSettings> {
  return loadSaved().volumes ?? {};
}

/** Saves the one setting the player changed, so defaults and URL overrides stay unsaved. */
export function savePreference<K extends keyof SavedSettings>(
  key: K,
  value: SavedSettings[K]
): void {
  const saved = loadSaved();
  saved[key] = value;
  write(saved);
}

/** Resets: forgotten settings follow the defaults, including later default changes. */
export function forgetPreferences(keys: readonly (keyof SavedSettings)[]): void {
  write(sanitize(loadSaved(), false, keys));
}

function write(saved: SavedSettings): void {
  try {
    globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
  } catch {
    unsaved = saved; // Storage blocked: settings last for this page.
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
