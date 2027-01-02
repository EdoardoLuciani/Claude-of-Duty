import { test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import { Rng } from '../../src/core/rng.ts';
import { WeaponSystem } from '../../src/weapons/index.ts';
import { ammoPickupFixture } from '../lib/ammo-pickup-fixture.ts';
import { createTestContext } from '../lib/context.ts';
import { fixture } from '../lib/fixture.ts';

test('weapon prewarm stages what no scene holds yet, and takes it back', async (): Promise<void> => {
  const geometry = new THREE.BoxGeometry(),
    material = new THREE.MeshStandardMaterial();
  const mesh = (): THREE.Mesh => new THREE.Mesh(geometry, material);
  const scene = new THREE.Scene(),
    rig = new THREE.Group(),
    grenade = new THREE.Group().add(mesh()),
    optic = new THREE.Group().add(mesh());
  const system = new WeaponSystem();
  system.createGrenade = system.createMissile = mesh;
  system.viewmodel = fixture<WeaponSystem['viewmodel']>({
    rig,
    heldGrenade: fixture<WeaponSystem['viewmodel']['heldGrenade']>({ group: grenade }),
  });
  system['_attachments'] = {
    acog: fixture<WeaponSystem['_attachments']['acog'] & object>({ scene: optic }),
  };
  system.rng = new Rng(1);
  system.rng.signed = (): never => assert.fail('warmup consumed gameplay RNG');
  system.ctx = createTestContext({ scene });
  system.pickups = ammoPickupFixture(system);
  const { promise, resolve: loaded } = Promise.withResolvers<void>();
  system._restTask = promise;
  const pending = system.prewarmMaterials();
  await Promise.resolve();
  assert.equal(scene.children.length, 0, 'boot awaits deferred assets before staging');
  loaded();
  const cleanup = await pending;
  assert.equal(scene.children.length, 3, 'a pickup, a thrown grenade and a missile');
  assert.deepEqual(rig.children, [optic], 'an optic nobody has fitted yet');
  assert.equal(system.grenade.live.length, 0, 'warmup must not spawn live grenades');
  assert.equal(system.pickups.items.length, 0);
  assert.equal(system.pickups._nextId, 1);
  cleanup();
  assert.equal(scene.children.length, 0, 'temporary world visuals were removed');
  assert.equal(rig.children.length, 0);
});
