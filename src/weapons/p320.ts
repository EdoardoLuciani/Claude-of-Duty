import * as THREE from 'three';
import type { Renderer } from 'three/webgpu';

import { isSkinnedMesh } from '../core/three-guards.ts';
import { sampleAuthoredFire, MAGAZINE_ALIASES } from './authored-actions.ts';
import { createAuthoredRig } from './authored-rig.ts';
import {
  loadAuthoredWeapon,
  type AuthoredWeapon,
  type AuthoredWeaponSpec,
} from './authored-weapon.ts';
import handReference from './authored/p320-full-size/hand-reference.json' with { type: 'json' };
import manifest from './authored/p320-full-size/manifest.json' with { type: 'json' };
import { buildMagazineClips } from './clips.ts';
import type { WeaponAnimation } from './runtime-types.ts';

const EJECT_DELAY = 2 / 60;
const P320: AuthoredWeaponSpec<'pistol'> = {
  id: 'pistol',
  url: 'models/weapons/p320-full-size.runtime.glb',
  rig: 'P320_RIG',
  required: ['Idle', 'Fire', 'Last_Shot', ...Object.values(MAGAZINE_ALIASES)],
  clips: manifest.clips,
  hands: handReference,
  ejectDir: [0.82, 0.52, 0.24],
  shell: { caseLen: 0.0192, rimR: 0.00478 },
  magSize: { len: 0.09 },
};

export function loadP320(
  renderer: Pick<Renderer, 'hasFeature'>,
  url = P320.url
): Promise<AuthoredWeapon<'pistol'>> {
  return loadAuthoredWeapon(renderer, { ...P320, url });
}

/** Samples the actual Blender curves, including fingers. Upper/forearm IK is
 * the only runtime solve; wrists and finger contact are not reconstructed. */
export function createP320Animation(model: AuthoredWeapon<'pistol'>): WeaponAnimation {
  const rig = createAuthoredRig(model, {
    aliases: MAGAZINE_ALIASES,
    manifest: manifest.clips,
    build: buildMagazineClips,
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
      // Persist lockback during idle/inspect/draw too, not just the fire clip.
      // Reload_Empty already owns its opening and timed slide-release motion.
      if (empty && gesture !== 'Reload_Empty' && this.fireTime >= EJECT_DELAY) {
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
      this.root.updateMatrixWorld(true);
    },
  };
  animation.reset();
  return animation;
}
