import * as THREE from 'three';
import { clone } from 'three/examples/jsm/utils/SkeletonUtils.js';

import { isGroup, isSkinnedMesh } from '../core/three-guards.ts';
import type { AttachmentConfig } from './attachment-rules.ts';
import {
  type AttachmentAssets,
  mountAttachments,
  releaseAttachmentMounts,
  releaseClonedMounts,
  releaseInstance,
} from './attachments.ts';
import { createWeaponAnimation } from './authored-animation.ts';
import type { WeaponEntry } from './runtime-types.ts';

/** Independent transforms, skeletons and mixers; geometry and maps are the weapon's. */
export function createWeaponInspection(
  entry: WeaponEntry,
  config: AttachmentConfig,
  assets: AttachmentAssets
): {
  scene: THREE.Group;
  dispose(): void;
} {
  const cloned: unknown = clone(entry.model.scene);
  if (!isGroup(cloned)) throw new Error('[weapons] inspection scene missing');
  const scene = cloned;
  const root = scene.getObjectByName(entry.model.root.name);
  if (!root) throw new Error('[weapons] inspection rig missing');
  const model = {
    ...entry.model,
    scene,
    root,
  };
  // The gameplay scene may contain mounted instances; replace the cloned mounts.
  releaseClonedMounts(root);
  const mounted = mountAttachments(model, config, assets);
  const animation = createWeaponAnimation(model);
  animation.update(0, null, 0, false, true, entry.def.magSize);
  scene.updateMatrixWorld(true);
  return {
    scene,
    dispose(): void {
      releaseAttachmentMounts(mounted);
      scene.traverse((object): void => {
        if (isSkinnedMesh(object)) object.skeleton.dispose(); // Cloned with the scene.
      });
      releaseInstance(scene);
    },
  };
}
