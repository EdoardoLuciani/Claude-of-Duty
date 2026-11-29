import type * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { MeshPhysicalNodeMaterial, Renderer } from 'three/webgpu';

import { loadWeaponGLTF } from './asset-loader.ts';
import { convertWeaponScene, type WeaponSceneMaterials } from './asset-material.ts';
import { MAGAZINE_ALIASES } from './authored-actions.ts';
import { authoredModel, rebaseNativeWeapon } from './authored-model.ts';
import { buildManifestClips, type Clip } from './clips.ts';
import type { WeaponId } from './defs.ts';
import type { HandPoseData } from './hands.ts';

type Grip = { grip: HandPoseData };

/** One weapon's authored asset and the gameplay data the asset does not carry. */
export interface AuthoredWeaponSpec<Id extends WeaponId> {
  id: Id;
  url: string;
  rig: string;
  /** Every manifest clip must exist in the GLB with its authored duration. */
  clips: Parameters<typeof buildManifestClips>[1] & { Fire?: { duration: number } };
  /** Gameplay gesture names for authored clips (default: the magazine reload set). */
  aliases?: Record<string, string>;
  /** Clip event builder (default keeps every authored beat). */
  build?: typeof buildManifestClips;
  hands: { sides: { left: Grip; right: Grip } };
  ejectDir: number[];
  shell: { caseLen: number; rimR: number };
  magSize: { len: number };
  /** Rebase a +X-forward source onto this runtime origin. */
  origin?: readonly number[];
  /** Recoil, not an authored clip, moves the weapon on each shot. */
  reactiveFire?: true;
  /** Shell FX class when it differs from the weapon class. */
  fxClass?: string;
  finishes?: (source: THREE.Material, material: MeshPhysicalNodeMaterial) => void;
}

/** Blender owns mechanisms and wrist/finger choreography; shared recoil, arm skin,
 * upper/forearm IK and the ammunition/event system remain in charge. */
export interface AuthoredWeapon<Id extends WeaponId> extends WeaponSceneMaterials {
  id: Id;
  scene: THREE.Group;
  root: THREE.Object3D;
  /** Weapon-frame `MOUNT_optic` at load (rest pose), like `nodes.sight`; null without a mount. */
  readonly opticMountRest: THREE.Matrix4 | null;
  animations: THREE.AnimationClip[];
  /** Gameplay gesture names for authored clips. */
  aliases: Readonly<Record<string, string>>;
  /** Gameplay clips with their authored durations and event beats. */
  clips(): Record<string, Clip>;
  nodes: { sight: [number, number, number]; ejectDir: number[] };
  shell: { caseLen: number; rimR: number };
  magSize: { len: number };
  handPoses: { left: HandPoseData; right: HandPoseData };
  reactiveFire: boolean;
  fxClass: string | null;
}

export function makeAuthoredWeapon<Id extends WeaponId>(
  gltf: GLTF,
  spec: AuthoredWeaponSpec<Id>
): AuthoredWeapon<Id> {
  if (spec.origin) rebaseNativeWeapon(gltf, spec.origin);
  const { root, opticMountRest, animations, point } = authoredModel(
    gltf,
    spec.rig,
    Object.keys(spec.clips),
    spec.clips
  );
  const converted = convertWeaponScene(gltf.scene, spec.finishes);
  for (const texture of converted.textures) texture.anisotropy = 8;
  const { aliases = MAGAZINE_ALIASES, build = buildManifestClips } = spec;
  return {
    id: spec.id,
    scene: gltf.scene,
    root,
    opticMountRest,
    animations,
    aliases,
    clips: (): Record<string, Clip> => build(aliases, spec.clips),
    nodes: { sight: point('SOCKET_sight'), ejectDir: spec.ejectDir },
    shell: spec.shell,
    magSize: spec.magSize,
    handPoses: { left: spec.hands.sides.left.grip, right: spec.hands.sides.right.grip },
    reactiveFire: spec.reactiveFire ?? false,
    fxClass: spec.fxClass ?? null,
    ...converted,
  };
}

export async function loadAuthoredWeapon<Id extends WeaponId>(
  renderer: Pick<Renderer, 'hasFeature'>,
  spec: AuthoredWeaponSpec<Id>
): Promise<AuthoredWeapon<Id>> {
  return makeAuthoredWeapon(await loadWeaponGLTF(renderer, spec.url), spec);
}
