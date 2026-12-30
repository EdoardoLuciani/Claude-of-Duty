import assert from 'node:assert/strict';

import * as THREE from 'three';

import type { EventWeapon } from '../../src/core/events.ts';
import { Rng } from '../../src/core/rng.ts';
import { DecalSystem } from '../../src/fx/decals.ts';
import type { FxSystem } from '../../src/fx/index.ts';
import { LightPool } from '../../src/fx/lights.ts';
import { muzzleFlash } from '../../src/fx/muzzle.ts';
import { ParticleLayer, resetSpawn } from '../../src/fx/particles.ts';
import { ShellSystem } from '../../src/fx/shells.ts';
import { StaticWorld } from '../../src/physics/bvh.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import type { RenderSystem } from '../../src/render/index-webgpu.ts';
import { createTestContext } from '../lib/context.ts';
import { fixture } from '../lib/fixture.ts';
import { addBox } from '../lib/static-world.ts';

// Evicting one permanent mark must keep the batch visible until the last one goes.
const atlas = new THREE.Texture();
const marks = new DecalSystem({ capacity: 8, albedo: atlas, normal: atlas, orm: atlas });
assert(marks.mesh.receiveShadow, 'marks in a dark room must not catch light through its walls');
const mark = {
  point: new THREE.Vector3(),
  normal: new THREE.Vector3(0, 1, 0),
  size: 0.18,
  tile: 0,
  now: 0,
  life: Infinity,
  roll: 0,
  fade: 0.72,
  opacity: 1,
  maxAngle: 62,
  depth: 0.08,
  flip: false,
  mask: 0xffff,
  world: new StaticWorld(),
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

// For the same sub-frame shot, doubling the shutter interval halves both the
// emitted luminance and the spill. In particular, the bright heart is no exception.
// Suppressed rifles emit less luminous intensity and spill than unsuppressed ones.
// Dark-adapted, the displayed flash is capped: a doubled camera gain halves every layer.
function pulse(
  dt: number,
  weapon: EventWeapon = null,
  cameraGain = 1
): { amplitudes: number[]; spriteFlux: number } {
  const ctx = createTestContext();
  ctx.time.dt = dt;
  const lights = new LightPool(ctx.scene, 1);
  const amplitudes: number[] = [];
  let spriteFlux = 0;
  muzzleFlash(
    fixture<FxSystem>({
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
      haze: (): void => {},
    }),
    { origin: new THREE.Vector3(), dir: new THREE.Vector3(0, 0, -1), weapon },
    true
  );
  amplitudes.push(lights.lights[0].light.intensity);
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
assert.deepEqual(pulse(1 / 60, null, 0.3).amplitudes, nominal.amplitudes, 'daylight uncapped');
const night = pulse(1 / 60, null, 20_000);
pulse(1 / 60, null, 40_000).amplitudes.forEach((v, i): void => {
  assert(night.amplitudes[i] < nominal.amplitudes[i]);
  assert.equal(2 * v, night.amplitudes[i]);
});
const suppressed = pulse(1 / 60, { id: 'rifle', muzzleGas: 'trapped' });
assert(
  suppressed.amplitudes.at(-1)! < nominal.amplitudes.at(-1)!,
  'suppressed muzzle emits less spill'
);
assert(
  pulse(1 / 60, { id: 'rifle', muzzleGas: 'trapped' }, 20_000).spriteFlux < night.spriteFlux * 0.25,
  'suppressed muzzle sprites stay much dimmer under the night cap'
);
assert(
  suppressed.spriteFlux < nominal.spriteFlux * 0.25,
  'suppressed muzzle sprites emit much less total luminous intensity'
);
const ported = pulse(1 / 60, { id: 'rifle', muzzleGas: 'ported' });
assert(ported.amplitudes.at(-1)! > nominal.amplitudes.at(-1)!, 'a brake spills more light');
const portedNight = pulse(1 / 60, { id: 'rifle', muzzleGas: 'ported' }, 20_000);
// Sprite sizes are random per lobe, so only the candela budget is exact.
assert.equal(portedNight.amplitudes.at(-1), night.amplitudes.at(-1), 'night cap holds a brake');
assert(Math.abs(portedNight.spriteFlux / night.spriteFlux - 1) < 0.05);

// Each casing recording holds the whole tumble: play one, for the surface it lands on.
const physics = new PhysicsSystem();
addBox(physics, [0, -0.5, 0, 6, 1, 6], 'sand');
const landings: string[] = [];
let contacts = 0;
const shells = new ShellSystem(
  fixture<FxSystem>({
    rng: new Rng(1),
    physics,
    audioPing: (_x, _y, _z, _gain, surface): number => landings.push(surface),
    emitLit: (): number => contacts++,
  })
);
shells.spawn(new THREE.Vector3(0, 1.5, 0), new THREE.Vector3(1, 1, 0), {});
for (let i = 0; i < 240; i++) physics.bodies.step(1 / 120);
assert(contacts > 1, 'the casing bounces');
assert.deepEqual(landings, ['sand']);

// A real particle layer verifies bounded slot reuse, exact packing and upload/expiry lifecycle.
const texture = new THREE.Texture();
const layer = new ParticleLayer({ capacity: 16, mode: 'additive', atlas: texture, renderOrder: 0 });
const defaults = { ...resetSpawn(0) };
for (let i = 0; i < 18; i++) {
  const spawn = { ...defaults, x: i, life: 0, delay: 0.25, flags: 2 };
  assert.equal(layer.emit(spawn, 2), i % 16);
}
assert.equal(layer.cursor, 2);
assert.equal(layer.expireAt, 2.266);
assert.deepEqual(
  Array.from(layer.array.slice(0, layer.ibuf.stride)),
  [
    16, 0, 0, 0.2, 0, 0, 0, 0.3, 2.25, 62.5, 1.4, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0.4, 1,
    1, 0, 1, 0, 2,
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
console.log('[fx-recipes] particle packing, slot reuse and upload/expiry lifecycle passed');
