import * as THREE from 'three';

import { disposeMaterials } from '../core/dispose-materials.ts';
import { isSkinnedMesh } from '../core/three-guards.ts';
import {
  createAuthoredActions,
  disposeAuthoredMixer,
  sampleAuthoredAction,
} from './authored-actions.ts';
import {
  applyAuthoredHands,
  authoredHandTarget,
  discoverAuthoredHands,
  type AuthoredHand,
  type HandRig,
  type HandSide,
} from './authored-hands.ts';
import { requiredNode } from './authored-model.ts';
import { buildManifestClips, type Clip } from './clips.ts';
import type { WeaponModelRecord } from './runtime-types.ts';

type RigModel = Pick<WeaponModelRecord, 'root' | 'animations' | 'materials' | 'textures'>;
export interface AuthoredRig {
  model: RigModel;
  root: THREE.Object3D;
  mixer: THREE.AnimationMixer;
  actions: Record<string, THREE.AnimationAction>;
  hands: Record<HandSide, AuthoredHand>;
  poseQ: THREE.Quaternion;
  name: string | null;
  time: number;
  fireTime: number;
  node: (name: string) => THREE.Object3D;
  clips(): Record<string, Clip>;
  _sample(name: string, time: number): void;
  fire(): void;
  reset(): void;
  dispose(): void;
  handTarget(side: HandSide, position: THREE.Vector3, quaternion: THREE.Quaternion): void;
  applyHands(left: HandRig, right: HandRig): void;
}

function sampleAuthoredPose(state: AuthoredRig, name: string, time: number): void {
  sampleAuthoredAction(state, name, time);
  state.root.updateMatrix();
  state.poseQ.copy(state.root.quaternion);
}

interface RigOptions {
  /** Gameplay clip names for authored actions, with their durations and event beats. */
  aliases?: Record<string, string>;
  manifest?: Parameters<typeof buildManifestClips>[1];
  build?: typeof buildManifestClips;
  /** Parts whose authored scale hides them (magazines, pouches, inserted shells). */
  scaled?: readonly string[];
}

/** Shared native mixer and hands; weapon-local functions own mechanisms and visibility.
 * Spread into the final adapter before use: its receiver owns the mutable clocks.
 * Keep receiver methods (not arrows); reset must dispatch the adapter's _sample override,
 * and an override may still call `rig._sample.call(this, ...)`.
 */
export function createAuthoredRig(
  model: RigModel,
  { aliases = {}, manifest = {}, build = buildManifestClips, scaled = [] }: RigOptions = {}
): AuthoredRig {
  const root = model.root;
  const mixer = new THREE.AnimationMixer(root);
  const node = (name: string): THREE.Object3D => requiredNode(root, name);
  const hidden = scaled.map(node);
  return {
    model,
    root,
    mixer,
    actions: createAuthoredActions(mixer, model.animations),
    hands: discoverAuthoredHands(node),
    poseQ: new THREE.Quaternion(),
    name: null,
    time: 0,
    fireTime: Infinity,
    node,
    clips: (): Record<string, Clip> => build(aliases, manifest),
    _sample(name: string, time: number): void {
      sampleAuthoredPose(this, name, time);
      for (const part of hidden) part.visible = part.scale.x > 0.5;
    },
    fire(): void {
      this.fireTime = 0;
    },
    reset(): void {
      this.fireTime = Infinity;
      this._sample('Idle', 0);
    },
    handTarget: authoredHandTarget,
    applyHands: applyAuthoredHands,
    dispose(): void {
      disposeAuthoredMixer(this);
      const skeletons = new Set<THREE.Skeleton>();
      root.traverse((object): void => {
        if (isSkinnedMesh(object)) skeletons.add(object.skeleton);
      });
      for (const skeleton of skeletons) skeleton.dispose();
      disposeMaterials(model);
    },
  };
}
