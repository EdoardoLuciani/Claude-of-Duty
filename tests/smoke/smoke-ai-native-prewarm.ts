import assert from 'node:assert/strict';

import * as THREE from 'three/webgpu';

import { AiSystem, type AiVariant } from '../../src/ai/index.ts';
import { VARIANTS } from '../../src/ai/soldier.ts';
import { SoldierMaterialsNode } from '../../src/ai/textures-tsl.ts';
import type { RenderSystem } from '../../src/render/index-webgpu.ts';
import { createTestContext } from '../lib/context.ts';
import { fixture } from '../lib/fixture.ts';
import { FixtureImageBitmap, installImageBitmapFixture } from '../lib/image-bitmap.ts';

// Exercise the real PNG loader and packing path before borrowing its native material.
const restoreBitmap = installImageBitmapFixture();
const saved = {
  fetch: globalThis.fetch,
  bitmap: Object.getOwnPropertyDescriptor(globalThis, 'createImageBitmap'),
  canvas: Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas'),
};
let closes = 0;
const texels = [11, 22, 33, 44];
let library: SoldierMaterialsNode;
try {
  globalThis.fetch = Object.assign(
    async (url: Parameters<typeof fetch>[0]): Promise<Response> => {
      assert(typeof url === 'string');
      return url.endsWith('manifest.json')
        ? Response.json({ sets: ['polymer'], details: ['cloth', 'nylon'] })
        : new Response(null);
    },
    { preconnect: saved.fetch.preconnect }
  );
  Object.defineProperty(globalThis, 'createImageBitmap', {
    configurable: true,
    value: async (): Promise<ImageBitmap> => {
      const image = new FixtureImageBitmap({
        width: 1,
        height: 1,
        data: new Uint8ClampedArray(texels),
      });
      image.close = (): void => {
        assert.deepEqual(Array.from(image.data ?? []), texels, 'close each source exactly once');
        closes++;
        image.data?.fill(0);
      };
      return image;
    },
  });
  Object.defineProperty(globalThis, 'OffscreenCanvas', {
    configurable: true,
    value: class {
      getContext(): object {
        let image: FixtureImageBitmap;
        return {
          clearRect(): void {},
          drawImage(input: FixtureImageBitmap): void {
            image = input;
          },
          getImageData(): { data: Uint8ClampedArray | undefined } {
            return { data: image.data };
          },
        };
      }
    },
  });
  library = await SoldierMaterialsNode.fromCache();
  assert.equal(closes, 5, 'release decoded PNGs before returning the library');
  assert(library.arrays);
  for (const [name, array] of Object.entries(library.arrays)) {
    assert.equal(
      array.colorSpace,
      name === 'albedo' ? THREE.SRGBColorSpace : THREE.NoColorSpace,
      'decode only albedo from sRGB; ORM and normal channels are linear data'
    );
    const fallback =
      name === 'albedo'
        ? [255, 255, 255, 255]
        : name === 'orm'
          ? [255, 255, 0, 255]
          : [128, 128, 255, 255];
    assert(array.image.data);
    assert.deepEqual(
      Array.from(array.image.data),
      [...texels, ...(name === 'detail' ? texels : fallback)],
      'packed arrays retain independent bytes after PNG close clears the inputs'
    );
  }
} finally {
  globalThis.fetch = saved.fetch;
  restoreBitmap();
  for (const [key, descriptor] of [
    ['createImageBitmap', saved.bitmap],
    ['OffscreenCanvas', saved.canvas],
  ] as const) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
}
const sourceCloses = closes;
const material = library.soldier('vanguard', ['polymer', 'glass']),
  geometry = new THREE.BoxGeometry();
let disposed = 0;
geometry.addEventListener('dispose', (): number => disposed++);
material.addEventListener('dispose', (): number => disposed++);
const scene = new THREE.Scene(),
  existing = new THREE.Object3D();
scene.add(existing);
const render = fixture<RenderSystem>({ patchMaterials(): void {} });
const ai = new AiSystem();
ai.ctx = createTestContext({ scene, camera: new THREE.PerspectiveCamera(), providers: { render } });
ai.variant = (): AiVariant => fixture<AiVariant>({ geometry, material });
ai.rng = fixture<AiSystem['rng']>({
  fork: (): never => assert.fail('warmup must not create an Agent or consume RNG'),
});

const cleanup = ai.prewarmMaterials();
assert.equal(scene.children.length, 2);
const holder = scene.children[1],
  skins = holder.children.filter((o): o is THREE.SkinnedMesh => o instanceof THREE.SkinnedMesh);
assert.equal(skins.length, Object.keys(VARIANTS).length);
for (const mesh of skins) {
  assert.equal(mesh.geometry, geometry, 'borrow actual model geometry');
  assert.equal(mesh.material, material, 'one material draws all surface groups');
  assert(mesh.castShadow && mesh.receiveShadow, 'compile actual receiving/casting variants');
}
cleanup();
assert.deepEqual(scene.children, [existing]);
assert.equal(disposed, 0, 'borrowed assets stay owned by models/AI');
geometry.dispose();
library.dispose();
assert.deepEqual(closes, sourceCloses, 'final disposal never closes PNG inputs again');
console.log('AI native prewarm staging, exact geometry ownership and cleanup passed');
