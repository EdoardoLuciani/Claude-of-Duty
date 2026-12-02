import assert from 'node:assert/strict';

import * as THREE from 'three';
import type { Renderer } from 'three/webgpu';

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
const scene = new THREE.Scene();
scene.add(mesh);
const camera = new THREE.PerspectiveCamera(),
  target = new THREE.RenderTarget(),
  original = new THREE.RenderTarget();
const haze = fixture<HazeSystem>({
  stageWarmup: captureMethod(HazeSystem.prototype, 'stageWarmup'),
  render: captureMethod(HazeSystem.prototype, 'render'),
  rt: target,
  scene,
  layer: fixture<HazeSystem['layer']>({ mesh, geometry }),
  _live: false,
});
let current: THREE.RenderTarget | null = original;
let draws = 0;
const renderer = fixture<Renderer>({
  getRenderTarget: (): THREE.RenderTarget | null => current,
  setRenderTarget: (value): void => {
    current = value;
  },
  getClearColor: (out): THREE.Color => out,
  getClearAlpha: (): number => 0,
  setClearColor(): void {},
  clear(): void {},
  render(s, c): void {
    draws++;
    assert.equal(current, target);
    assert.equal(s, scene);
    assert.equal(c, camera);
    assert.equal(geometry.drawRange.count, 0);
    assert.equal(geometry.instanceCount, 1);
    assert.equal(mesh.visible, true);
  },
});
// The shared graph warm draws the staged sprites: zero vertices, one instance.
const restore = haze.stageWarmup();
haze.render(renderer, camera);
restore();
assert.equal(draws, 1);
assert.deepEqual(geometry.drawRange, { start: 2, count: 9 });
assert.equal(geometry.instanceCount, 7);
assert.equal(mesh.visible, false);
assert.equal(haze._live, false);
geometry.dispose();
material.dispose();
console.log('haze native zero-range warmup staging and restoration passed');
