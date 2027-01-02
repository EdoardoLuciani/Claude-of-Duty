import { test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import type { Agent } from '../../src/ai/agent.ts';
import { AiSystem } from '../../src/ai/index.ts';
import { FxSystem } from '../../src/fx/index.ts';
import { LightPool } from '../../src/fx/lights.ts';
import { SCENE_LUX } from '../../src/sky/atmosphere.ts';
import { Celestial } from '../../src/sky/celestial.ts';
import { SkySystem } from '../../src/sky/index.ts';
import { WorldSystem } from '../../src/world/index.ts';
import { tickStreetlightOutage } from '../../src/world/lighting.ts';
import { testSoldier } from '../lib/agent-fixture.ts';
import { createTestContext } from '../lib/context.ts';
import { fixture } from '../lib/fixture.ts';
import { initializePlayer } from '../lib/player-fixture.ts';

test('day, night, outage and dark-sky lighting', async (): Promise<void> => {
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
  const player = initializePlayer(createTestContext());
  const ctx = createTestContext({ providers: { player } });
  const sky = new SkySystem();
  let sunAltitude = 1;
  Object.defineProperty(sky, 'sunAltitude', { get: (): number => sunAltitude });
  sky.clockRunning = true;
  sky._bakeSky = sky._bakeEnv = sky['refreshHeavens'] = (): void => {};
  sky.cloudShadowAt = (): number => 1;
  sky._applyLightIntensities = sky._updateCelestial = (): void => {};
  sky.update(0, ctx);
  assert.equal(sky.hour, 16.5, 'pause/shop scaled dt freezes clock');
  sky.update(480, ctx);
  assert.ok(Math.abs(sky.hour - 19.71) < 1e-10, 'eight minutes of daylight before sunset');
  sunAltitude = -1;
  sky.update(300, ctx);
  assert.ok(Math.abs(sky.hour - 4.29) < 1e-10, 'five minutes of night, across midnight');
  player.health.dead = true;
  const held = sky.hour;
  sky.update(100, ctx);
  assert.equal(sky.hour, held);
  player.health.dead = false;
  sky.clockRunning = false;
  sky.update(100, ctx);
  assert.equal(sky.hour, held, 'captures and Training hold explicit time');

  // Zero owned directional light is authoritative: no daytime fallback.
  const skyLights = new SkySystem();
  const { sunLight: sun, moonLight: moon } = skyLights;
  skyLights._cloudOcclusion = 0.5;
  const providers = { sky: skyLights };
  for (const key of [moon, sun, moon]) {
    key.position.set(key === moon ? -3 : 4, 8, 2);
    skyLights._baseSunIntensity = key === moon ? 0 : 3;
    moon.intensity = key === moon ? 0.03 : 0;
    skyLights._applyLightIntensities();
    assert.equal(skyLights.keyLight, key);
    assert(skyLights.keyDirection.distanceTo(key.position.clone().normalize()) < 1e-12);
  }

  // At 01:30 an elevated, off-screen soldier can cast a visible moon shadow.
  // The same rendered-key sweep protects emergency rollback visibility.
  {
    const celestial = new Celestial().setHour(1.5);
    skyLights.celestial = celestial;
    skyLights._placeLight(moon, celestial.moon, 0.026);
    skyLights._applyLightIntensities();
    assert.equal(skyLights.keyLight, moon);
    const key = skyLights.keyDirection.clone();
    const mesh = new THREE.SkinnedMesh(
      new THREE.BoxGeometry(1, 2, 1),
      new THREE.MeshBasicMaterial()
    );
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
      height: 2,
      alive: true,
    });
    const ai = new AiSystem();
    ai.agents = [a];
    ai.ctx = createTestContext({
      canvas: fixture<HTMLCanvasElement>({ height: 720 }),
      camera,
      providers,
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
  assert.equal(skyLights.keyLight.intensity, 0, 'zero owned key stays dark');
  sun.intensity = 3;

  const fx = new FxSystem();
  const fxCtx = createTestContext({ camera: ctx.camera, providers });
  fx.lights = new LightPool(fxCtx.scene, 1);
  fx.ambience = fixture<FxSystem['ambience']>({ update(): void {} });
  skyLights.keyLight = moon;
  fx.update(0, fxCtx);
  assert.equal(fx._sunFactor, 0, 'dark key');
  skyLights.keyLight = sun;
  fx.update(0, fxCtx);
  assert(Math.abs(fx._sunFactor - sun.intensity / 4.3) < 1e-12);

  // Power changes affect lamps and their emissive lenses, never interior bulbs.
  const lens = new THREE.MeshStandardMaterial({ emissive: 0xffffff });
  const world = new WorldSystem();
  world.root = new THREE.Group();
  world._material = (): typeof lens => lens;
  world._addLights([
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
  const setPower = (power: number): void => {
    world._streetlightPower = power;
    world.updatePracticalLights(-1);
  };
  setPower(1);
  assert.equal(lamp.intensity, 250 / SCENE_LUX);
  assert.equal(lens.emissiveIntensity, 900 / SCENE_LUX);
  assert.equal(bulb.intensity, 64 / SCENE_LUX);
  setPower(0);
  assert.equal(lamp.intensity, 0);
  assert.equal(lens.emissiveIntensity, 0);
  assert.equal(bulb.intensity, 64 / SCENE_LUX);
  assert.equal(lamp.visible, true, 'power cut does not remove a shader light slot');
  setPower(1);
  assert.equal(lamp.intensity, 250 / SCENE_LUX);
});
