import { test } from 'bun:test';
import assert from 'node:assert/strict';

import { Container, Text, ViewSystem, WebGPURenderer } from 'pixi.js';
import * as THREE from 'three/webgpu';

import { MARKET_DELAY } from '../../src/market/index.ts';
import { ScoreBar } from '../../src/ui/compass.ts';
import { HealthFx } from '../../src/ui/health.ts';
import { UiSystem } from '../../src/ui/index.ts';
import { Killfeed } from '../../src/ui/killfeed.ts';
import { MarketCountdown } from '../../src/ui/market.ts';
import { PixiAmmoView } from '../../src/ui/pixi-ammo-view.ts';
import { initPixiRenderer } from '../../src/ui/pixi-device.ts';
import { PixiHud } from '../../src/ui/pixi-hud.ts';
import { PixiMinimap } from '../../src/ui/pixi-minimap.ts';
import type { MinimapState } from '../../src/ui/pixi-minimap.ts';
import { setHudTextResolution } from '../../src/ui/pixi-type.ts';
import { Banner, Prompt } from '../../src/ui/prompts.ts';
import { fixture } from '../lib/fixture.ts';
import { captureMethod } from '../lib/render-fixture.ts';
import { createRetainedHud, deleteGlobal, installUiDocument } from '../lib/ui-fixture.ts';

