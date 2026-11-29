import type { Renderer } from 'three/webgpu';

import { sampleAuthoredAction, sampleAuthoredFire, MAGAZINE_ALIASES } from './authored-actions.ts';
import { createAuthoredRig } from './authored-rig.ts';
import {
  loadAuthoredWeapon,
  type AuthoredWeapon,
  type AuthoredWeaponSpec,
} from './authored-weapon.ts';
import handReference from './authored/ax338/hand-reference.json' with { type: 'json' };
import manifest from './authored/ax338/manifest.json' with { type: 'json' };
import type { WeaponAnimation } from './runtime-types.ts';

const ALIASES = { ...MAGAZINE_ALIASES, cycle: 'Bolt_Cycle' };
const AX338: AuthoredWeaponSpec<'sniper'> = {
  id: 'sniper',
  url: 'models/weapons/ax338.runtime.glb',
  rig: 'AX338_RIG',
  required: ['Idle', 'Fire', 'Last_Shot', ...Object.values(ALIASES)],
  clips: manifest.clips,
  hands: handReference,
  ejectDir: [0.88, 0.4, 0.22],
  shell: { caseLen: 0.0697, rimR: 0.0074 },
  magSize: { len: manifest.dimensions.magazineHeight },
  reactiveFire: true,
};

export function loadAX338(
  renderer: Pick<Renderer, 'hasFeature'>
): Promise<AuthoredWeapon<'sniper'>> {
  return loadAuthoredWeapon(renderer, AX338);
}

export function createAX338Animation(model: AuthoredWeapon<'sniper'>): WeaponAnimation {
  const rig = createAuthoredRig(model, {
    aliases: ALIASES,
    manifest: manifest.clips,
  });
  const { node } = rig;
  const bolt = node('bolt');
  const magazine = node('magazine');
  const spare = node('magazine_spare');
  const magazineRound = node('magazine_round');
  const spareRound = node('magazine_spare_round');
  const rotationControls = [rig.root, bolt, node('trigger'), magazine, spare];
  for (const hand of Object.values(rig.hands)) {
    rotationControls.push(hand.wrist, ...hand.thumb);
    for (const finger of hand.fingers) rotationControls.push(finger.root, ...finger.joints);
  }

  const animation = {
    ...rig,
    magazineBody: node('magazine_mesh'),

    _sample(name: string, time: number): void {
      sampleAuthoredAction(this, name, time);
      // Integer-encoded animation components are normalized individually by glTF,
      // not as a quaternion. Restore unit rotations before matrices/hand contacts.
      for (const control of rotationControls) control.quaternion.normalize();
      this.root.updateMatrix();
      this.poseQ.copy(this.root.quaternion);
      magazine.visible = magazine.scale.x > 0.5;
      spare.visible = spare.scale.x > 0.5;
    },

    update(
      dt: number,
      clipName: string,
      clipTime: number,
      empty: boolean,
      magazineLoaded = !empty
    ): void {
      sampleAuthoredFire(this, manifest.clips, dt, clipName, clipTime, empty, ALIASES);
      magazineRound.visible = magazineLoaded;
      spareRound.visible = spare.visible;
      // On interruption every channel is sampled from the complete Idle action.
      // No persistent scale/bolt state or duplicate casing is introduced here.
      this.root.updateMatrixWorld(true);
    },
  };
  animation.reset();
  return animation;
}
