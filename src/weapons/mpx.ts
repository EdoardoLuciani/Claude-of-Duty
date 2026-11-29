import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { Renderer } from 'three/webgpu';

import { sampleAuthoredFire, MAGAZINE_ALIASES } from './authored-actions.ts';
import { createAuthoredRig } from './authored-rig.ts';
import {
  loadAuthoredWeapon,
  makeAuthoredWeapon,
  type AuthoredWeapon,
  type AuthoredWeaponSpec,
} from './authored-weapon.ts';
import handReference from './authored/sig-mpx/hand-reference.json' with { type: 'json' };
import manifest from './authored/sig-mpx/manifest.json' with { type: 'json' };
import type { WeaponAnimation } from './runtime-types.ts';

const EJECT_DELAY = 0.025;
const MPX: AuthoredWeaponSpec<'smg'> = {
  id: 'smg',
  url: 'models/weapons/mpx.runtime.glb',
  rig: 'MPX_RIG',
  required: ['Idle', 'Fire', 'Last_Shot', ...Object.values(MAGAZINE_ALIASES)],
  clips: manifest.clips,
  hands: handReference,
  ejectDir: [0.82, 0.52, 0.24],
  shell: { caseLen: 0.0192, rimR: 0.00478 },
  magSize: { len: 0.192 },
  // Source remains +X-forward for reproducible photo/DCC review.
  origin: [0, 0, 0],
  reactiveFire: true,
};

export function makeMPXModel(gltf: GLTF): AuthoredWeapon<'smg'> {
  return makeAuthoredWeapon(gltf, MPX);
}

export function loadMPX(renderer: Pick<Renderer, 'hasFeature'>): Promise<AuthoredWeapon<'smg'>> {
  return loadAuthoredWeapon(renderer, MPX);
}

export function createMPXAnimation(model: AuthoredWeapon<'smg'>): WeaponAnimation {
  const rig = createAuthoredRig(model, {
    aliases: MAGAZINE_ALIASES,
    manifest: manifest.clips,
    scaled: ['magazine', 'magazine_spare'],
  });
  const bolt = rig.node('bolt');
  const rounds = rig.node('magazine_rounds');
  // Inspection may clone a live reload/lockback pose, not the authored rest pose.
  const boltRest = new THREE.Vector3();

  const animation = {
    ...rig,
    magazineBody: rig.node('magazine_mesh'),
    ejectDelay: EJECT_DELAY,

    reset(): void {
      this.fireTime = Infinity;
      this._sample('Idle', 0);
      // Mixer caches cannot observe our out-of-band lockback override.
      bolt.position.copy(boltRest);
      this.root.updateMatrixWorld(true);
    },

    update(
      dt: number,
      clipName: string,
      clipTime: number,
      empty: boolean,
      magazineLoaded = !empty
    ): void {
      const gesture = sampleAuthoredFire(this, manifest.clips, dt, clipName, clipTime, empty);
      // Lockback survives idle/inspect/draw/switch; empty reload owns release.
      if (empty && gesture !== 'Reload_Empty' && this.fireTime >= EJECT_DELAY) {
        bolt.position.copy(boltRest);
        bolt.position.z += 0.038;
      }
      rounds.visible = magazineLoaded && rounds.scale.x > 0.5;
      this.root.updateMatrixWorld(true);
    },
  };
  animation._sample('Idle', 0);
  boltRest.copy(bolt.position);
  animation.reset();
  return animation;
}
