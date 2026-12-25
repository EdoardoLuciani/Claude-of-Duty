import assert from 'node:assert/strict';

import * as THREE from 'three';

import { Assembler } from '#worldgen/builder';

const materials = { get: (name: string): THREE.Material => new THREE.MeshBasicMaterial({ name }) };
// A decorative piece and its solid wall can share a visual palette/draw without sharing
// the collision bake. Decorative instances must also stay out of that source.
const A = new Assembler({ materials });
const box = new THREE.BoxGeometry();
const offset = new THREE.Matrix4().makeTranslation(3, 0, 0);
A.add('plaster_sand', box);
A.add('plaster_sand', box, offset, { visualOnly: true });
A.proto('detail', { key: 'plaster_sand', geo: box.clone(), visualOnly: true });
A.place('detail', new THREE.Matrix4().makeTranslation(6, 0, 0));
const visible = new THREE.Group();
const physical = new THREE.Group();
A.finalize(visible, physical);
visible.updateMatrixWorld(true);
physical.updateMatrixWorld(true);
for (const x of [0, 3, 6]) {
  const ray = new THREE.Raycaster(new THREE.Vector3(x, 2, 0), new THREE.Vector3(0, -1, 0));
  assert(ray.intersectObject(visible).length, 'every piece renders');
  assert.equal(ray.intersectObject(physical).length > 0, x === 0, 'only the wall collides');
}
box.dispose();
A.dispose();
console.log('ok visual only: decoration stays out of the collision bake');
