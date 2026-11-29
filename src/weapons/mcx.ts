import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { Renderer } from 'three/webgpu';

import { MAGAZINE_ALIASES } from './authored-actions.ts';
import { createAuthoredRig } from './authored-rig.ts';
import {
  loadAuthoredWeapon,
  makeAuthoredWeapon,
  type AuthoredWeapon,
  type AuthoredWeaponSpec,
} from './authored-weapon.ts';
import handReference from './authored/mcx-virtus/hand-reference.json' with { type: 'json' };
import manifest from './authored/mcx-virtus/manifest.json' with { type: 'json' };
import { buildMagazineClips } from './clips.ts';
import type { WeaponDef } from './defs.ts';
import { configureMCXFinishes } from './mcx-finishes.ts';
import type { WeaponAnimation } from './runtime-types.ts';

const SHOT_START = 2 / 60;
const EJECT_DELAY = 4 / 60 - SHOT_START;
const MCX: AuthoredWeaponSpec<'mcx'> = {
  id: 'mcx',
  url: 'models/weapons/mcx-virtus.runtime.glb',
  rig: 'MCX_RIG',
  required: ['Idle', 'Fire', ...Object.values(MAGAZINE_ALIASES)],
  clips: manifest.clips,
  hands: handReference,
  ejectDir: [1, 0.35, 0.35],
  shell: { caseLen: 0.0348, rimR: 0.0048 },
  magSize: { len: 0.18 },
  // Source +X forward; the game origin is the shooting-hand web, not the chamber.
  origin: manifest.runtime_origin,
  finishes: (source, material): void => {
    if (source.name === 'MCX | opaque finishes') configureMCXFinishes(material);
  },
};

export function makeMCXModel(gltf: GLTF): AuthoredWeapon<'mcx'> {
  return makeAuthoredWeapon(gltf, MCX);
}

export function loadMCX(renderer: Pick<Renderer, 'hasFeature'>): Promise<AuthoredWeapon<'mcx'>> {
  return loadAuthoredWeapon(renderer, MCX);
}

/** Native Blender wrists/fingers and mechanisms under shared movement/ADS/arm IK. */
export function createMCXAnimation(model: AuthoredWeapon<'mcx'>, def: WeaponDef): WeaponAnimation {
  const rig = createAuthoredRig(model, {
    aliases: MAGAZINE_ALIASES,
    manifest: manifest.clips,
    build: buildMagazineClips,
    scaled: ['magazine', 'magazine_spare'],
  });
  const bolt = rig.node('bolt');
  const boltBone = rig.node('MECH_bolt');
  const speed = def.fireAnimationSpeed;
  if (speed === undefined) throw new Error('MCX: missing authored fire animation speed');
  // Runtime FX owns independent casings; the source showcase casing stays hidden.
  rig.node('spent_case').visible = false;
  const animation = {
    ...rig,
    // Fire is sampled at `speed`, so the authored ejection beat arrives sooner.
    ejectDelay: EJECT_DELAY / speed,
    _sample(name: string, time: number): void {
      rig._sample.call(this, name, Math.fround(time));
    },
    fire(): void {
      this.fireTime = SHOT_START;
    },
    reset(): void {
      this.fireTime = Infinity;
      this._sample('Idle', 0);
      bolt.position.z = 0;
      boltBone.position.z = 0;
    },
    update(dt: number, clipName: string | null, clipTime: number, empty: boolean): void {
      this.fireTime += dt * speed;
      const gesture = clipName === null ? undefined : MAGAZINE_ALIASES[clipName];
      if (gesture) this._sample(gesture, clipTime);
      else if (this.fireTime < manifest.clips.Fire.duration) this._sample('Fire', this.fireTime);
      else this._sample('Idle', 0);
      // Source -X lockback is game +Z after rebasing.
      if (empty && !gesture && this.fireTime >= 7 / 60) {
        bolt.position.z = 0.068;
        boltBone.position.z = bolt.position.z;
      }
      this.root.updateMatrixWorld(true);
    },
  };
  animation.reset();
  return animation;
}
