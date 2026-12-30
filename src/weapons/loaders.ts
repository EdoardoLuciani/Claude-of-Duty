import type { Renderer } from 'three/webgpu';

import { loadGLTF } from '../core/gltf-loader.ts';
import { requiredNode } from './authored-model.ts';
import {
  type AuthoredWeapon,
  type AuthoredWeaponSpec,
  makeAuthoredWeapon,
} from './authored-weapon.ts';
import { AX338 } from './ax338.ts';
import { WEAPON_DEFS } from './defs.ts';
import type { WeaponId } from './defs.ts';
import { EVOLYS } from './evolys.ts';
import { M4 } from './m4.ts';
import { M590 } from './m590.ts';
import { MCX } from './mcx.ts';
import { MPX } from './mpx.ts';
import { P320 } from './p320.ts';
import type { WeaponAnimation } from './runtime-types.ts';

const SPECS: Record<WeaponId, AuthoredWeaponSpec> = {
  rifle: M4,
  mcx: MCX,
  pistol: P320,
  lmg: EVOLYS,
  smg: MPX,
  sniper: AX338,
  shotgun: M590,
};

export const WEAPON_URLS = Object.values(SPECS).map((spec): string => spec.url);

/** Gameplay and preview mount the same required authored assets. */
export async function loadWeapon(
  id: WeaponId,
  renderer: Pick<Renderer, 'hasFeature'>
): Promise<AuthoredWeapon> {
  const spec = SPECS[id];
  const model = makeAuthoredWeapon(await loadGLTF(renderer, spec.url), id, spec);
  const { fits } = WEAPON_DEFS[id];
  for (const slot of Object.keys(fits ?? {})) requiredNode(model.root, `MOUNT_${slot}`);
  return model;
}

/** The same authored rest pose and mechanism visibility for gameplay and inspection. */
export function createWeaponAnimation(model: AuthoredWeapon): WeaponAnimation {
  const animation = SPECS[model.id].createAnimation(model);
  animation.reset();
  return animation;
}
