import { test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';

import { VARIANTS } from '../../src/ai/soldier.ts';
import { classifySpace } from '../../src/audio/ir.ts';
import { ModelSystem } from '../../src/core/models.ts';
import { bakeMasks } from '../../src/materials/masks.ts';
import { StaticWorld } from '../../src/physics/bvh.ts';
import { Ragdoll } from '../../src/physics/ragdoll.ts';
import { solidIds } from '../../src/physics/solids.ts';
import { fixture } from '../lib/fixture.ts';

function triangle(): THREE.BufferGeometry {
  return new THREE.BufferGeometry().setAttribute(
    'position',
    new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3)
  );
}

const consumers = [
  (g: THREE.BufferGeometry): number => new StaticWorld().addMesh(new THREE.Mesh(g), undefined),
  (g: THREE.BufferGeometry): unknown => solidIds(g),
  (g: THREE.BufferGeometry): unknown => bakeMasks(g),
];

test('geometry consumers reject indices that cannot address a vertex', (): void => {
  for (const consume of consumers) {
    for (const index of [
      [0, 1, 3],
      [-1, 1, 2],
      [0, 0.5, 2],
      [0, 1, NaN],
      [0, 1, Infinity],
    ]) {
      const g = triangle().setIndex(new THREE.Float32BufferAttribute(index, 1));
      assert.throws((): unknown => consume(g), /vertex index/);
    }
    const partial = triangle().setIndex([0, 1]);
    assert.throws((): unknown => consume(partial), /complete triangles/);
    const shortPosition = triangle()
      .setIndex([0, 1, 2])
      .setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1], 2));
    assert.throws((): unknown => consume(shortPosition), /position/);
    const partialPosition = triangle()
      .setIndex([0, 1, 2])
      .setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(8), 3));
    assert.throws((): unknown => consume(partialPosition), /position/);
    const fractionalStride = triangle()
      .setIndex([0, 1, 2])
      .setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(21), 3.5));
    assert.throws((): unknown => consume(fractionalStride), /position/);
  }
});

test('instance counts cannot read missing matrices or create phantom collision', (): void => {
  const mesh = new THREE.InstancedMesh(triangle(), new THREE.MeshBasicMaterial(), 1);
  mesh.count = 0;
  const world = new StaticWorld();
  assert.equal(world.addMesh(mesh, 'concrete'), -1);
  assert.equal(world.objects.length, 0);
  for (const count of [-1, 0.5, 2, NaN, Infinity]) {
    mesh.count = count;
    assert.throws((): number => world.addMesh(mesh, undefined), /instance count/);
  }
  mesh.count = 1;
  const id = world.addMesh(mesh, undefined);
  assert.equal(world.objects[id]?.triCount, 1);
});

test('parallel geometry attributes must cover the vertices that will be read', (): void => {
  const g = triangle();
  g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1], 3));
  assert.throws((): unknown => bakeMasks(g), /normal/);
  g.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(6), 2));
  assert.throws((): unknown => bakeMasks(g), /normal/);
  g.setAttribute('_solid', new THREE.Float32BufferAttribute([0, 0], 1));
  assert.throws((): number => new StaticWorld().addMesh(new THREE.Mesh(g), undefined), /_solid/);
});

// Simulate the loader's scene with one skinned mesh per material primitive.
async function soldierGeometry(...meshes: THREE.SkinnedMesh[]): Promise<THREE.BufferGeometry> {
  const scene = new THREE.Group();
  for (const mesh of meshes) {
    mesh.bind(new THREE.Skeleton([]));
    scene.add(mesh);
  }
  const models = new ModelSystem();
  models._soldiers = new Map();
  models._loadGLB = async (): Promise<GLTF> =>
    fixture<GLTF & { then?: undefined }>({ scene }, ['then']);
  const origin = [0, 0, 0];
  models._fetch = async (): Promise<Response> =>
    Response.json({
      name: 'vanguard',
      variant: VARIANTS.vanguard,
      slots: [],
      weapon: {
        muzzle: origin,
        foregrip: origin,
        magBottom: origin,
        ejection: origin,
        stockTop: origin,
      },
    });
  return (await models.getSoldier('vanguard')).geometry;
}

