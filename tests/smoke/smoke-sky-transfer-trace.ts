import assert from 'node:assert/strict';

import { BoxGeometry, Group, Matrix4, Mesh } from 'three';

import { makeHitRecord } from '../../src/physics/math.ts';
import { MASK } from '../../src/physics/surfaces.ts';
import { HOURS } from '../../tools/lib/transfer-constants.ts';
import {
  emitterFootprints,
  makeAtlas,
  POINT_STRIDE,
  footprintPreparer,
  NORMAL_BIAS,
  REFLECTANCE,
} from '../../tools/worldgen/transfer-atlas.ts';
import { firstHit, makeRayTree } from '../../tools/worldgen/transfer-ray-tree.ts';
import { shadowRaster } from '../../tools/worldgen/transfer-shadow.ts';
import { supportTracer } from '../../tools/worldgen/transfer-support.ts';
import { physicsFor } from '../lib/nav240/fixtures.ts';

// Facing plates with a sub-tile slit. A single depth (or one sample per emitter)
// cannot recover the partial shadow on the floor underneath.
const scene = new Group();
for (const [x, y, width] of [
  [0, 0, 4],
  [-0.53, 1, 1],
  [0.59, 1, 1],
]) {
  const plate = new Mesh(new BoxGeometry(width, 0.08, 2));
  plate.position.set(x, y, 0);
  scene.add(plate);
}
const world = physicsFor(scene).staticWorld,
  atlas = makeAtlas(world),
  samples = emitterFootprints(atlas);
const prepare = footprintPreparer(world, atlas, samples);
for (let t = 0; t < world.triCount; t++) prepare(t);
const dirs = Float32Array.from([0.6, 0.8, 0, -0.6, -0.8, 0]);
const range = 1000;
const raster = shadowRaster(world, atlas, samples, dirs),
  nearest = firstHit(makeRayTree(world), range);
const hit = makeHitRecord(),
  result = { back: false, distance: 0, triangle: 0 };
let partial = 0;
for (let h = 0; h < 2; h++) {
  raster(h);
  const dx = dirs[3 * h],
    dy = dirs[3 * h + 1],
    dz = dirs[3 * h + 2];
  for (let tr = 0; tr < world.triCount; tr++) {
    const n = 3 * tr,
      nx = world.nrm[n],
      ny = world.nrm[n + 1],
      nz = world.nrm[n + 2],
      cos = dx * nx + dy * ny + dz * nz;
    // Ray oracle for transfer-shadow.ts: same normal offset and Lambertian irradiance.
    const bias = cos < 0 ? -NORMAL_BIAS : NORMAL_BIAS,
      l = tr * 6,
      start = atlas.layouts[l + 5],
      end = start + atlas.layouts[l + 3] * atlas.layouts[l + 4];
    for (let s = start; s < end; s++) {
      const id = atlas.address[s];
      if (id < 0) continue;
      let visible = 0;
      for (let i = 0; i < samples.counts[id]; i++) {
        const k = id * POINT_STRIDE + i * 4,
          pts = samples.points;
        const x = pts[k] + bias * nx,
          y = pts[k + 1] + bias * ny,
          z = pts[k + 2] + bias * nz;
        const blocked = world.raycast(x, y, z, dx, dy, dz, range, MASK.SIGHT, hit);
        assert.equal(nearest(x, y, z, dx, dy, dz, result), blocked);
        if (blocked) {
          assert.equal(result.back, !hit.frontFace);
          assert(Math.abs(result.distance - hit.t) < 1e-6);
        } else visible += pts[k + 3];
      }
      if (visible > 0.01 && visible < 0.99 && Math.abs(cos) > 0.1) partial++;
      const expected = (visible * Math.abs(cos) * REFLECTANCE[world.surface[tr]]) / Math.PI;
      assert(Math.abs(atlas.radiance[(2 * id + Number(cos < 0)) * HOURS + h] - expected) < 0.00005);
    }
  }
}
assert(partial > 0, 'fixture must resolve partially shadowed footprints');

// A tangent interpolation ray may reach the lip of the slit from free space,
// but not carry light through the back of its neighbouring plate.
const support = supportTracer(world, new Matrix4().elements);
const slit = support(2, 0, 1, 0, 0, 1, 0),
  inside = support(2, 0.1, 1, 0, 0, 1, 0);
assert((slit & 15) / 14 >= 0.03 && ((slit >> 4) & 15) / 14 >= 0.09);
assert(
  ((slit >> 4) & 15) / 14 < 0.2 && slit >>> 8 === 255,
  'only the across-slit directions are clipped'
);
assert((inside & 15) === 0, 'back-face exit may not prolong a receiver through the thin wall');
