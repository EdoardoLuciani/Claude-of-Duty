/** Menu settings kept in local storage, so they survive reloads and new visits.
 * Audio volumes have their own key in `src/audio/settings.ts`.
 */

import { QUALITY_PRESETS } from './config.ts';
import type { RuntimeConfig } from './config.ts';
import { hasOwn, isRecord } from './guards.ts';

export type Preferences = Pick<
  RuntimeConfig,
  'quality' | 'worldScale' | 'sensitivity' | 'fov' | 'invertY' | 'firingShake'
>;

const STORAGE_KEY = 'ow:preferences:v1';
const NUMBERS = ['worldScale', 'sensitivity', 'fov', 'firingShake'] as const;
const KEYS = ['quality', 'invertY', ...NUMBERS] as const;

/** Missing, malformed or retired entries are left out, so config defaults apply. */
export function loadPreferences(): Partial<Preferences> {
  const prefs: Partial<Preferences> = {};
  try {
    const saved: unknown = JSON.parse(globalThis.localStorage.getItem(STORAGE_KEY) ?? '{}');
    if (!isRecord(saved)) return prefs;
    const { quality, invertY } = saved;
    if (typeof quality === 'string' && hasOwn(QUALITY_PRESETS, quality)) prefs.quality = quality;
    if (typeof invertY === 'boolean') prefs.invertY = invertY;
    for (const key of NUMBERS) {
      const value = saved[key];
      if (typeof value === 'number' && Number.isFinite(value)) prefs[key] = value;
    }
  } catch {
    /* storage blocked or corrupt: defaults */
  }
  return prefs;
}

/** Merges the given settings into the saved ones; other fields of `changes` are ignored. */
export function savePreferences(changes: Partial<Preferences>): void {
  const prefs: Record<string, unknown> = loadPreferences();
  for (const key of KEYS) if (changes[key] !== undefined) prefs[key] = changes[key];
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
  if (quality && !loadPreferences().quality) savePreferences({ quality });
}
