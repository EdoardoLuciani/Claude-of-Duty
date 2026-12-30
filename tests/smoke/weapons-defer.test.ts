/** Bun smoke: boot waits for the deferred weapon mounts, and fails with them. */
import { test } from 'bun:test';
import assert from 'node:assert/strict';

import type { AuthoredWeapon } from '../../src/weapons/authored-weapon.ts';
import { WeaponSystem } from '../../src/weapons/index.ts';
import type { WeaponEntry } from '../../src/weapons/runtime-types.ts';
import type { Viewmodel } from '../../src/weapons/viewmodel.ts';
import { fixture } from '../lib/fixture.ts';

test('boot waits for deferred weapon mounts and fails with them', async (): Promise<void> => {
  const mounted: string[] = [];
  const wp = new WeaponSystem();
  wp.viewmodel = fixture<Viewmodel>({
    addWeapon({ id }): WeaponEntry {
      mounted.push(id);
      return fixture<WeaponEntry>({ id });
    },
  });

  const { promise, resolve } = Promise.withResolvers<AuthoredWeapon>();
  const rest = wp._mountRest(['lmg'], (): Promise<AuthoredWeapon> => promise);
  await Promise.resolve();
  assert.deepEqual(mounted, [], 'deferred task remains pending until load completes');
  resolve(fixture<AuthoredWeapon & { then?: undefined }>({ id: 'lmg' }, ['then']));
  await rest;
  assert.deepEqual(mounted, ['lmg'], 'resolved task has mounted the loaded weapon');

  await assert.rejects(
    wp._mountRest(['lmg'], async (): Promise<AuthoredWeapon> => {
      throw new Error('nope');
    }),
    /nope/,
    'deferred weapon load failures must fail boot rather than leave a weapon permanently missing'
  );
});
