import { test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import { addArmBloodCoordinates, createArmBlood } from '../../src/weapons/arm-blood.ts';

test('arm blood is deterministic and localized', (): void => {
  const blood = createArmBlood();
  const again = createArmBlood();
  assert.deepEqual(blood.image.data, again.image.data, 'mask is deterministic');
  const { data, width, height } = blood.image;
  assert(data);
  let stained = 0,
    clean = 0,
    wet = 0,
    mottled = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const alpha: number = data[(y * width + x) * 4];
      if (alpha > 32) stained++;
      if (alpha === 0) clean++;
      const i = (y * width + x) * 4;
      if (data[i + 2] > 32) {
        wet++;
        assert(alpha > 180, 'wet deposits only occur in dense blood');
      }
      if (alpha > 200 && data[i + 1] > 32 && data[i + 1] < 220) mottled++;
      if (((y + 0.5) / height) * 0.64 < 0.025)
        assert.equal(alpha, 0, 'glove/cuff stitching stays clean');
    }
  }
  assert(
    stained > width * height * 0.15 && stained < width * height * 0.6,
    'stains are localized, not a flat tint'
  );
  assert(clean > width * height * 0.35, 'substantial clean cloth remains');
  assert(wet > 0 && wet < stained * 0.75, 'wet highlights are sparse, not a glossy sleeve coating');
  assert(mottled > stained * 0.2, 'dense stains retain varied clot/soak colour');
  const source = new THREE.SkinnedMesh(new THREE.BufferGeometry());
  source.geometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute([0.03, 0.01, 0.1, -0.03, 0.02, 0.4], 3)
  );
  source.updateMatrixWorld(true);
  const left = source.geometry.clone(),
    right = source.geometry.clone();
  addArmBloodCoordinates(left, source, -1);
  addArmBloodCoordinates(right, source, 1);
  const coords = [...left.getAttribute('color').array];
  assert.notDeepEqual(coords, [...right.getAttribute('color').array], 'arms get distinct stains');
  const [x, y, z] = coords,
    angle = Math.atan2(0.01, 0.03);
  assert(Math.abs(Math.atan2(y - 0.5, x - 0.5) - angle) < 1e-6, 'the angle round the sleeve');
  assert(Math.abs(z * 0.64 - 0.1) < 1e-6, 'metres from the wrist');
});
