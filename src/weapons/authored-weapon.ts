import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { MeshPhysicalNodeMaterial, Renderer } from 'three/webgpu';

import { loadWeaponGLTF } from './asset-loader.ts';
import { convertWeaponScene } from './asset-material.ts';
import { authoredModel, rebaseNativeWeapon, type AuthoredModelData } from './authored-model.ts';
import type { WeaponId } from './defs.ts';
import type { HandPoseData } from './hands.ts';

type Grip = { grip: HandPoseData };

/** One weapon's authored asset and the gameplay data the asset does not carry. */
export interface AuthoredWeaponSpec<Id extends WeaponId> {
  id: Id;
  url: string;
  rig: string;
  required: readonly string[];
  clips: Parameters<typeof authoredModel>[3];
  hands: { sides: { left: Grip; right: Grip } };
  ejectDir: number[];
  shell: { caseLen: number; rimR: number };
  magSize: { len: number };
  /** Rebase a +X-forward source onto this runtime origin. */
  origin?: readonly number[];
  /** Recoil, not an authored clip, moves the weapon on each shot. */
  reactiveFire?: true;
  fxClass?: string;
  finishes?: (source: THREE.Material, material: MeshPhysicalNodeMaterial) => void;
}

/** Blender owns mechanisms and wrist/finger choreography; shared recoil, arm skin,
 * upper/forearm IK and the ammunition/event system remain in charge. */
export type AuthoredWeapon<Id extends WeaponId> = AuthoredModelData<Id> & {
  handPoses: { left: HandPoseData; right: HandPoseData };
  reactiveFire: boolean;
  /** Shell FX class when it differs from the weapon class. */
  fxClass: string | null;
};

export function makeAuthoredWeapon<Id extends WeaponId>(
  gltf: GLTF,
  spec: AuthoredWeaponSpec<Id>
): AuthoredWeapon<Id> {
  if (spec.origin) rebaseNativeWeapon(gltf, spec.origin);
  const { root, opticMountRest, animations, point } = authoredModel(
    gltf,
    spec.rig,
    spec.required,
    spec.clips
  );
  const converted = convertWeaponScene(gltf.scene, (source, material): void => {
    spec.finishes?.(source, material);
    for (const value of Object.values(material as object)) {
      if (value instanceof THREE.Texture) value.anisotropy = 8;
    }
  });
  return {
    id: spec.id,
    scene: gltf.scene,
    root,
    opticMountRest,
    animations,
    handPoses: { left: spec.hands.sides.left.grip, right: spec.hands.sides.right.grip },
    reactiveFire: spec.reactiveFire ?? false,
    fxClass: spec.fxClass ?? null,
    nodes: { sight: point('SOCKET_sight'), ejectDir: spec.ejectDir },
    shell: spec.shell,
    magSize: spec.magSize,
    ...converted,
  };
}

export async function loadAuthoredWeapon<Id extends WeaponId>(
  renderer: Pick<Renderer, 'hasFeature'>,
  spec: AuthoredWeaponSpec<Id>
): Promise<AuthoredWeapon<Id>> {
  return makeAuthoredWeapon(await loadWeaponGLTF(renderer, spec.url), spec);
}
