import assert from 'node:assert/strict';

import * as THREE from 'three';
import type NodeBuilder from 'three/src/nodes/core/NodeBuilder.js';
import { uniform } from 'three/tsl';
import { EnvironmentNode, MeshStandardNodeMaterial, type Renderer } from 'three/webgpu';

import type { Agent } from '../../src/ai/agent.ts';
import { AiSystem } from '../../src/ai/index.ts';
import { FxSystem } from '../../src/fx/index.ts';
import { Health } from '../../src/player/health.ts';
import { PlayerSystem } from '../../src/player/index.ts';
import { RenderSystem } from '../../src/render/index-webgpu.ts';
import { IndirectLighting } from '../../src/render/indirect-webgpu.ts';
import { LampShadows } from '../../src/render/lamp-shadows.ts';
import { SCENE_LUX } from '../../src/sky/atmosphere.ts';
import { Celestial } from '../../src/sky/celestial.ts';
import { SkySystem } from '../../src/sky/index.ts';
import { CLOCK } from '../../src/sky/tuning.ts';
import { WorldSystem } from '../../src/world/index.ts';
import { tickStreetlightOutage } from '../../src/world/lighting.ts';
import { testSoldier } from '../lib/agent-fixture.ts';
import { createTestContext } from '../lib/context.ts';
import { fixture } from '../lib/fixture.ts';
import { captureMethod } from '../lib/render-fixture.ts';

const state = { elapsed: -1 };
assert.equal(tickStreetlightOutage(state, 1, 20.99), 1);
assert.equal(state.elapsed, -1);
assert.equal(tickStreetlightOutage(state, 1 / 60, 21), 1);
assert.equal(state.elapsed, 0);
assert.equal(tickStreetlightOutage(state, 0.4, 21), 0, 'flicker drops power');
assert.equal(tickStreetlightOutage(state, 0.35, 21), 1, 'flicker restores power');
assert.equal(tickStreetlightOutage(state, 2.1 - state.elapsed, 21), 0);
assert.equal(tickStreetlightOutage(state, 0, 21), 0, 'pause does not age outage');
assert.equal(tickStreetlightOutage(state, 89.99, 23), 0);
// The camera brightens the dark for a minute and a half; lamps must not return at full power.
let power = tickStreetlightOutage(state, 0.02, 23);
assert.ok(power > 0 && power < 0.01, 'lamps restart faint');
for (let i = 0; i < 16; i++) {
  const next = tickStreetlightOutage(state, 0.5, 23);
  assert.ok(next > power || next === 1);
  assert.ok(Math.log2(next / power) < 1, 'warm-up stays within the camera adaptation rate');
  power = next;
}
assert.equal(power, 1, 'lamps recover fully');
assert.equal(tickStreetlightOutage(state, 1600, 21), 1, 'next night does not retrigger');

// Clock update uses scaled dt, wraps midnight, and stops on death.
const playerHealth = new Health(createTestContext(), null);
const player = fixture<PlayerSystem>({
  get dead(): boolean {
    return playerHealth.dead;
  },
});
const ctx = createTestContext({ providers: { player } });
let sunAltitude = 1;
const sky = fixture<SkySystem>({
  update: captureMethod(SkySystem.prototype, 'update'),
  _skyDirty: false,
  _envDirty: false,
  hour: CLOCK.startHour,
  clockRunning: true,
  get sunAltitude(): number {
    return sunAltitude;
  },
  shared: fixture<SkySystem['shared']>({
    uCloudParams: uniform(new THREE.Vector4()),
    uStarParams: uniform(new THREE.Vector4()),
  }),
  cloudShadowAt: (): number => 1,
  _cloudOcclusion: 1,
  _envAge: 0,
  _applyLightIntensities(): void {},
  _updateCelestial(): void {},
});
sky.update(0, ctx);
assert.equal(sky.hour, 16.5, 'pause/shop scaled dt freezes clock');
sky.update(480, ctx);
assert.ok(Math.abs(sky.hour - 19.71) < 1e-10, 'eight minutes of daylight before sunset');
sunAltitude = -1;
sky.update(300, ctx);
assert.ok(Math.abs(sky.hour - 4.29) < 1e-10, 'five minutes of night, across midnight');
playerHealth.dead = true;
const held = sky.hour;
sky.update(100, ctx);
assert.equal(sky.hour, held);
playerHealth.dead = false;
sky.clockRunning = false;
sky.update(100, ctx);
assert.equal(sky.hour, held, 'captures and Training hold explicit time');

