import { test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import { classifySpace } from '../../src/audio/ir.ts';
import { StaticWorld } from '../../src/physics/bvh.ts';
import { solidIds } from '../../src/physics/solids.ts';

function triangle(): THREE.BufferGeometry {
  return new THREE.BufferGeometry().setAttribute(
    'position',
    new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3)
  );
}

const consumers = [
  (g: THREE.BufferGeometry): number => new StaticWorld().addMesh(new THREE.Mesh(g), undefined),
  (g: THREE.BufferGeometry): unknown => solidIds(g),
];

test('geometry consumers reject indices that cannot address a vertex', (): void => {
  for (const consume of consumers) {
    assert.throws((): unknown => consume(triangle().setIndex([0, 1, 3])), /vertex index/);
    assert.throws((): unknown => consume(triangle().setIndex([0, 1])), /complete triangles/);
  }
});

test('instance counts register no phantom or missing-matrix collision', (): void => {
  const mesh = new THREE.InstancedMesh(triangle(), new THREE.MeshBasicMaterial(), 1);
  mesh.count = 0;
  const world = new StaticWorld();
  assert.equal(world.addMesh(mesh, 'concrete'), -1);
  assert.equal(world.objects.length, 0);
  mesh.count = 2;
  assert.throws((): number => world.addMesh(mesh, undefined), /instance count/);
  mesh.count = 1;
  const id = world.addMesh(mesh, undefined);
  assert.equal(world.objects[id]?.triCount, 1);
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
