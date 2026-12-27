import type * as THREE from 'three';

import { hasOwn } from '../core/guards.ts';
import { sampleAuthoredFire } from './authored-actions.ts';
import { createAuthoredRig } from './authored-rig.ts';
import { type AuthoredWeapon, type AuthoredWeaponSpec } from './authored-weapon.ts';
import handReference from './authored/fn-evolys-762/hand-reference.json' with { type: 'json' };
import manifest from './authored/fn-evolys-762/manifest.json' with { type: 'json' };
import type { WeaponAnimation } from './runtime-types.ts';

/** The spent belt leaves with its pouch at the clear beat; the fresh one arrives full with the
 * next pouch at the insert beat, and follows the ammunition count once that pouch is seated. */
const BELT_RELOADS = {
  Reload_Tactical: manifest.clips.Reload_Tactical,
  Reload_Empty: manifest.clips.Reload_Empty,
};

export const EVOLYS: AuthoredWeaponSpec<'lmg'> = {
  id: 'lmg',
  url: 'models/weapons/fn-evolys-762.runtime.glb',
  rig: 'EVOLYS_RIG',
  clips: manifest.clips,
  hands: handReference,
  ejectDir: [0.86, 0.44, 0.26],
  shell: { caseLen: 0.051, rimR: 0.005975 },
  magSize: { len: 0.125 },
};

/** Native Blender mechanism/belt/hand tracks, under shared ADS/sway/recoil.
 * Only ammunition-tail visibility is runtime-driven. No per-shot belt objects,
 * new textures, duplicate cases, frame allocations or second animation rig. */
export function createEvolysAnimation(model: AuthoredWeapon<'lmg'>): WeaponAnimation {
  const rig = createAuthoredRig(model, {
    scaled: ['pouch', 'pouch_spare'],
  });
  const { node } = rig;
  const belt = node('belt_mesh');
  const bones = Array.from({ length: manifest.belt.rounds }, (_, i): THREE.Object3D =>
    node(`belt_${i}`)
  );
  let lastRounds = 100;
  const animation = {
    ...rig,
    reset(): void {
      rig.reset.call(this);
      this._beltVisibility(lastRounds, false);
    },

    _beltVisibility(rounds: number, departing: boolean, loaded = true): void {
      const count = Math.min(bones.length, Math.max(0, rounds) + (departing ? 1 : 0));
      for (let i = 0; i < bones.length; i++) {
        // Explicitly restore scales: mixer caches constant native values and
        // cannot see our ammunition masks from the preceding frame.
        bones[i].scale.setScalar(loaded && i < count ? 1 : 0);
      }
      belt.visible = loaded && count > 0;
    },

    update(
      dt: number,
      clipName: string,
      clipTime: number,
      empty: boolean,
      magazineLoaded = !empty,
      remainingRounds = magazineLoaded ? 100 : 0
    ): void {
      lastRounds = remainingRounds;
      const gesture = sampleAuthoredFire(this, manifest.clips, dt, clipName, clipTime, empty);
      const firing = !gesture && this.fireTime < manifest.clips.Fire.duration;
      const belt = gesture && hasOwn(BELT_RELOADS, gesture) ? BELT_RELOADS[gesture] : undefined;
      const loaded = !belt || clipTime < belt.beltClearTime || clipTime >= belt.beltInsertTime;
      const fresh = belt && clipTime >= belt.beltInsertTime && clipTime < belt.beltSeatedTime;
      this._beltVisibility(fresh ? bones.length : remainingRounds, firing, loaded);
    },
  };
  return animation;
}