// Adaptation runs in stops even when a doorway changes the target by orders of magnitude.
for (const target of [0.001, 100000]) {
  const eye = fixture<RenderSystem>({
    _meterReady: true,
    _exposure: 1,
    _exposureTarget: target,
    _meterElapsed: 0,
  });
  RenderSystem.prototype._updateExposure.call(eye, 0);
  assert.equal(eye._exposure, 1);
  RenderSystem.prototype._updateExposure.call(eye, 1 / 30);
  const step = Math.log2(eye._exposure);
  assert.equal(Math.sign(step), Math.sign(Math.log2(target)));
  assert.ok(Math.abs(step) < 0.3);
}

// The sensor limit cannot depend on the hour outside. A shaded room can ask
// for more than the former daylight limit; the darkest scene still saturates
// at the existing night sensor limit, rather than lifting its mesopic key.
for (const [luminance, expected] of [
  [1e-9, 128000],
  [1e-4, null],
] as const) {
  const r = fixture<RenderSystem>({
    _meterReady: false,
    _meterPass: fixture<NonNullable<RenderSystem['_meterPass']>>({
      sample: (): Promise<number> => Promise.resolve(luminance),
    }),
  });
  await RenderSystem.prototype._meter.call(r);
  if (expected) assert.equal(r._exposureTarget, expected);
  else assert(r._exposureTarget > 5 && r._exposureTarget < 128000);
}

// Zero owned directional light is authoritative: no daytime fallback.
const skyLights = new SkySystem();
const { sunLight: sun, moonLight: moon } = skyLights;
const keyProxy = new THREE.DirectionalLight();
skyLights._cloudOcclusion = 0.5;
skyLights.shared = fixture<SkySystem['shared']>({
  uKeyDir: uniform(skyLights.keyDirection),
  uKeyIrr: uniform(new THREE.Vector3()),
});
const providers = { sky: skyLights };
const lightingCtx = createTestContext({ providers });
// A shared material must not accumulate lighting hooks or retain former sessions.
const shared = new MeshStandardNodeMaterial();
shared.envNode = uniform(new THREE.Vector3());
const gameRenderer = fixture<Renderer>({});
const environment = (renderer: Renderer): unknown =>
  shared.setupEnvironment(fixture<NodeBuilder>({ renderer, camera: lightingCtx.viewCamera }))
    ?.constructor;
/* oxlint-disable typescript/unbound-method -- comparing hook identity, never invoking it. */
const original = shared.setupEnvironment;
for (let i = 0; i < 2; i++) {
  const fill = new IndirectLighting(lightingCtx, gameRenderer);
  fill.patch(shared);
  assert.notEqual(shared.setupEnvironment, original);
  assert.notEqual(environment(gameRenderer), EnvironmentNode);
  // The market preview's renderer shares view materials, not the game's lighting field.
  assert.equal(environment(fixture<Renderer>({})), EnvironmentNode);
  fill.dispose();
  assert.equal(shared.setupEnvironment, original);
}
/* oxlint-enable typescript/unbound-method */
const render = fixture<RenderSystem>({
  _syncSun: captureMethod(RenderSystem.prototype, '_syncSun'),
  _key: keyProxy,
});
for (const key of [moon, sun, moon]) {
  key.position.set(key === moon ? -3 : 4, 8, 2);
  skyLights._baseSunIntensity = key === moon ? 0 : 3;
  moon.intensity = key === moon ? 0.03 : 0;
  skyLights._applyLightIntensities();
  assert.equal(skyLights.keyLight, key);
  assert(skyLights.keyDirection.distanceTo(key.position.clone().normalize()) < 1e-12);
  render._syncSun(lightingCtx);
  assert.equal(render._key, keyProxy, 'handoffs retain the shader light identity');
  assert.equal(skyLights.shared.uKeyDir.value, skyLights.keyDirection);
  assert.equal(keyProxy.intensity, key.intensity);
  assert.equal(
    skyLights.shared.uKeyIrr.value.x,
    keyProxy.color.r * keyProxy.intensity,
    'fog uses the same cloud-dimmed key as surfaces'
  );
  assert.deepEqual(keyProxy.color, key.color);
  assert.deepEqual(keyProxy.position, key.position);
}

