import * as THREE from 'three';

import { isSkinnedMesh } from '../core/three-guards.ts';
import { SCENE_LUX } from '../sky/atmosphere.ts';
import { lockedBack, sampleAuthoredFire } from './authored-actions.ts';
import { createAuthoredRig } from './authored-rig.ts';
import { type AuthoredWeapon, type AuthoredWeaponSpec } from './authored-weapon.ts';
import handReference from './authored/p320-full-size/hand-reference.json' with { type: 'json' };
import manifest from './authored/p320-full-size/manifest.json' with { type: 'json' };
import { buildMagazineClips } from './clips.ts';
import type { WeaponAnimation } from './runtime-types.ts';

const EJECT_DELAY = 2 / 60;
export const P320: AuthoredWeaponSpec<'pistol'> = {
  id: 'pistol',
  url: 'models/weapons/p320-full-size.runtime.glb',
  rig: 'P320_RIG',
  clips: manifest.clips,
  build: buildMagazineClips,
  hands: handReference,
  ejectDir: [0.82, 0.52, 0.24],
  shell: { caseLen: 0.0192, rimR: 0.00478 },
  magSize: { len: 0.09 },
  finishes: (_source, material): void => {
    // Only the tritium insets emit. The map's phosphor color has Y ≈ .757;
    // scale to ~.9 cd/m² using measured radioluminescent signage as a proxy.
    material.emissiveIntensity = 1.19 / SCENE_LUX;
  },
};

/** Samples the actual Blender curves, including fingers. Upper/forearm IK is
 * the only runtime solve; wrists and finger contact are not reconstructed. */
export function createP320Animation(model: AuthoredWeapon<'pistol'>): WeaponAnimation {
  const rig = createAuthoredRig(model, {
    scaled: ['magazine', 'magazine_spare'],
  });
  const { node } = rig;
  const slide = node('slide');
  const barrel = node('barrel');
  const slideRest = slide.position.clone();
  const barrelRest = barrel.position.clone();
  const magazineRound = node('magazine_round');
  if (!isSkinnedMesh(node('P320_surface'))) throw new Error('P320: missing mechanical skin');
  const magazineRoundAuthoredScale = new THREE.Vector3();
  let magazineRoundScaleOverridden = false;
  const animation = {
    ...rig,
    ejectDelay: EJECT_DELAY,

    _sample(name: string, time: number): void {
      // PropertyMixer skips unchanged constant channels. Undo our visibility
      // override before sampling so authored hidden/visible scales stay authoritative.
      if (magazineRoundScaleOverridden) {
        magazineRound.scale.copy(magazineRoundAuthoredScale);
        magazineRoundScaleOverridden = false;
      }
      rig._sample.call(this, name, time);
    },

    update(
      dt: number,
      clipName: string,
      clipTime: number,
      empty: boolean,
      magazineLoaded = !empty
    ): void {
      const gesture = sampleAuthoredFire(this, manifest.clips, dt, clipName, clipTime, empty);
      if (lockedBack(this, gesture, empty, EJECT_DELAY)) {
        slide.position.copy(slideRest);
        slide.position.z += 0.027;
        barrel.position.copy(barrelRest);
        barrel.position.z += 0.004;
        barrel.rotation.x = THREE.MathUtils.degToRad(3.5);
      }
      magazineRound.visible = magazineLoaded;
      // Bone visibility does not hide its weighted vertices. Preserve the native
      // scale before collapsing the cartridge, then restore it in _sample().
      if (!magazineLoaded) {
        magazineRoundAuthoredScale.copy(magazineRound.scale);
        magazineRound.scale.setScalar(0);
        magazineRoundScaleOverridden = true;
      }
    },
  };
  return animation;
}
