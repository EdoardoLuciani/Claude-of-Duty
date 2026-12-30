import assert from 'node:assert/strict';

import type { WeaponId } from '../../src/weapons/defs.ts';
import { WeaponSystem } from '../../src/weapons/index.ts';
import type { WeaponState } from '../../src/weapons/runtime-types.ts';

export function weaponState(wp: WeaponSystem, id: WeaponId): WeaponState {
  const state = wp.states.get(id);
  assert(state, `missing weapon state for ${id}`);
  return state;
}
