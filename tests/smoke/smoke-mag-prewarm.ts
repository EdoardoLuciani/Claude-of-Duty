import assert from 'node:assert/strict';

import * as THREE from 'three/webgpu';

import type { Engine } from '../../src/core/engine.ts';
import { prewarm } from '../../src/core/prewarm.ts';
import { Rng } from '../../src/core/rng.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import { RenderSystem } from '../../src/render/index-webgpu.ts';
import type { WeaponFlashlight } from '../../src/weapons/flashlight.ts';
import { WeaponSystem } from '../../src/weapons/index.ts';
import type { WeaponEntry } from '../../src/weapons/runtime-types.ts';
import { ammoPickupFixture } from '../lib/ammo-pickup-fixture.ts';
import { createTestContext } from '../lib/context.ts';
import { fixture } from '../lib/fixture.ts';

const geometry = new THREE.BoxGeometry(),
  material = new THREE.MeshPhysicalNodeMaterial();
const magazine = new THREE.Group();
magazine.add(new THREE.Mesh(geometry, material));
const group = new THREE.Group();
const irons = new THREE.Group();
irons.name = 'IRON_sights';
const ironsRemoved = new THREE.Group();
ironsRemoved.name = 'IRON_sights_removed';
ironsRemoved.visible = false;
const muzzleDevice = new THREE.Group();
muzzleDevice.name = 'MUZZLE_device';
const muzzleAdapter = new THREE.Group();
muzzleAdapter.name = 'MUZZLE_device_removed';
muzzleAdapter.visible = false;
group.add(magazine, irons, ironsRemoved, muzzleDevice, muzzleAdapter);
group.visible = false;
const radio = new THREE.Group();
radio.visible = false;
const scopeOverlay = new THREE.Group();
scopeOverlay.visible = false;
const reticle = new THREE.Group();
reticle.visible = false;
const reticleRing = new THREE.Mesh(new THREE.RingGeometry(0.84, 1), material);
reticleRing.visible = false;
reticle.add(reticleRing);
const grenade = new THREE.Group();
const heldGrenade = new THREE.Mesh(geometry, material);
grenade.add(heldGrenade);
grenade.visible = false;
const scene = new THREE.Scene(),
  viewScene = new THREE.Scene();
viewScene.add(group, radio, scopeOverlay, reticle, grenade);
const flashlight = new THREE.SpotLight();
flashlight.shadow.autoUpdate = false;
const weapon = fixture<WeaponEntry>({
  id: 'rifle',
  group,
  parts: { magazine },
  magLen: 0.15,
  model: fixture<WeaponEntry['model']>({ id: 'rifle', scene: group, root: group }),
});
const system = new WeaponSystem();
system.createGrenade = (): THREE.Mesh => new THREE.Mesh(heldGrenade.geometry, heldGrenade.material);
system._droppedMags = [];
system.viewmodel = fixture<WeaponSystem['viewmodel']>({
  radio,
  scopeOverlay,
  reticle,
  reticleRing,
  grenade,
  weapons: new Map([['rifle', weapon]]),
});
system._flashlight = fixture<WeaponFlashlight>({ light: flashlight });
system.rng = new Rng(1);
system.rng.signed = (): never => assert.fail('warmup consumed gameplay RNG');
let graphReady = true;
const assertStaged = (): void => {
  assert(irons.visible && ironsRemoved.visible, 'warm both independent iron-sight variants');
  assert(muzzleDevice.visible && muzzleAdapter.visible, 'warm both muzzle states');
  assert.equal(scene.children.length, 4);
  const worldGrenade = scene.children.at(-1);
  assert(worldGrenade instanceof THREE.Mesh && worldGrenade !== heldGrenade);
  assert.equal(system._grenades.length, 0, 'warmup must not spawn live grenades');
  assert.equal(system.pickups.items.length, 0);
  assert.equal(system.pickups._nextId, 1);
  assert(scene.children.every((o): boolean => o.visible));
  assert(
    scopeOverlay.visible && reticle.visible && reticleRing.visible && grenade.visible,
    'hidden optics/grenade ancestors must be warmed'
  );
  assert(
    flashlight.shadow.autoUpdate && flashlight.shadow.needsUpdate,
    'hidden pickups, magazines and skinned casters need flashlight shadow variants'
  );
};
const assertRestored = (): void => {
  assert.equal(radio.visible, false);
  assert.equal(group.visible, false);
  assert(irons.visible);
  assert.equal(ironsRemoved.visible, false);
  assert(muzzleDevice.visible);
  assert.equal(muzzleAdapter.visible, false, 'restore the base muzzle after warmup');
  assert.equal(scopeOverlay.visible || reticle.visible, false);
  assert.equal(grenade.visible, false);
  assert.equal(reticleRing.visible, false);
  assert.equal(scene.children.length, 2, 'temporary ammo visual was removed');
  assert(system._droppedMags.every((p): boolean => !p.group.visible));
  assert.equal(flashlight.shadow.autoUpdate, false);
  assert.equal(flashlight.shadow.needsUpdate, false);
  assert.equal(system.pickups.items.length, 0);
  assert.equal(system.pickups._nextId, 1);
};
let graphs = 0,
  failGraph = false;
