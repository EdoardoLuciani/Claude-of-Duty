import { MAGAZINE_ALIASES, sampleAuthoredFire } from './authored-actions.ts';
import { createAuthoredRig } from './authored-rig.ts';
import { type AuthoredWeapon, type AuthoredWeaponSpec } from './authored-weapon.ts';
import handReference from './authored/m590/hand-reference.json' with { type: 'json' };
import manifest from './authored/m590/manifest.json' with { type: 'json' };
import type { WeaponAnimation } from './runtime-types.ts';

const ALIASES = { ...MAGAZINE_ALIASES, pump: 'Pump' };
export const M590: AuthoredWeaponSpec = {
  url: 'models/weapons/m590.runtime.glb',
  rig: 'M590_RIG',
  clips: manifest.clips,
  aliases: ALIASES,
  hands: handReference,
  ejectDir: [0.84, 0.42, 0.28],
  shell: { caseLen: 0.07, rimR: 0.01105 },
  createAnimation: createM590Animation,
};

/** Provisional native 89 mm pump travel belongs to the asset, not the adapter.
 * Clip supplies event time; one mixer samples mechanisms and shared hand controls. */
function createM590Animation(model: AuthoredWeapon): WeaponAnimation {
  const rig = createAuthoredRig(model, {
    // STEP scale is the sole visibility source; never join shared mag hide/drop paths.
    scaled: ['shell_insert'],
  });
  const animation = {
    ...rig,

    update(dt: number, clipName: string | null, clipTime: number, empty: boolean): void {
      sampleAuthoredFire(this, manifest.clips, dt, clipName, clipTime, empty);
    },
  };
  return animation;
}
