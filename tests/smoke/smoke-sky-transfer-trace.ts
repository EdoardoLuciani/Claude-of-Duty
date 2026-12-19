import assert from 'node:assert/strict';

import { BoxGeometry, BufferGeometry, Float32BufferAttribute, Group, Matrix4, Mesh } from 'three';

import { HOURS } from '../../src/core/sky-transfer-grid.ts';
import { chartKey, CLIPPED } from '../../src/core/sky-transfer-grid.ts';
import { REFLECTANCE } from '../../src/physics/diffuse-reflectance.ts';
import { makeHitRecord } from '../../src/physics/math.ts';
import { MASK } from '../../src/physics/surfaces.ts';
import { apertureSky } from '../../tools/worldgen/transfer-aperture.ts';
import {
  emitterFootprints,
  makeAtlas,
  POINT_STRIDE,
  footprintPreparer,
  NORMAL_BIAS,
} from '../../tools/worldgen/transfer-atlas.ts';
import { chartNodes } from '../../tools/worldgen/transfer-charts.ts';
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
const support = supportTracer(world, new Matrix4().elements, makeRayTree(world));
const slit = support(2, 0, 1, 0, 0, 1, 0),
  inside = support(2, 0.1, 1, 0, 0, 1, 0);
assert((slit & 15) / 14 >= 0.03 && ((slit >> 4) & 15) / 14 >= 0.09);
assert(
  ((slit >> 4) & 15) / 14 < 0.2 && slit >>> 8 === 255,
  'only the across-slit directions are clipped'
);
assert((inside & 15) === 0, 'back-face exit may not prolong a receiver through the thin wall');

// The incomplete cell belongs to a single triangle, not a two-triangle
// box. Its two off-mesh addresses must resolve to points on this sheet.
const triangle = new BufferGeometry().setAttribute(
  'position',
  new Float32BufferAttribute([-0.1, 0.2, -0.1, -0.1, 0.2, 1.3, 0.85, 0.2, -0.1], 3)
);
const sheet = new Group().add(new Mesh(triangle)),
  sheetWorld = physicsFor(sheet).staticWorld,
  corners = chartNodes(
    sheetWorld,
    new Matrix4().elements,
    [-1, 0, -1, 2, 1, 2],
    [],
    makeRayTree(sheetWorld)
  );
for (const v of [0, 1]) {
  const clipped = corners.find((q): boolean => q.key === chartKey(2, 0, 4, v * 4));
  assert(
    clipped && clipped.x <= 0.851 && Math.abs(clipped.y - 0.203) < 1e-5,
    'cut cell must gather on the triangle, not at its exterior lattice address'
  );
}
// A fold narrower than the refined chart pitch. The flat-side lattice ray
// misses the sloped facet, but its shared edge lets that facet fill the gap
// with its own irradiance sample (not a binding to the flat-side sample).
const a = [-0.1, 0.3, -0.2],
  b = [0.16, 0.3, 0.2],
  c = [0.25, 0.25, -0.2],
  d = [-0.25, 0.32, 0.2];
const fold = new BufferGeometry().setAttribute(
  'position',
  new Float32BufferAttribute([...a, ...b, ...c, ...a, ...d, ...b], 3)
);
const folded = physicsFor(new Group().add(new Mesh(fold))).staticWorld,
  region = [-1, 0, -1, 1, 1, 1] as const,
  hits = chartNodes(
    folded,
    new Matrix4().elements,
    [...region],
    [[...region]],
    makeRayTree(folded)
  ),
  atOrigin = hits.filter((q): boolean => q.key === chartKey(2, 0, 0, 0));
assert(
  atOrigin.some((q): boolean => !(q.surface & CLIPPED)),
  'keep the actual lattice hit'
);
const slope = atOrigin.find((q): boolean => !!(q.surface & CLIPPED));
assert(slope && !slope.source, 'the extrapolated plane needs its own trace');
assert(
  folded.raycast(slope.x, slope.y, slope.z, -slope.nx, -slope.ny, -slope.nz, 0.01, MASK.SIGHT, hit)
);
assert(hit.nx > 0.1 && Math.abs(hit.nx - slope.nx) < 1e-6, 'trace on the sloped facet');

// A horizontal slit much narrower than one degree. For the front-facing
// receiver its projected solid angle is integral[z²/r⁴ dx dy]. Translate
// the slit vertically: a fixed elevation lattice can miss it altogether.
const room = new Group();
function slab(x: number, y: number, z: number, w: number, h: number, d: number): void {
  const mesh = new Mesh(new BoxGeometry(w, h, d));
  mesh.position.set(x, y, z);
  room.add(mesh);
}
slab(0, 1.5, 0, 3.01, 0.001, 3.01);
slab(-1.5, 0, 0, 0.001, 3, 3.01);
slab(1.5, 0, 0, 0.001, 3, 3.01);
slab(0, 0, -1.5, 3.01, 3, 0.001);
const slitY = 0.31,
  gap = 0.006,
  zFront = 1.5;
slab(0, (slitY - 1.5) / 2, zFront, 3, slitY + 1.5, 0.0001);
slab(0, (slitY + gap + 1.5) / 2, zFront, 3, 1.5 - slitY - gap, 0.0001);
const aperture = apertureSky(makeRayTree(physicsFor(room).staticWorld)),
  bins = new Float64Array(5 * 512);
for (const y of [0, 0.06, 0.1]) {
  assert(aperture(new Float32Array([0, y, 0, 0, 0, 1]), 0, bins));
  let exact = 0,
    mass = 0;
  for (let i = 0; i < 256; i++) {
    const x = 3 * ((i + 0.5) / 256 - 0.5);
    exact +=
      ((3 / 256) * gap * zFront ** 2) / (x * x + zFront ** 2 + (slitY + gap / 2 - y) ** 2) ** 2;
  }
  for (let k = 3; k < bins.length; k += 5) mass += bins[k];
  assert(Math.abs(mass / exact - 1) < 0.025, `slit: ${mass} vs ${exact}`);
}
aperture(new Float32Array([0, 0, 0, 0, 0, -1]), 0, bins);
assert(
  bins.every((v): boolean => v === 0),
  'closed hemisphere must not inherit the preceding sky fit'
);