// At 01:30 an elevated, off-screen soldier can cast a visible moon shadow.
// The same rendered-key sweep protects emergency rollback visibility.
{
  const celestial = new Celestial().setHour(1.5);
  skyLights.celestial = celestial;
  skyLights._placeLight(moon, celestial.moon, 0.026);
  skyLights._baseSunIntensity = 0;
  moon.intensity = 0.03;
  skyLights._applyLightIntensities();
  assert.equal(skyLights.keyLight, moon);
  const key = skyLights.keyDirection.clone();
  const mesh = new THREE.SkinnedMesh(new THREE.BoxGeometry(1, 2, 1), new THREE.MeshBasicMaterial());
  mesh.geometry.computeBoundingSphere();
  mesh.position.set(0, 20, 0);
  mesh.updateMatrixWorld(true);
  const shadow = mesh.position.clone().addScaledVector(key, -20 / key.y);
  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
  camera.position.copy(shadow).add(new THREE.Vector3(0, 2, 6));
  camera.lookAt(shadow);
  camera.updateMatrixWorld(true);
  const a = fixture<Agent>({
    mesh,
    def: { ...testSoldier(), levels: [mesh.geometry, mesh.geometry, mesh.geometry] },
    level: 0,
    position: mesh.position,
    radius: 0.34,
    height: 2,
    alive: true,
  });
  const ai = fixture<AiSystem>({
    _sunDirection: captureMethod(AiSystem.prototype, '_sunDirection'),
    _updateRelevance: captureMethod(AiSystem.prototype, '_updateRelevance'),
    canRollback: captureMethod(AiSystem.prototype, 'canRollback'),
    agents: [a],
    ctx: createTestContext({
      canvas: fixture<HTMLCanvasElement>({ height: 720 }),
      camera,
      providers,
    }),
    phys: fixture<NonNullable<AiSystem['phys']>>({
      staticWorld: fixture<NonNullable<AiSystem['phys']>['staticWorld']>({}),
    }),
    _frustum: new THREE.Frustum(),
    _mvp: new THREE.Matrix4(),
    _sphere: new THREE.Sphere(),
    _sweep: new THREE.Sphere(),
    _sun: new THREE.Vector3(),
  });
  const originalSun = celestial.sun.clone();
  skyLights.keyDirection.copy(originalSun); // negative control: former astronomical direction
  ai._updateRelevance(ai.ctx);
  assert.equal(mesh.castShadow, false, 'sun-only culling loses this moonlit caster');
  skyLights.keyDirection.copy(key);
  ai._updateRelevance(ai.ctx);
  assert.equal(mesh.castShadow, true, 'moon-projected receiver is in the frustum');
  assert.equal(a.lodIrrelevant, false);
  assert.equal(
    ai.canRollback(a, new THREE.Vector3(100, 20, 100)),
    false,
    'visible moon shadow forbids rollback'
  );
  assert.ok(celestial.sun.equals(originalSun), 'AI must not mutate borrowed sky vectors');
  mesh.geometry.dispose();
  mesh.material.dispose();
}

// The key uses the placed light (including its near-horizon clamp), not the
// distinct astronomical sun/moon directions used by sky discs and atmosphere.
skyLights._placeLight(moon, new THREE.Vector3(1, -0.1, 0).normalize(), 0.026);
skyLights._applyLightIntensities();
assert(skyLights.keyDirection.y > 0);
moon.intensity = 0;
skyLights._applyLightIntensities();
render._syncSun(lightingCtx);
assert.equal(render._key.intensity, 0, 'zero owned key stays dark');
assert.equal('sun' in render, false);
skyLights.keyLight = moon;
sun.intensity = 3;

// FX runs before render synchronization: emitted data must use this tick's
// authored key, not the previous draw's proxy value.
const viewLayer = (): FxSystem['viewLit'] =>
  fixture<FxSystem['viewLit']>({
    uniforms: fixture<FxSystem['viewLit']['uniforms']>({
      uSunDir: uniform(new THREE.Vector3()),
      uUpView: uniform(new THREE.Vector3()),
    }),
  });
const fx = fixture<FxSystem>({
  _syncLighting: captureMethod(FxSystem.prototype, '_syncLighting'),
  _pushLighting(): void {},
  layers: [],
  viewAdd: viewLayer(),
  viewLit: viewLayer(),
  ctx: createTestContext(),
  _sunView: new THREE.Vector3(),
  _sunCol: new THREE.Vector3(),
  _ambTop: new THREE.Vector3(),
  _ambBot: new THREE.Vector3(),
  _upView: new THREE.Vector3(),
});
const fxCtx = createTestContext({ camera: ctx.camera, providers });
keyProxy.intensity = 4.3;
fx._syncLighting(fxCtx);
assert.equal(fx._sunFactor, 0, 'dark authored key wins over stale bright proxy');
skyLights.keyLight = sun;
fx._syncLighting(fxCtx);
assert.equal(fx._sunFactor, sun.intensity / 4.3);
assert.equal(fx._sunCol.x, sun.color.r * sun.intensity);

