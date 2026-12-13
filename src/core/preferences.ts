/** Menu settings kept in local storage, so they survive reloads and new visits.
 * Audio volumes have their own key in `src/audio/settings.ts`.
 */

import { QUALITY_PRESETS } from './config.ts';
import type { RuntimeConfig } from './config.ts';
import { hasOwn } from './guards.ts';

export type Preferences = Pick<
  RuntimeConfig,
  'quality' | 'worldScale' | 'sensitivity' | 'fov' | 'invertY' | 'firingShake'
>;

const STORAGE_KEY = 'ow:preferences:v1';
/** Saved settings; blocked or corrupt storage gives none, so config defaults apply. */
export function loadPreferences(): Partial<Preferences> {
  try {
    // oxlint-disable-next-line typescript/no-unsafe-assignment -- only savePreference writes this key.
    const saved: Partial<Preferences> = JSON.parse(
      globalThis.localStorage.getItem(STORAGE_KEY) ?? '{}'
    );
    // A preset removed in a later version would otherwise reach createConfig.
    if (saved.quality !== undefined && !hasOwn(QUALITY_PRESETS, saved.quality))
      delete saved.quality;
    return saved;
  } catch {
    return {};
  }
}

/** Saves the one setting the player changed, so defaults and URL overrides stay unsaved. */
export function savePreference<K extends keyof Preferences>(key: K, value: Preferences[K]): void {
  const prefs = loadPreferences();
  prefs[key] = value;
  try {
    globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    /* storage blocked: settings last for this page */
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