test('soldier loading rejects missing or short attributes on later primitives', async (): Promise<void> => {
  const a = triangle().setIndex([0, 1, 2]);
  const b = triangle().setIndex([0, 1, 2]);
  a.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1], 2));
  await assert.rejects(
    soldierGeometry(new THREE.SkinnedMesh(a), new THREE.SkinnedMesh(b)),
    /attribute 'uv'/
  );
  b.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0], 2));
  await assert.rejects(
    soldierGeometry(new THREE.SkinnedMesh(a), new THREE.SkinnedMesh(b)),
    /attribute 'uv'/
  );
});

test('soldier loading rejects missing geometry and merges valid primitive slices', async (): Promise<void> => {
  await assert.rejects(soldierGeometry(), /no skinned mesh/);
  const g = triangle().setIndex([0, 1, 2]);
  for (const invalid of [triangle(), triangle().setIndex([]), triangle().setIndex([0, 1, 3])])
    await assert.rejects(
      soldierGeometry(new THREE.SkinnedMesh(g), new THREE.SkinnedMesh(invalid)),
      /index/
    );
  const merged = await soldierGeometry(new THREE.SkinnedMesh(g), new THREE.SkinnedMesh(g));
  assert.deepEqual(Array.from(merged.getIndex()?.array ?? []), [0, 1, 2, 3, 4, 5]);
  assert.equal(merged.getAttribute('position').count, 6);

  // Each primitive references a different slice of the same accessor buffer.
  const shared = [9, 9, 9, 0, 0, 0, 1, 0, 0, 0, 1, 0, 8, 8, 8];
  const primitive = (index: number[]): THREE.SkinnedMesh =>
    new THREE.SkinnedMesh(
      new THREE.BufferGeometry()
        .setAttribute('position', new THREE.Float32BufferAttribute(shared, 3))
        .setIndex(index)
    );
  const sliced = await soldierGeometry(primitive([1, 2, 3]), primitive([2, 3, 4]));
  assert.deepEqual(Array.from(sliced.getIndex()?.array ?? []), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(Array.from(sliced.getAttribute('position').array), [
    ...shared.slice(3, 12),
    ...shared.slice(6, 15),
  ]);
});

test('ragdoll parent indices are checked before conversion to Int32', (): void => {
  const head: [number, number, number] = [0, 0, 0];
  const tail: [number, number, number] = [0, 1, 0];
  const bone = { name: 'root', head, tail };
  for (const parent of [1, 0.5, NaN, Infinity, 2 ** 32]) {
    assert.throws((): Ragdoll => new Ragdoll(null, { bones: [{ ...bone, parent }] }), /parent/);
  }
  assert.equal(new Ragdoll(null, { bones: [bone] }).boneCount, 1);
});

test('space classification excludes the ceiling from the horizon median', (): void => {
  const weights = { tight: 0, room: 0, street: 0, tunnel: 0, open: 0, enclosure: 0, meanFree: 0 };
  // Eight near walls, eight far walls, and a low ceiling. Including the ceiling
  // in the median would turn this roofed space into a tight room.
  const hits = new Float64Array(17).fill(2);
  hits.fill(16, 8, 16);
  classifySpace(hits, 40, weights);
  assert.equal(weights.tight, 0);
  assert.ok(weights.room > 0);
  classifySpace(new Float64Array(9).fill(40), 40, weights);
  assert.deepEqual(weights, {
    tight: 0,
    room: 0,
    street: 0,
    tunnel: 0,
    open: 1,
    enclosure: 0,
    meanFree: 40,
  });
});
