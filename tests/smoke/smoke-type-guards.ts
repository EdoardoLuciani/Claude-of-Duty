import assert from 'node:assert/strict';

import { BufferGeometry, Group, Mesh, MeshBasicMaterial, SkinnedMesh, Texture } from 'three';
import { texture as textureNode, vec3, vec4 } from 'three/tsl';
import type { Node } from 'three/webgpu';

import { hasOwn, isClosable, isImageBitmap, isRecord } from '../../src/core/guards.ts';
import { EventBus } from '../../src/core/registry.ts';
import {
  isGroup,
  isMesh,
  isSingleMaterialMesh,
  isSkinnedMesh,
  isTexture,
} from '../../src/core/three-guards.ts';
import { SURFACE, SURFACE_NAMES } from '../../src/physics/surfaces.ts';
import { createFogCompute } from '../../src/render/fog-compute-webgpu.ts';
import { setClass, setStyle } from '../../src/ui/util.ts';
import { fixture } from '../lib/fixture.ts';
import { FixtureImageBitmap, installImageBitmapFixture } from '../lib/image-bitmap.ts';

for (const value of [null, undefined, 1, 'value', [], (): void => {}]) {
  assert.equal(isRecord(value), false);
  assert.equal(isImageBitmap(value), false);
  assert.equal(isClosable(value), false);
}
assert.equal(isRecord({ value: 1 }), true);
assert.equal(hasOwn({ value: 1 }, 'value'), true);
assert.equal(hasOwn({ value: 1 }, 'constructor'), false);
assert.equal(hasOwn({ value: 1 }, '__proto__'), false);
const previousBitmap = Object.getOwnPropertyDescriptor(globalThis, 'ImageBitmap');
try {
  Reflect.deleteProperty(globalThis, 'ImageBitmap');
  assert.equal(isImageBitmap({ width: 2, height: 2, close(): void {} }), false);
} finally {
  if (previousBitmap) Object.defineProperty(globalThis, 'ImageBitmap', previousBitmap);
}
const restoreImageBitmap = installImageBitmapFixture();
try {
  const image = new FixtureImageBitmap({ width: 2, height: 2 });
  assert.equal(isImageBitmap(image), true);
  assert.equal(
    isImageBitmap({ width: 2, height: 2, close(): void {} }),
    false,
    'a native canvas rejects plain lookalikes'
  );
  assert.equal(isImageBitmap(Object.assign({}, image, { width: '2' })), false);
  assert.equal(isImageBitmap(Object.assign({}, image, { close: true })), false);
} finally {
  restoreImageBitmap();
}
assert.equal(isClosable({ close(): void {} }), true);

const geometry = new BufferGeometry();
const material = new MeshBasicMaterial();
const mesh = new Mesh(geometry, material);
assert.equal(isMesh(mesh), true);
assert.equal(isSingleMaterialMesh(mesh), true);
assert.equal(isSingleMaterialMesh(new Mesh(geometry, [material])), false);
assert.equal(isMesh(new Group()), false);
assert.equal(isGroup(new Group()), true);
assert.equal(isGroup(mesh), false);
assert.equal(isGroup({ isGroup: true }), false);
assert.equal(isMesh({ isMesh: true }), false, 'flags alone do not establish a Three instance');
assert.equal(isSkinnedMesh(new SkinnedMesh(geometry, material)), true);
const texture = new Texture();
assert.equal(isTexture(texture), true);
assert.equal(isTexture({ isTexture: true }), false);
texture.dispose();
geometry.dispose();
material.dispose();

// Exercise the pinned compute API, not a newer @types-only method such as setCount.
const fogDepth = new Texture();
const fog = createFogCompute((): Node<'vec3'> => vec3(0), {
  color: vec4(0),
  depth: textureNode(fogDepth),
});
for (const node of fog.computeNodes) {
  assert.deepEqual(node.workgroupSize, [8, 8, 1]);
  assert.deepEqual(node.dispatchSize, [1, 1, 1]);
  assert.equal(node.count, null);
}
fog.dispose();
fogDepth.dispose();
for (const [index, name] of SURFACE_NAMES.entries()) assert.equal(SURFACE[name], index);

// Listeners can unsubscribe, fire once, clear, and report failures before rethrowing.
const bus = new EventBus<Record<string, unknown>>();
const received: unknown[] = [];
const off = bus.on('event', (payload): number => received.push(payload));
bus.emit('event', 1);
off();
bus.emit('event', 2);
assert.deepEqual(received, [1]);
let once = 0;
bus.once('event', (): number => once++);
bus.emit('event', {});
bus.emit('event', {});
assert.equal(once, 1);
bus.on('cleared', (): never => assert.fail('cleared listener ran'));
bus.clear();
bus.emit('cleared', {});
const failure = new Error('event failure');
const reported: [string, unknown][] = [];
const errors = new EventBus<Record<string, unknown>>((key, error): number =>
  reported.push([key, error])
);
errors.on('event', (): never => {
  throw failure;
});
assert.throws(
  (): void => errors.emit('event', {}),
  (error: unknown): boolean => error === failure
);
assert.deepEqual(reported, [['event', failure]]);

// UI caches are allocated once; duplicate writes still stay out of the DOM.
let styles = 0,
  classes = 0;
const element = fixture<Parameters<typeof setStyle>[0]>(
  {
    style: fixture<CSSStyleDeclaration>({
      setProperty(): void {
        styles++;
      },
    }),
    classList: fixture<DOMTokenList>({
      toggle(): boolean {
        classes++;
        return true;
      },
    }),
  },
  ['_ows', '_owc']
);
for (const key of ['color', 'opacity', 'display']) {
  setStyle(element, key, 'red');
  setStyle(element, key, 'red');
  setClass(element, key, true);
  setClass(element, key, true);
}
assert.equal(styles, 3);
assert.equal(classes, 3);
const styleCache = element._ows,
  classCache = element._owc;
setStyle(element, 'color', 'blue');
setClass(element, 'color', false);
assert.equal(styles, 4);
assert.equal(classes, 4);
assert.equal(element._ows, styleCache);
assert.equal(element._owc, classCache);
console.log(
  'type guards: boundary validation, concrete Three types, event bus and retained UI caches passed'
);
