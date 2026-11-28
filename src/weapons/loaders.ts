import type { Renderer } from 'three/webgpu';

import { requiredNode } from './authored-model.ts';
import { loadAX338 } from './ax338.ts';
import { isWeaponId, WEAPON_DEFS } from './defs.ts';
import type { WeaponId } from './defs.ts';
import { loadEvolys } from './evolys.ts';
import { loadM4 } from './m4.ts';
import { loadM590 } from './m590.ts';
import { loadMCX } from './mcx.ts';
import { loadMPX } from './mpx.ts';
import { loadP320 } from './p320.ts';
import type { AuthoredModels, WeaponModelRecord } from './runtime-types.ts';

const LOADERS: {
  [K in WeaponId]: (renderer: Pick<Renderer, 'hasFeature'>) => Promise<AuthoredModels[K]>;
} = {
  rifle: loadM4,
  mcx: loadMCX,
  pistol: loadP320,
  lmg: loadEvolys,
  smg: loadMPX,
  sniper: loadAX338,
  shotgun: loadM590,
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
  for (const fit of Object.values(fits?.rail ?? {}))
    if (fit.mount) requiredNode(model.root, fit.mount);
  return model;
}