const render = fixture<RenderSystem>({
  hasGraph: (): boolean => graphReady,
  patchMaterials(): void {},
  async warmGraph(): ReturnType<RenderSystem['warmGraph']> {
    graphs++;
    assertStaged();
    if (failGraph) throw new Error('intentional warmup failure');
    return { ms: 0, geometries: 0, frameUnchanged: true };
  },
});
system.ctx = createTestContext({
  scene,
  viewScene,
  viewCamera: new THREE.PerspectiveCamera(),
  providers: { render },
});
system.pickups = ammoPickupFixture(system);
let loaded = (): void => {
  throw Error('asset resolver missing');
};
system._restTask = new Promise<void>((resolve): void => {
  loaded = resolve;
});
graphReady = false;
await assert.rejects(system.prewarmMaterials(), /not ready/, 'early calls must not stage');
graphReady = true;
const pending = system.prewarmMaterials();
await Promise.resolve();
assert.equal(scene.children.length, 0, 'boot awaits deferred assets before staging');
loaded();
const cleanup = await pending;
assertStaged();
cleanup();
assertRestored();
for (const p of system._droppedMags) {
  assert.equal(p.group.parent, scene);
  assert.equal(p.body, null);
  assert.equal(p.until, 0);
  const mesh = p.group.children[0];
  assert(mesh instanceof THREE.Mesh);
  assert.equal(mesh.geometry, geometry);
  assert.equal(mesh.material, material);
}
// The coordinator owns the graph warm and status; failure still restores
// visibility and leaves an existing pool/body untouched.
const body = fixture<NonNullable<(typeof system._droppedMags)[number]['body']>>({});
system._droppedMags[0].body = body;
system.physics = fixture<PhysicsSystem>({
  removeRigidBody: (): never => assert.fail('warmup removed live debris'),
});
render.renderer = fixture<THREE.Renderer>({
  getRenderTarget: (): null => null,
  setRenderTarget(): void {},
});
for (const fail of [false, true]) {
  failGraph = fail;
  const summary = await prewarm(
    fixture<Engine>({
      error: null,
      camera: new THREE.PerspectiveCamera(),
      scene,
      viewScene,
      ctx: system.ctx,
      registry: fixture<Engine['registry']>({ ordered: [system] }),
    })
  );
  assert.equal(summary.ok, !fail);
  if (!summary.ok) assert.equal(summary.reason, 'intentional warmup failure');
  assertRestored();
}
assert.equal(graphs, 2, 'one graph warm per boot');
assert.equal(system._droppedMags[0].body, body);
system.pickups.dispose();
geometry.dispose();
material.dispose();
console.log('magazine prewarm staging/flashlight/failure restoration passed');
