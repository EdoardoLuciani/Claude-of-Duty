import { test } from 'bun:test';
import assert from 'node:assert/strict';

import { type GLTF, GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as THREE from 'three/webgpu';

import { AiSystem } from '../../src/ai/index.ts';
import { RIG } from '../../src/ai/rig.ts';
import { soldierLevel, SoldierSystem, VARIANT_NAMES } from '../../src/ai/soldier.ts';
import type { RenderSystem } from '../../src/render/index-webgpu.ts';
import { createTestContext } from '../lib/context.ts';
import { fixture } from '../lib/fixture.ts';
import { captureMethod } from '../lib/render-fixture.ts';

/** One variant as the exporter writes it: joints in its own order, sockets as empties. */
test('soldier loading, prewarm staging, ownership and level selection', async (): Promise<void> => {
  function soldierScene(): THREE.Group {
    const scene = new THREE.Group();
    const names = RIG.names.toReversed();
    const bones = names.map((name): THREE.Bone => {
      const bone = new THREE.Bone();
      bone.name = name;
      return bone;
    });
    const material = new THREE.MeshStandardMaterial({ map: new THREE.Texture() });
    for (const level of [0, 1]) {
      const geometry = new THREE.BoxGeometry().setAttribute(
        'skinIndex',
        new THREE.Uint8BufferAttribute([names.indexOf('Hips'), names.indexOf('HandR'), 0, 0], 4)
      );
      const mesh = new THREE.SkinnedMesh(geometry, material);
      mesh.name = `LOD${level}`;
      mesh.bind(new THREE.Skeleton(bones));
      scene.add(mesh);
    }
    for (const [i, name] of ['muzzle', 'foregrip', 'magBottom', 'ejection'].entries()) {
      const socket = new THREE.Object3D();
      socket.name = name;
      socket.position.set(i, 1, 0);
      scene.add(socket);
    }
    return scene;
  }

  const parse = captureMethod(GLTFLoader.prototype, 'parseAsync');
  const savedFetch = globalThis.fetch;
  const scene = new THREE.Scene(),
    existing = new THREE.Object3D();
  scene.add(existing);
  const soldiers = new SoldierSystem();
  const render = fixture<RenderSystem>({
    renderer: fixture<RenderSystem['renderer']>({ hasFeature: (): boolean => false }),
    patchMaterials(): void {},
  });
  const ctx = createTestContext({ scene, providers: { render, soldiers } });
  try {
    globalThis.fetch = Object.assign(
      async (): Promise<Response> => new Response(new Uint8Array(1)),
      {
        preconnect: savedFetch.preconnect,
      }
    );
    GLTFLoader.prototype.parseAsync = async (): Promise<GLTF> =>
      fixture<GLTF & { then?: undefined }>({ scene: soldierScene() }, ['then']);
    soldiers.init(ctx);
    await Promise.all(soldiers.models.values());
  } finally {
    globalThis.fetch = savedFetch;
    GLTFLoader.prototype.parseAsync = parse;
  }

  const ai = new AiSystem();
  ai.ctx = ctx;
  ai.rng = fixture<AiSystem['rng']>({
    fork: (): never => assert.fail('warmup must not create an Agent or consume RNG'),
  });
  let disposed = 0;
  for (const [name, loading] of soldiers.models) {
    const model = await loading;
    ai._variants.set(name, model);
    assert.deepEqual(model.weapon.foregrip, [1, 1, 0], 'sockets come from the authored empties');
    const { material } = model;
    assert(material instanceof THREE.MeshStandardNodeMaterial);
    for (const owned of [...model.levels, material, material.map])
      owned?.addEventListener('dispose', (): number => disposed++);
  }

  const cleanup = ai.prewarmMaterials();
  assert.equal(scene.children.length, 2);
  const skins = scene.children[1].children.filter(
    (o): o is THREE.SkinnedMesh => o instanceof THREE.SkinnedMesh
  );
  assert.equal(skins.length, VARIANT_NAMES.length * 2, 'every level of every variant is warmed');
  for (const mesh of skins) {
    assert.deepEqual(
      Array.from(mesh.geometry.getAttribute('skinIndex').array.slice(0, 2)),
      [RIG.names.indexOf('Hips'), RIG.names.indexOf('HandR')],
      'exported joints are renumbered to the runtime rig'
    );
    assert(mesh.castShadow && mesh.receiveShadow, 'compile actual receiving/casting variants');
  }
  cleanup();
  assert.deepEqual(scene.children, [existing]);
  assert.equal(disposed, 0, 'borrowed assets stay owned by the soldiers system');

  // Zooming in shows more detail at once; hovering around a threshold never flickers.
  assert.equal(soldierLevel(1000, 2), 0);
  assert.equal(soldierLevel(10, 0), 2);
  let level = 0,
    changes = 0;
  for (let i = 0; i < 40; i++) {
    const next = soldierLevel(i % 2 ? 415 : 425, level);
    if (next !== level) changes++;
    level = next;
  }
  assert.equal(changes, 1);
});
