import * as THREE from 'three';
import type { Renderer } from 'three/webgpu';

import { sampleAuthoredFire, MAGAZINE_ALIASES } from './authored-actions.ts';
import { createAuthoredRig } from './authored-rig.ts';
import {
  loadAuthoredWeapon,
  type AuthoredWeapon,
  type AuthoredWeaponSpec,
} from './authored-weapon.ts';
import handReference from './authored/m4a1-block-ii/hand-reference.json' with { type: 'json' };
import manifest from './authored/m4a1-block-ii/manifest.json' with { type: 'json' };
import { configureM4Finishes } from './m4-finishes.ts';
import type { WeaponAnimation } from './runtime-types.ts';

const M4: AuthoredWeaponSpec<'rifle'> = {
  id: 'rifle',
  url: 'models/weapons/m4a1-block-ii.runtime.glb',
  rig: 'M4_RIG',
  required: ['Idle', 'Fire', 'Last_Shot', ...Object.values(MAGAZINE_ALIASES)],
  clips: manifest.clips,
  hands: handReference,
  ejectDir: [0.86, 0.44, 0.26],
  shell: { caseLen: 0.0447, rimR: 0.00478 },
  magSize: { len: 0.16 },
  reactiveFire: true,
  finishes: (_source, material): void => configureM4Finishes(material),
};

export function loadM4(renderer: Pick<Renderer, 'hasFeature'>): Promise<AuthoredWeapon<'rifle'>> {
  return loadAuthoredWeapon(renderer, M4);
}

export function createM4Animation(model: AuthoredWeapon<'rifle'>): WeaponAnimation {
  const rig = createAuthoredRig(model, {
    aliases: MAGAZINE_ALIASES,
    manifest: manifest.clips,
    scaled: ['magazine', 'magazine_spare'],
  });
  const { node } = rig;
  const bolt = node('bolt');
  const boltRest = bolt.position.clone();
  const boltHead = node('bolt_head');
  const unlockedHead = boltHead.quaternion
    .clone()
    .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 8));
  const cover = node('dust_cover');
  const openCover = cover.quaternion
    .clone()
    .multiply(
      new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(0, 0, 1),
        THREE.MathUtils.degToRad(-115)
      )
    );
  const spare = node('magazine_spare');
  const magazineRound = node('magazine_round');
  const spareRound = node('magazine_spare_round');
  // The editable scene previews ejection. Runtime keeps the existing single
  // physical casing at its original scheduled event, never a duplicate mesh.
  node('spent_case').visible = false;
  let wasOpen: boolean | undefined;
  let coverOpen = false;
  const animation = {
    ...rig,
    magazineBody: node('magazine_mesh'),

    fire(): void {
      wasOpen = coverOpen;
      coverOpen = true;
      this.fireTime = 0;
    },

    update(
      dt: number,
      clipName: string,
      clipTime: number,
      empty: boolean,
      magazineLoaded = !empty
    ): void {
      const gesture = sampleAuthoredFire(this, manifest.clips, dt, clipName, clipTime, empty);
      if (empty && gesture !== 'Reload_Empty' && this.fireTime >= 0.0465) {
        bolt.position.copy(boltRest);
        bolt.position.z += 0.062;
        boltHead.quaternion.copy(unlockedHead);
      }
      // The cover opens on the first shot and stays open; it must not snap shut
      // every automatic cycle, inspect or weapon switch.
      if (coverOpen && (gesture || wasOpen || this.fireTime >= 0.018))
        cover.quaternion.copy(openCover);
      magazineRound.visible = magazineLoaded;
      spareRound.visible = spare.visible;
      this.root.updateMatrixWorld(true);
    },
  };
  animation.reset();
  return animation;
}
