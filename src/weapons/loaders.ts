import type { Renderer } from 'three/webgpu';

import { requiredNode } from './authored-model.ts';
import {
  loadAuthoredWeapon,
  type AuthoredWeapon,
  type AuthoredWeaponSpec,
} from './authored-weapon.ts';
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

type Loader<K extends WeaponId> = (
  renderer: Pick<Renderer, 'hasFeature'>
) => Promise<AuthoredWeapon<K>>;

function loader<K extends WeaponId>(spec: AuthoredWeaponSpec<K>): Loader<K> {
  return (renderer): Promise<AuthoredWeapon<K>> => loadAuthoredWeapon(renderer, spec);
}

const LOADERS: { [K in WeaponId]: Loader<K> } = {
  rifle: loader(M4),
  mcx: loader(MCX),
  pistol: loader(P320),
  lmg: loader(EVOLYS),
  smg: loader(MPX),
  sniper: loader(AX338),
  shotgun: loader(M590),
};

/** Gameplay and preview mount the same required authored assets. */
export async function loadWeapon(
  id: string,
  renderer: Pick<Renderer, 'hasFeature'>
): Promise<WeaponModelRecord> {
  if (!isWeaponId(id)) throw new Error(`[weapons] unknown weapon ${id}`);
  const model = await LOADERS[id](renderer);
  // Fail this weapon's load, not the batch it is mounted with.
  requiredNode(model.root, 'SOCKET_muzzle');
  requiredNode(model.root, 'SOCKET_ejection');
  const { fits } = WEAPON_DEFS[id];
  for (const slot of Object.keys(fits ?? {})) requiredNode(model.root, `MOUNT_${slot}`);
  return model;
}
