import type { Renderer } from 'three/webgpu';

import { createAuthoredRig } from './authored-rig.ts';
import {
  loadAuthoredWeapon,
  type AuthoredWeapon,
  type AuthoredWeaponSpec,
} from './authored-weapon.ts';
import handReference from './authored/m590/hand-reference.json' with { type: 'json' };
import manifest from './authored/m590/manifest.json' with { type: 'json' };
import type { WeaponAnimation } from './runtime-types.ts';

const ALIASES: Record<string, string> = manifest.aliases;
const M590: AuthoredWeaponSpec<'shotgun'> = {
  id: 'shotgun',
  url: 'models/weapons/m590.runtime.glb',
  rig: 'M590_RIG',
  required: ['Idle', ...Object.values(ALIASES)],
  clips: manifest.clips,
  hands: handReference,
  ejectDir: manifest.ejectionDirection,
  shell: manifest.shell,
  magSize: { len: manifest.shell.caseLen },
  reactiveFire: true,
  fxClass: manifest.fxClass,
};

export function loadM590(
  renderer: Pick<Renderer, 'hasFeature'>
): Promise<AuthoredWeapon<'shotgun'>> {
  return loadAuthoredWeapon(renderer, M590);
}

/** Provisional native 89 mm pump travel belongs to the asset, not the adapter.
 * Clip supplies event time; one mixer samples mechanisms and shared hand controls. */
export function createM590Animation(model: AuthoredWeapon<'shotgun'>): WeaponAnimation {
  const rig = createAuthoredRig(model, {
    aliases: ALIASES,
    manifest: manifest.clips,
    // STEP scale is the sole visibility source; never join shared mag hide/drop paths.
    scaled: ['shell_insert'],
  });
  const animation = {
    ...rig,
    fire(): void {}, // Reactive recoil and the gameplay Pump clip own discharge.

    update(_dt: number, clipName: string | null, clipTime: number): void {
      const gesture = clipName ? ALIASES[clipName] : undefined;
      this._sample(gesture ?? 'Idle', gesture ? clipTime : 0);
      this.root.updateMatrixWorld(true);
    },
  };
  animation.reset();
  return animation;
}
