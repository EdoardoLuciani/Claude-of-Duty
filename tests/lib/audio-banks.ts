import { CALLOUT_URLS } from '../../src/audio/callouts.ts';
import { COMBAT_URLS } from '../../src/audio/combat.ts';
import { ENVIRONMENT_URLS } from '../../src/audio/environment.ts';
import { EXPLOSION_URLS } from '../../src/audio/explosions.ts';
import { FOLEY_URLS } from '../../src/audio/foley-urls.ts';
import { HIT_URLS } from '../../src/audio/hits.ts';
import { RADIO_URLS } from '../../src/audio/radio.ts';
import { REACTION_URLS } from '../../src/audio/reactions.ts';
import { RELOAD_URLS } from '../../src/audio/reloads.ts';

/** Every bank of recordings besides the firearm reports and the heartbeat. */
export const AUDIO_BANKS: ReadonlyArray<Record<string, readonly string[]>> = [
  CALLOUT_URLS,
  ENVIRONMENT_URLS,
  EXPLOSION_URLS,
  FOLEY_URLS,
  HIT_URLS,
  RADIO_URLS,
  REACTION_URLS,
  RELOAD_URLS,
  COMBAT_URLS,
];
