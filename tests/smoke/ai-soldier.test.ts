import { spyOn, test, vi } from 'bun:test';
import assert from 'node:assert/strict';

import { type GLTF, GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as THREE from 'three/webgpu';

import { RIG } from '../../src/ai/rig.ts';
import { soldierLevel, SoldierSystem, VARIANT_NAMES } from '../../src/ai/soldier.ts';
import type { RenderSystem } from '../../src/render/index.ts';
import { createTestContext } from '../lib/context.ts';
import { fixture } from '../lib/fixture.ts';

test('soldier loading and level selection', async (): Promise<void> => {
  /** One variant as the exporter writes it: joints in its own order, sockets as empties. */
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

  const soldiers = new SoldierSystem();
  const render = fixture<RenderSystem>({
    renderer: fixture<RenderSystem['renderer']>({ hasFeature: (): boolean => false }),
  });
  const ctx = createTestContext({ providers: { render, soldiers } });
  vi.stubGlobal('fetch', async (): Promise<Response> => new Response(new Uint8Array(1)));
  spyOn(GLTFLoader.prototype, 'parseAsync').mockImplementation(async (): Promise<GLTF> =>
    fixture<GLTF & { then?: undefined }>({ scene: soldierScene() }, ['then'])
  );
  soldiers.init(ctx);
  await Promise.all(soldiers.models.values());

  assert.equal(soldiers.models.size, VARIANT_NAMES.length);
  for (const loading of soldiers.models.values()) {
    const { levels, weapon } = await loading;
    assert.deepEqual(weapon.foregrip, [1, 1, 0], 'sockets come from the authored empties');
    assert.equal(levels.length, 2);
    for (const geometry of levels)
      assert.deepEqual(
        Array.from(geometry.getAttribute('skinIndex').array.slice(0, 2)),
        [RIG.names.indexOf('Hips'), RIG.names.indexOf('HandR')],
        'exported joints are renumbered to the runtime rig'
      );
  }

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
