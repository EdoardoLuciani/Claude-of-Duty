import type { Renderer } from 'three/webgpu';

import { loadWeaponGLTF } from './asset-loader.ts';
import { requiredNode } from './authored-model.ts';
import { makeAuthoredWeapon, type AuthoredWeaponSpec } from './authored-weapon.ts';
import { AX338 } from './ax338.ts';
import { isWeaponId, WEAPON_DEFS } from './defs.ts';
import type { WeaponId } from './defs.ts';
import { EVOLYS } from './evolys.ts';
import { M4 } from './m4.ts';
import { M590 } from './m590.ts';
import { MCX } from './mcx.ts';
import { MPX } from './mpx.ts';
import { P320 } from './p320.ts';
import type { WeaponModelRecord } from './runtime-types.ts';

const SPECS: { [K in WeaponId]: AuthoredWeaponSpec<K> } = {
  rifle: M4,
  mcx: MCX,
  pistol: P320,
  lmg: EVOLYS,
  smg: MPX,
  sniper: AX338,
  shotgun: M590,
};

export const WEAPON_URLS = Object.values(SPECS).map((spec): string => spec.url);

/** Whether the viewmodel springs the gun on each shot; baked kicks ignore push and settle. */
export const reactiveFire = (id: WeaponId): boolean => SPECS[id].reactiveFire ?? false;

/** Gameplay and preview mount the same required authored assets. */
export async function loadWeapon(
  id: string,
  renderer: Pick<Renderer, 'hasFeature'>
): Promise<WeaponModelRecord> {
  if (!isWeaponId(id)) throw new Error(`[weapons] unknown weapon ${id}`);
  const spec = SPECS[id];
  const model = makeAuthoredWeapon(await loadWeaponGLTF(renderer, spec.url), spec);
  // Fail this weapon's load, not the batch it is mounted with.
  requiredNode(model.root, 'SOCKET_muzzle');
  requiredNode(model.root, 'SOCKET_ejection');
  const { fits } = WEAPON_DEFS[id];
  for (const slot of Object.keys(fits ?? {})) requiredNode(model.root, `MOUNT_${slot}`);
  return model;
}