test('the HUD shares the device and lays out at any density', async (): Promise<void> => {
  const restoreDocument = installUiDocument();

  await assert.rejects(
    initPixiRenderer(
      new WebGPURenderer(),
      fixture<THREE.Renderer>({ backend: fixture<THREE.Renderer['backend']>({}) }),
      document.createElement('canvas'),
      1,
      1
    ),
    /requires the initialized WebGPU device/
  );

  // The HUD borrows the game's device instead of requesting its own.
  const descriptors = Object.fromEntries(
    ['navigator', 'GPUDevice', 'devicePixelRatio'].map(
      (k): [string, PropertyDescriptor | undefined] => [
        k,
        Object.getOwnPropertyDescriptor(globalThis, k),
      ]
    )
  );
  const init = captureMethod(WebGPURenderer.prototype, 'init');
  try {
    const device = fixture<GPUDevice>({ adapterInfo: fixture<GPUAdapterInfo>({ vendor: 'test' }) });
    class Device {
      static [Symbol.hasInstance](candidate: unknown): boolean {
        return candidate === device;
      }
    }
    class InitializedBackend extends THREE.WebGPUBackend {
      override device = device;
    }
    const canvas = document.createElement('canvas');
    for (const [key, value] of Object.entries({
      GPUDevice: Device,
      devicePixelRatio: 1,
      navigator: {
        gpu: {
          requestAdapter: async (): Promise<{ info: { vendor: string } }> => ({
            info: { vendor: 'test' },
          }),
        },
      },
    }))
      Object.defineProperty(globalThis, key, { value, configurable: true });
    let borrowed: unknown;
    WebGPURenderer.prototype.init = async function (options): Promise<void> {
      borrowed = options?.gpu?.device;
    };
    await initPixiRenderer(
      new WebGPURenderer(),
      new THREE.Renderer(new InitializedBackend({ canvas })),
      canvas,
      1,
      1
    );
    assert.equal(borrowed, device);
  } finally {
    WebGPURenderer.prototype.init = init;
    for (const [key, descriptor] of Object.entries(descriptors))
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else deleteGlobal(key);
  }

  const dprHud = createRetainedHud();
  const dprCanvas = dprHud.canvas;
  dprCanvas.width = 1918;
  dprCanvas.height = 1078;
  const dprView = new ViewSystem(dprHud.renderer);
  // Keep this CPU-only layout test independent of WebGPU canvas-format discovery.
  dprView.init({
    canvas: dprCanvas,
    width: 1918,
    height: 1078,
    resolution: 1,
    autoDensity: true,
    format: 'bgra8unorm',
  });
  let dprResizes = 0;
  Object.defineProperty(dprHud.renderer, 'resolution', { get: (): number => dprView.resolution });
  Object.defineProperty(dprHud.renderer, 'screen', {
    get: (): typeof dprView.screen => dprView.screen,
  });
  dprHud.renderer.resize = (w: number, h: number, resolution?: number): void => {
    dprView.resize(w, h, resolution ?? 1);
    dprResizes++;
  };
  dprHud.injury.update = (): boolean => false;
  dprHud.setVisible(true);
  const hiddenFrame = (): void =>
    dprHud.update(
      new UiSystem().state,
      new HealthFx(),
      fixture<MinimapState>({}),
      0,
      fixture<Parameters<PixiHud['update']>[4]>({})
    );
  try {
    Object.defineProperty(globalThis, 'devicePixelRatio', { value: 1, configurable: true });
    dprHud.resize(1918, 1078, 1);
    for (const dpr of [1.25, 2, 1]) {
      Object.defineProperty(globalThis, 'devicePixelRatio', { value: dpr, configurable: true });
      hiddenFrame();
      hiddenFrame();
      assert.deepEqual(
        [dprHud.combat.hits.x, dprHud.combat.hits.y],
        [959, 539],
        'rounded pixels do not feed back into logical layout'
      );
    }
    assert.equal(dprResizes, 4, 'initial layout plus one resize per DPR change, even while hidden');
    assert.deepEqual([dprCanvas.width, dprCanvas.height], [1918, 1078]);
    assert.deepEqual([dprCanvas.style.width, dprCanvas.style.height], ['1918px', '1078px']);
  } finally {
    if (descriptors.devicePixelRatio)
      Object.defineProperty(globalThis, 'devicePixelRatio', descriptors.devicePixelRatio);
    else deleteGlobal('devicePixelRatio');
    dprView.destroy();
    dprHud.stage.destroy();
  }
  const textStage = new Container(),
    textProbe = new Text({ text: '100', style: { fontSize: 32 } }),
    mapView = new PixiMinimap();
  textStage.addChild(textProbe, mapView.stage);
  mapView.textResolution = 8 / 3;
  setHudTextResolution(textStage, mapView.textResolution);
  assert.equal(textProbe.resolution, 8 / 3, 'enlarged HUD text uses matching raster density');
  assert.equal(textProbe.style.fontSize, 32);
  assert.equal(textProbe.scale.x, 1, 'density changes do not change layout scale');
  let textUpdates = 0;
  const viewUpdate = captureMethod(textProbe, 'onViewUpdate');
  textProbe.onViewUpdate = (): void => {
    textUpdates++;
    viewUpdate.call(textProbe);
  };
  setHudTextResolution(textStage, mapView.textResolution);
  assert.equal(textUpdates, 0, 'unchanged density does not invalidate text');
  const mapState = { ...new UiSystem()._mmState, pulses: [{ x: 0, y: 5, z: 0, radius: 12 }] };
  mapView.update(mapState);
  assert.equal(mapView['pulses'][0].text.resolution, 8 / 3, 'late labels inherit HUD density');
  mapView.textResolution = 2;
  setHudTextResolution(textStage, 2);
  assert.equal(textUpdates, 1);
  assert.equal(
    mapView['pulses'][0].text.resolution,
    2,
    'existing late labels follow density changes'
  );
  mapView.update({
    ...mapState,
    pulses: [...mapState.pulses, { x: 1, y: -5, z: 1, radius: 12 }],
  });
  assert.equal(mapView['pulses'][1].text.resolution, 2);
  textProbe.onViewUpdate = viewUpdate;
  textStage.destroy({ children: true });
  const ammoView = new PixiAmmoView();
  assert(ammoView['prompt'].y >= 0 && ammoView['prompt'].y + 16 <= ammoView['bar'].y);
  assert(ammoView['bar'].y + 3 < ammoView['mode'].y, 'reload feedback stays above the readout');
  ammoView.update({
    ...new UiSystem().state,
    magSize: 30,
    loadedRounds: 0,
    spares: [30, 30],
    reloading: true,
    reloadProgress: 0.5,
  });
  assert(ammoView['bar'].visible && ammoView['fill'].scale.x === 0.5);
  assert.equal(ammoView['prompt'].text, 'RELOADING');
  ammoView.stage.destroy({ children: true });
  const prompt = new Prompt(),
    banner = new Banner(),
    feed = new Killfeed(),
    score = new ScoreBar(),
    count = new MarketCountdown();
  prompt.set({ key: 'H', text: 'bandaging', sub: '2 left', progress: 0.5 });
  prompt.update(0.1);
  assert.equal(prompt.text, 'BANDAGING');
  assert(prompt.hasProgress);
  assert(prompt.shown > 0);
  const shown = prompt.shown;
  prompt.update(0);
  assert.equal(prompt.shown, shown);
  prompt.clear();
  prompt.update(1);
  assert(prompt.shown < 0.005);
  banner.show('wave clear', '+500', 2);
  banner.update(0.16);
  assert.equal(banner.alpha, 1);
  assert.equal(banner.title, 'WAVE CLEAR');
  const phase = banner.t;
  banner.update(0);
  assert.equal(banner.t, phase);
  banner.clear();
  assert.equal(banner.t, 1);
  for (let i = 0; i < 8; i++) feed.push(i === 7);
  feed.update(0.16);
  assert.equal(Math.max(...feed.rows.map((r): number => r.sequence)), 8);
  feed.update(0);
  assert(feed.rows.some((r): boolean => r.headshot && r.alpha === 1));
  feed.update(6);
  assert(feed.pool.items.every((x): boolean => !x.alive));
  const run = {
    score: 123,
    credits: 45,
    wave: 2,
    enemiesRemaining: 1,
    waveIncoming: true,
    nextWaveIn: 4.2,
    marketIn: 3,
  };
  score.update(run);
  assert.equal(score.score, '000123');
  assert.equal(score.credits, '000045');
  assert.equal(score.status, 'SUPPLIES IN 3s');
  score.update({ ...run, marketIn: 0 });
  assert.equal(score.status, 'NEXT WAVE 5s');
  score.update({ ...run, marketIn: 0, wave: 0, nextWaveIn: 15 });
  assert.equal(score.wave, '1');
  assert.equal(score.status, 'WAVE 1 IN 15s');
  score.update({ ...run, marketIn: 0, waveIncoming: false });
  assert.equal(score.status, '1 HOSTILE');
  count.update(0.1, MARKET_DELAY / 5);
  assert.equal(count.value, String(MARKET_DELAY / 5));
  assert.equal(count.fraction, 0.2);
  assert(count.shown > 0);

  restoreDocument();
});
