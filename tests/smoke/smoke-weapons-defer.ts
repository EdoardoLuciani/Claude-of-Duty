/** Bun smoke: deferred mounts must not sell ghosts. */
import assert from 'node:assert/strict';

import { BASE_ATTACHMENTS } from '../../src/weapons/attachment-rules.ts';
import { WEAPON_IDS } from '../../src/weapons/defs.ts';
import { WeaponSystem } from '../../src/weapons/index.ts';
import type { WeaponEntry, WeaponModelRecord } from '../../src/weapons/runtime-types.ts';
import type { Viewmodel } from '../../src/weapons/viewmodel.ts';
import { createTestContext } from '../lib/context.ts';
import { fixture } from '../lib/fixture.ts';
import { initializePlayer } from '../lib/player-fixture.ts';

function makeWp(): WeaponSystem {
  const wp = new WeaponSystem();
  wp.owned = new Set(['rifle', 'pistol']);
  wp.activeId = 'rifle';
  wp.player = initializePlayer(createTestContext());
  const weapons = new Map<import('../../src/weapons/defs.ts').WeaponId, WeaponEntry>([
    ['rifle', fixture<WeaponEntry>({ id: 'rifle' })],
    ['pistol', fixture<WeaponEntry>({ id: 'pistol' })],
  ]);
  wp.viewmodel = fixture<Viewmodel>({
    anchor: fixture<Viewmodel['anchor']>({ visible: true }),
    weapons,
    addWeapon(record): WeaponEntry {
      const entry = fixture<WeaponEntry>({ id: record.id, tris: 12 });
      weapons.set(record.id, entry);
      return entry;
    },
    setActive(id): WeaponEntry | null {
      const entry = weapons.get(id) ?? null;
      this.active = entry;
      return entry;
    },
    play(): number {
      return 1;
    },
    stopClip(): void {},
    recoil: fixture<Viewmodel['recoil']>({ reset(): void {} }),
    heldGrenade: fixture<Viewmodel['heldGrenade']>({ end(): void {} }),
    heldRadio: fixture<Viewmodel['heldRadio']>({ end(): void {} }),
  });
  wp.stats = { tris: 0, drawCalls: 0, live: 0, fired: 0 };
  for (const id of WEAPON_IDS) wp.states.set(id, wp._makeState(id));
  return wp;
}

{
  const wp = makeWp();
  assert.equal(wp.applyBuild('smg', BASE_ATTACHMENTS), false, 'unmounted MPX cannot be bought');
  assert(wp.owns('pistol') && !wp.owns('smg'));
  wp.viewmodel.weapons.set('smg', fixture<WeaponEntry>({ id: 'smg' }));
  assert.equal(wp.applyBuild('smg', BASE_ATTACHMENTS), true, 'mounted MPX replaces the pistol');
  assert(wp.owns('smg') && !wp.owns('pistol'));
}

{
  const wp = makeWp();
  const { promise, resolve } = Promise.withResolvers<WeaponModelRecord>();
  wp._restTask = wp._mountRest(['lmg'], (): Promise<WeaponModelRecord> => promise);
  let settled = false;
  void wp._restTask.then((): void => {
    settled = true;
  });
  await Promise.resolve();
  assert.equal(settled, false, 'deferred task remains pending until load completes');
  assert.equal(wp.applyBuild('lmg', BASE_ATTACHMENTS), false);
  assert(wp.owns('rifle') && !wp.owns('lmg'));
  resolve(fixture<WeaponModelRecord & { then?: undefined }>({ id: 'lmg' }, ['then']));
  await wp._restTask;
  assert.equal(settled, true);
  assert.equal(wp.stats.tris, 12);
  assert.equal(
    wp.applyBuild('lmg', BASE_ATTACHMENTS),
    true,
    'resolved task has mounted the loaded weapon'
  );
  assert(wp.owns('lmg') && !wp.owns('rifle'));
}

{
  const wp = makeWp();
  assert.equal(wp.applyBuild('lmg', BASE_ATTACHMENTS), false);
  assert(wp.owns('rifle') && !wp.owns('lmg'));
  assert.equal(wp.activeId, 'rifle');
  assert.equal(wp.setWeapon('lmg'), false);
}

{
  const wp = makeWp();
  wp._restTask = wp._mountRest(['lmg'], async (): Promise<WeaponModelRecord> => {
    throw new Error('nope');
  });
  await assert.rejects(
    wp._restTask,
    /nope/,
    'deferred weapon load failures must fail boot rather than leave a weapon permanently missing'
  );
  assert.equal(wp.viewmodel.weapons.has('lmg'), false);
  assert.equal(wp.stats.tris, 0);
  assert.equal(wp.applyBuild('lmg', BASE_ATTACHMENTS), false);
  assert(wp.owns('rifle') && !wp.owns('lmg'));
  assert.equal(wp.activeId, 'rifle');
}

{
  const wp = makeWp();
  wp.viewmodel.weapons.set('lmg', fixture<WeaponEntry>({ id: 'lmg' }));
  assert.equal(wp.applyBuild('lmg', BASE_ATTACHMENTS), true);
  assert(wp.owns('lmg') && !wp.owns('rifle'));
  assert.equal(wp.activeId, 'lmg');
}

{
  const wp = makeWp();
  wp.viewmodel.addWeapon = (): never => {
    throw new Error('mount failed');
  };
  wp._restTask = wp._mountRest(['lmg'], async (): Promise<WeaponModelRecord> =>
    fixture<WeaponModelRecord & { then?: undefined }>({ id: 'lmg' }, ['then'])
  );
  await assert.rejects(wp._restTask, /mount failed/, 'mount errors still reject the deferred task');
  assert.equal(wp.applyBuild('lmg', BASE_ATTACHMENTS), false);
  assert(wp.owns('rifle') && !wp.owns('lmg'));
}

{
  const wp = makeWp();
  for (const id of ['unknown', '__proto__', 'constructor', 'toString']) {
    assert.equal(wp.setWeapon(id), false, 'debug/DOM strings must be validated');
    assert.equal(wp.setWeaponImmediate(id), false);
  }
  assert.equal(wp.activeId, 'rifle');
  assert.deepEqual([...wp.owned], ['rifle', 'pistol']);
}

console.log('ok  smoke-weapons-defer');
