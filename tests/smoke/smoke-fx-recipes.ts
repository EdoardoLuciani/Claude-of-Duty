import assert from 'node:assert/strict';

import * as THREE from 'three';

import { DecalSystem } from '../../src/fx/decals.ts';
import { LightPool } from '../../src/fx/lights.ts';
import { muzzleFlash } from '../../src/fx/muzzle.ts';
import { disposeQuadSource, ParticleLayer, resetSpawn } from '../../src/fx/particles.ts';
import type { RenderSystem } from '../../src/render/index-webgpu.ts';
import type { MuzzleGas } from '../../src/weapons/attachment-rules.ts';
import { createTestContext } from '../lib/context.ts';
import { fixture } from '../lib/fixture.ts';

// Evicting one permanent mark must keep the batch visible until the last one goes.
const atlas = new THREE.Texture();
const marks = new DecalSystem({ capacity: 8, cols: 4, albedo: atlas, normal: atlas, orm: atlas });
assert(marks.mesh.receiveShadow, 'marks in a dark room must not catch light through its walls');
const mark = {
  point: new THREE.Vector3(),
  normal: new THREE.Vector3(0, 1, 0),
  size: 0.18,
  tile: 0,
  now: 0,
  life: Infinity,
};
marks.add(mark);
marks.add(mark);
mark.life = 1;
for (let i = 0; i < marks.capacity - 1; i++) marks.add(mark);
marks.flush(2);
assert(marks.mesh.visible);
marks.add(mark);
marks.flush(2);
assert(!marks.mesh.visible);
marks.dispose();
atlas.dispose();

// For the same sub-frame shot, doubling the shutter interval halves both the
// emitted luminance and the spill. In particular, the bright heart is no exception.
// Suppressed rifles emit less luminous intensity and spill than unsuppressed ones.
// Dark-adapted, the displayed flash is capped: a doubled camera gain halves every layer.
function pulse(
  dt: number,
  weapon?: { muzzleGas?: MuzzleGas },
  cameraGain = 1
): { amplitudes: number[]; spriteFlux: number } {
  const ctx = createTestContext();
  ctx.time.dt = dt;
  const lights = new LightPool(ctx.scene, 1);
  const amplitudes: number[] = [];
  let spriteFlux = 0;
  muzzleFlash(
    fixture<Parameters<typeof muzzleFlash>[0]>({
      ctx,
      rng: ctx.rng,
      pScale: 1,
      lights,
      render: fixture<RenderSystem>({ cameraGain }),
      emitViewAdd: (s): number => {
        spriteFlux += s.i0 * s.size0 * s.size0;
        return amplitudes.push(s.i0);
      },
      emitViewLit: (): number => 0,
      viewFlash: (_x, _y, _z, _r, _g, _b, intensity): void => {
        amplitudes.push(intensity);
      },
      _fromView: (p): THREE.Vector3 => new THREE.Vector3().copy(p),
      haze: (): void => {},
    }),
    { position: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: -1 }, view: true, weapon }
  );
  amplitudes.push(lights.lights[0].light.intensity);
  lights.dispose();
  return { amplitudes, spriteFlux };
}
const nominal = pulse(1 / 60),
  long = pulse(1 / 30);
assert(nominal.amplitudes.length > 2);
assert.equal(nominal.amplitudes.length, long.amplitudes.length);
nominal.amplitudes.forEach((v, i): void => {
  assert(v > 0);
  assert.equal(v, 2 * long.amplitudes[i]);
});
assert.deepEqual(pulse(1 / 60, undefined, 0.3).amplitudes, nominal.amplitudes, 'daylight uncapped');
const night = pulse(1 / 60, undefined, 20_000);
pulse(1 / 60, undefined, 40_000).amplitudes.forEach((v, i): void => {
  assert(night.amplitudes[i] < nominal.amplitudes[i]);
  assert.equal(2 * v, night.amplitudes[i]);
});
const suppressed = pulse(1 / 60, { muzzleGas: 'trapped' });
assert(
  suppressed.amplitudes.at(-1)! < nominal.amplitudes.at(-1)!,
  'suppressed muzzle emits less spill'
);
assert(
  pulse(1 / 60, { muzzleGas: 'trapped' }, 20_000).spriteFlux < night.spriteFlux * 0.25,
  'suppressed muzzle sprites stay much dimmer under the night cap'
);
assert(
  suppressed.spriteFlux < nominal.spriteFlux * 0.25,
  'suppressed muzzle sprites emit much less total luminous intensity'
);
const ported = pulse(1 / 60, { muzzleGas: 'ported' });
assert(ported.amplitudes.at(-1)! > nominal.amplitudes.at(-1)!, 'a brake spills more light');
const portedNight = pulse(1 / 60, { muzzleGas: 'ported' }, 20_000);
// Sprite sizes are random per lobe, so only the candela budget is exact.
assert.equal(portedNight.amplitudes.at(-1), night.amplitudes.at(-1), 'night cap holds a brake');
assert(Math.abs(portedNight.spriteFlux / night.spriteFlux - 1) < 0.05);

// A real particle layer verifies bounded slot reuse, exact packing and upload/expiry lifecycle.
const texture = new THREE.Texture();
const layer = new ParticleLayer({ capacity: 16, mode: 'additive', atlas: texture, cols: 4 });
const defaults = { ...resetSpawn(0) };
try {
  for (let i = 0; i < 18; i++) {
    const spawn = { ...defaults, x: i, life: 0, delay: 0.25, flags: 2 };
    assert.equal(layer.emit(spawn, 2), i % 16);
  }
  assert.equal(layer.highWater, 16);
  assert.equal(layer.cursor, 2);
  assert.equal(layer.expireAt, 2.266);
  assert.deepEqual(
    Array.from(layer.array.slice(0, layer.ibuf.stride)),
    [
      16, 0, 0, 0.2, 0, 0, 0, 0.3, 2.25, 62.5, 1.4, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0.4,
      1, 1, 0, 1, 0, 2,
    ].map(Math.fround)
  );
  layer.flush(2.25);
  assert.equal(layer.geometry.instanceCount, 16);
  assert.equal(layer.mesh.visible, true);
  assert.deepEqual(layer.ibuf.updateRanges, [{ start: 0, count: layer.array.length }]);
  const version = layer.ibuf.version;
  layer.flush(3);
  assert.equal(layer.mesh.visible, false);
  assert.equal(layer.ibuf.version, version, 'time-only frames do not republish slot data');
  // A sub-frame flame must draw at emission and expire before the next 120 Hz frame.
  const flash = { ...defaults, life: 0.005, delay: -0.0003 };
  layer.emit(flash, 3, 0.005);
  layer.flush(3);
  assert.equal(layer.mesh.visible, true);
  layer.flush(3 + 1 / 120);
  assert.equal(layer.mesh.visible, false);
  assert.equal(layer.material.blendSrcAlpha, THREE.ZeroFactor);
  assert.equal(layer.material.blendDstAlpha, THREE.OneFactor);
} finally {
  layer.dispose();
  texture.dispose();
  disposeQuadSource();
}
console.log('[fx-recipes] particle packing, slot reuse and upload/expiry lifecycle passed');
