import assert from 'node:assert/strict';

import * as THREE from 'three';

import { HazeSystem } from '../../src/fx/haze.ts';
import { fixture } from '../lib/fixture.ts';
import { captureMethod } from '../lib/render-fixture.ts';
const plane = new THREE.PlaneGeometry();
const geometry = new THREE.InstancedBufferGeometry();
THREE.BufferGeometry.prototype.copy.call(geometry, plane);
plane.dispose();
geometry.setDrawRange(2, 9);
geometry.instanceCount = 7;
const material = new THREE.MeshBasicMaterial(),
  mesh = new THREE.Mesh(geometry, material);
mesh.visible = false;
const haze = fixture<HazeSystem>({
  stageWarmup: captureMethod(HazeSystem.prototype, 'stageWarmup'),
  rt: fixture<THREE.RenderTarget>({}),
  layer: fixture<HazeSystem['layer']>({ mesh, geometry }),
  _live: false,
});
// The shared graph warm draws the staged sprites: zero vertices, one instance.
const restore = haze.stageWarmup();
assert.deepEqual(geometry.drawRange, { start: 0, count: 0 });
assert.equal(geometry.instanceCount, 1);
assert.equal(mesh.visible, true);
assert.equal(haze._live, true);
restore();
assert.deepEqual(geometry.drawRange, { start: 2, count: 9 });
assert.equal(geometry.instanceCount, 7);
assert.equal(mesh.visible, false);
assert.equal(haze._live, false);
geometry.dispose();
material.dispose();
console.log('haze native zero-range warmup staging and restoration passed');