// Power changes affect lamps and their emissive lenses, never interior bulbs.
const lens = new MeshStandardNodeMaterial({ emissive: 0xffffff });
const nightCtx = createTestContext({ providers: { sky: fixture<SkySystem>({ sunAltitude: -1 }) } });
const world = fixture<WorldSystem>({
  setStreetlightPower: captureMethod(WorldSystem.prototype, 'setStreetlightPower'),
  updatePracticalLights: captureMethod(WorldSystem.prototype, 'updatePracticalLights'),
  ctx: nightCtx,
  root: new THREE.Group(),
  practicals: [],
  _material: (): typeof lens => lens,
});
WorldSystem.prototype._addLights.call(world, [
  {
    kind: 'street',
    color: [1, 0.5, 0.2],
    position: [0, 3, 0],
    range: 12,
    dayCd: 0,
    nightCd: 250,
  },
  { kind: 'interior', color: [1, 1, 1], position: [4, 2, 0], range: 8, dayCd: 64, nightCd: 64 },
]);
const [{ light: lamp }, { light: bulb }] = world.practicals;
assert.ok(lamp instanceof THREE.SpotLight, 'street lamp builds a SpotLight');
assert.ok(bulb instanceof THREE.PointLight, 'interior bulb builds a PointLight');
assert.ok(
  Math.abs(lamp.color.r * 0.2126 + lamp.color.g * 0.7152 + lamp.color.b * 0.0722 - 1) < 1e-12
);
world.setStreetlightPower(1);
assert.equal(lamp.intensity, 250 / SCENE_LUX);
assert.equal(lens.emissiveIntensity, 900 / SCENE_LUX);
assert.equal(bulb.intensity, 64 / SCENE_LUX);
world.setStreetlightPower(0);
assert.equal(lamp.intensity, 0);
assert.equal(lens.emissiveIntensity, 0);
assert.equal(bulb.intensity, 64 / SCENE_LUX);
assert.equal(lamp.visible, true, 'power cut does not remove a shader light slot');
world.setStreetlightPower(1);
assert.equal(lamp.intensity, 250 / SCENE_LUX);

// A wall 5 m along +X stops a street lamp's light behind it and nowhere else.
{
  // A hard hemisphere cone isolates occlusion from the cone falloff.
  const street = new THREE.SpotLight(0xffffff, 1, 22, Math.PI / 2, 0, 2);
  street.position.set(0, 5, 0);
  const narrow = street.clone();
  narrow.angle = Math.PI / 4;
  const shadows = new LampShadows([street, narrow], (origin, direction, far): number => {
    const t = direction.x > 0 ? (5 - origin.x) / direction.x : far;
    const ground = direction.y < 0 ? -origin.y / direction.y : far;
    return Math.min(far, t, ground);
  });
  assert.equal(street.castShadow, true);
  assert.ok(street.shadow.shadowNode, 'attaches a custom shadow node without a shadow map');
  const at = (x: number, y: number, z: number): number =>
    shadows.visibility(street, new THREE.Vector3(x, y, z));
  assert.equal(at(-9, 4, 2), 1, 'open air is lit');
  assert.equal(at(4.9, 3, 0), 1, 'the wall itself is lit');
  assert.equal(at(-14, 0, 6), 1, 'a grazing street does not shadow itself');
  assert.ok(at(5.5, 3, 0) < 0.1, 'behind the wall only a bounce remains');
  assert.ok(at(9, 1, 4) < 0.1);
  assert.equal(at(0, 6, 0), 0, 'nothing above a lamp is lit');
  assert.equal(shadows.visibility(narrow, new THREE.Vector3(-1, 1, 0)), 1);
  assert.equal(shadows.visibility(narrow, new THREE.Vector3(-9, 1, 0)), 0, 'the cone cuts off');
  assert.equal(shadows.visibility(new THREE.PointLight(), new THREE.Vector3(9, 1, 4)), 1);
}

console.log('day/night, outage and dark-sky authority smoke passed');
