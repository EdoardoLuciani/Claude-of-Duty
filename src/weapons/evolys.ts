import type * as THREE from 'three';
import type { Renderer } from 'three/webgpu';

import { hasOwn } from '../core/guards.ts';
import { sampleAuthoredFire, MAGAZINE_ALIASES } from './authored-actions.ts';
import { createAuthoredRig } from './authored-rig.ts';
import {
  loadAuthoredWeapon,
  type AuthoredWeapon,
  type AuthoredWeaponSpec,
} from './authored-weapon.ts';
import handReference from './authored/fn-evolys-762/hand-reference.json' with { type: 'json' };
import manifest from './authored/fn-evolys-762/manifest.json' with { type: 'json' };
import type { WeaponAnimation } from './runtime-types.ts';

const EVOLYS: AuthoredWeaponSpec<'lmg'> = {
  id: 'lmg',
  url: 'models/weapons/fn-evolys-762.runtime.glb',
  rig: 'EVOLYS_RIG',
  required: ['Idle', 'Fire', 'Last_Shot', ...Object.values(MAGAZINE_ALIASES)],
  clips: manifest.clips,
  hands: handReference,
  ejectDir: [0.86, 0.44, 0.26],
  shell: { caseLen: 0.051, rimR: 0.005975 },
  magSize: { len: 0.125 },
  reactiveFire: true,
};

export function loadEvolys(renderer: Pick<Renderer, 'hasFeature'>): Promise<AuthoredWeapon<'lmg'>> {
  return loadAuthoredWeapon(renderer, EVOLYS);
}

/** Native Blender mechanism/belt/hand tracks, under shared ADS/sway/recoil.
 * Only ammunition-tail visibility is runtime-driven. No per-shot belt objects,
 * new textures, duplicate cases, frame allocations or second animation rig. */
export function createEvolysAnimation(model: AuthoredWeapon<'lmg'>): WeaponAnimation {
  const rig = createAuthoredRig(model, {
    aliases: MAGAZINE_ALIASES,
    manifest: manifest.clips,
    scaled: ['pouch', 'pouch_spare'],
  });
  const { node } = rig;
  node('feed_cover');
  node('bolt');
  node('charging_handle');
  const belt = node('belt_mesh');
  const bones = Array.from({ length: manifest.belt.rounds }, (_, i): THREE.Object3D =>
    node(`belt_${i}`)
  );
  let lastRounds = 100;
  const animation = {
    ...rig,
    reset(): void {
      this.fireTime = Infinity;
      this._sample('Idle', 0);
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
      const info = gesture && hasOwn(manifest.clips, gesture) ? manifest.clips[gesture] : undefined;
      const clearTime =
        info && 'beltClearTime' in info && typeof info.beltClearTime === 'number'
          ? info.beltClearTime
          : undefined;
      const insertTime =
        info && 'beltInsertTime' in info && typeof info.beltInsertTime === 'number'
          ? info.beltInsertTime
          : undefined;
      const loaded =
        !clearTime || clipTime < clearTime || (insertTime !== undefined && clipTime >= insertTime);
      this._beltVisibility(remainingRounds, firing, loaded);
      this.root.updateMatrixWorld(true);
    },
  };
  animation.reset();
  return animation;
}
