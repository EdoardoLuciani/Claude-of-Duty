#!/usr/bin/env bun
import assert from 'node:assert/strict';

import type { Container } from 'pixi.js';
import type { JSHandle } from 'playwright';

import { SCENE_LUX } from '../../src/sky/atmosphere.ts';
import type { WorldSystem } from '../../src/world/index.ts';
import {
  collectBrowserErrors,
  ensureDevServer,
  launchChromium,
  stopDevServer,
} from '../../tools/lib/browser-harness.ts';
import { readWorldManifest } from '../../tools/lib/model-metadata-parse.ts';
import { waitForGame } from '../../tools/lib/native-render.ts';

const { port, server } = await ensureDevServer();
const browser = await launchChromium();
const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
const errors: string[] = [];
collectBrowserErrors(page, errors);

try {
  await page.goto(`http://127.0.0.1:${port}/?capture=1&q=ultra`, {
    waitUntil: 'domcontentloaded',
    timeout: 90000,
  });
  await waitForGame(page);
  const expected = readWorldManifest(
    new URL('../../public/models/world/level.json', import.meta.url)
  );
  const assets = await page.evaluate(async (): Promise<unknown> => {
    const engine = window.__ENGINE__;
    if (!engine) throw Error('engine not ready');
    return (await engine.ctx.get('models').worldPrefetch).meta.assets;
  });
  assert.deepEqual(assets, expected.assets, 'world smoke must exercise this checkout’s assets');
  interface TraversalResult {
    name: string;
    progress: number;
    passed: boolean;
  }
  interface SmokeResult {
    stats: WorldSystem['stats'];
    physicsTris: number;
    buildings: number;
    bulbs: number;
    lamps: number;
    spawns: { ground: number; delta: number }[];
    roundTripError: number;
    enemySpawns: { missing: number; under: number };
    doorTraversal: TraversalResult[];
    aiOpenings: { name: string; walkable: boolean }[];
  }
  const result = await page.evaluate((buildings): SmokeResult => {
    const engine = window.__ENGINE__;
    if (!engine) throw Error('engine not ready');
    const world = engine.ctx.get('world');
    const physics = engine.ctx.get('physics');
    const spawns = world.spawnPoints.map((spawn): { ground: number; delta: number } => {
      const ground = physics.groundHeight(
        spawn.position.x,
        spawn.position.z,
        spawn.position.y + 0.5
      );
      return {
        ground,
        delta: Math.abs(ground - spawn.position.y),
      };
    });
    const level = world.worldToLevel(12.5, 3.25, -8.75);
    const roundTrip = world.levelToWorld(level.x, level.y, level.z);

    // Waves used to land inside the gate/stalls and fall through the street.
    const ai = engine.ctx.get('ai');
    let missing = 0,
      under = 0;
    for (let i = 0; i < 20; i++) {
      missing += 6 - ai.populate(6);
      for (const a of ai.agents.splice(0)) {
        if (a.position.y < -0.5) under++;
        a.dispose();
      }
    }

    const traverse = (
      name: string,
      fromLevel: [number, number, number],
      toLevel: [number, number, number]
    ): TraversalResult => {
      const from = world.levelToWorld(...fromLevel);
      const to = world.levelToWorld(...toLevel);
      const dx = to.x - from.x;
      const dz = to.z - from.z;
      const length = Math.hypot(dx, dz);
      const ux = dx / length;
      const uz = dz / length;
      const ground = physics.groundHeight(from.x, from.z, from.y + 2);
      const character = physics.createCharacter({
        radius: 0.32,
        height: 1.78,
        stepHeight: 0.42,
        position: { x: from.x, y: ground + 0.01, z: from.z },
      });
      // Initialize ground state exactly as live controllers do.
      character.teleport(from.x, ground + 0.01, from.z);
      let progress = 0;
      const required = length - 0.25;
      for (let i = 0; i < 100 && progress < required; i++) {
        character.velocity.x = ux * 3;
        character.velocity.y = -0.24;
        character.velocity.z = uz * 3;
        character.move(ux * 0.03, -0.002, uz * 0.03);
        progress = (character.position.x - from.x) * ux + (character.position.z - from.z) * uz;
      }
      return { name, progress, passed: progress >= required };
    };
    if (!world.buildings) throw Error('world not ready');
    const doorTraversal: TraversalResult[] = [];
    const aiOpenings: SmokeResult['aiOpenings'] = [];
    for (const building of buildings) {
      for (let index = 0; index < building.traversable.length; index++) {
        const opening = building.traversable[index];
        const offsetCap = opening.kind === 'door' ? 0.1 : 0.25;
        const maxOffset = Math.max(0, Math.min(offsetCap, (opening.w - 0.64) / 2 - 0.08));
        const offsets = maxOffset > 0.08 ? [-maxOffset, 0, maxOffset] : [0];
        for (const offset of offsets) {
          const from: [number, number, number] = [...opening.from];
          const to: [number, number, number] = [...opening.to];
          const axis = opening.side === 0 || opening.side === 2 ? 0 : 2;
          from[axis] += offset;
          to[axis] += offset;
          const label = `${building.spec.id} ${opening.kind} ${index} ${offset.toFixed(2)}`;
          doorTraversal.push(traverse(`${label} in`, from, to));
          doorTraversal.push(traverse(`${label} out`, to, from));
        }
        const inside = world.levelToWorld(...opening.to);
        // Probe the floor, not the top of furniture standing on it.
        const ground = physics.groundHeight(inside.x, inside.z, inside.y + 0.5);
        inside.y = ground;
        const walkable = !!ai.grid.project(inside, inside, null, true);
        aiOpenings.push({ name: `${building.spec.id} ${opening.kind} ${index}`, walkable });
      }
    }

    return {
      stats: world.stats,
      physicsTris: physics.triangleCount,
      buildings: world.buildings.length,
      bulbs: world.practicals.filter((p): boolean => !p.street).length,
      lamps: world.practicals.filter((p): boolean => p.street).length,
      spawns,
      roundTripError: Math.hypot(roundTrip.x - 12.5, roundTrip.y - 3.25, roundTrip.z + 8.75),
      enemySpawns: { missing, under },
      doorTraversal,
      aiOpenings,
    };
  }, expected.buildings ?? []);

  // HUD text that changes or scrolls into view must reuse the startup glyph atlases, not upload
  // canvases.
  const hudText = await page.evaluate(async (): Promise<{ draws: number; uploads: number }> => {
    const engine = window.__ENGINE__,
      pump = window.__PUMP__;
    if (!engine || !pump) throw Error('capture not ready');
    const ui = engine.ctx.get('ui'),
      weapons = engine.ctx.get('weapons');
    const hud = ui.pixiHud,
      state = weapons.state;
    if (!hud || !state) throw Error('gameplay HUD or weapon state unavailable');
    await pump(30);
    const before = hud.draws;
    const queue = hud.renderer.gpu.device.queue,
      copy = queue.copyExternalImageToTexture.bind(queue);
    let uploads = 0;
    queue.copyExternalImageToTexture = function (source, destination, size): void {
      if (source.source instanceof HTMLCanvasElement || source.source instanceof OffscreenCanvas)
        uploads++;
      Reflect.apply(copy, queue, [source, destination, size]);
    };
    try {
      state.mag -= 3;
      if (!weapons.reloader.start()) throw Error('reload did not start');
      engine.config.showFps = true;
      ui.fpsText = '179 FPS';
      ui.banner.show('Wave 1 Cleared', '+100 · WAVE BONUS');
      await pump(10);
      const draws = hud.draws - before;
      // Draw every label at once, such as compass points behind the player, map names off the
      // edge and the arrows of searches above and below.
      const pulse = { x: 0, z: 0, radius: 12 };
      hud.minimap.update({
        ...ui._mmState,
        pulses: [
          { ...pulse, y: 1000 },
          { ...pulse, y: -1000 },
        ],
      });
      const hidden: Container[] = [];
      const reveal = (node: Container): void => {
        if (!node.visible) hidden.push(node);
        node.visible = true;
        for (const child of node.children) reveal(child);
      };
      reveal(hud.stage);
      hud.renderer.render(hud.stage);
      for (const node of hidden) node.visible = false;
      return { draws, uploads };
    } finally {
      queue.copyExternalImageToTexture = copy;
    }
  });

  // A grenade next to a dark-adapted eye must not change the whole picture at once.
  const flashStops = await page.evaluate(async (): Promise<number> => {
    const engine = window.__ENGINE__,
      pump = window.__PUMP__;
    if (!engine || !pump) throw Error('capture not ready');
    window.__APPLY_SHOT__!('night');
    await pump(40);
    const { camera, events } = engine,
      render = engine.ctx.get('render'),
      before = render.cameraGain;
    const position = camera.getWorldDirection(camera.position.clone());
    position.multiplyScalar(3).add(camera.position).setY(0.3);
    events.emit('explosion', { kind: 'grenade', shot: 0, position, radius: 6, damage: 0 });
    let most = 0;
    for (let frame = 0; frame < 20; frame++) {
      await pump(1);
      most = Math.max(most, Math.abs(Math.log2(render.cameraGain / before)));
    }
    return most;
  });

  // Quitting must release the session. Module caches may hold the last one, so watch the first across a second.
  await page.route('**/api/analytics*', (route): Promise<void> => route.fulfill({ status: 204 }));
  await page.goto(`http://127.0.0.1:${port}/?q=low&enemies=0`);
  let firstSession: JSHandle<WeakRef<object>> | undefined;
  for (let session = 0; session < 2; session++) {
    await page.locator('.start-mode').first().click();
    await waitForGame(page);
    await page.locator('dialog[open] button').first().click(); // Unlocks audio.
    await page.waitForFunction((): boolean => window.__ENGINE__!.ctx.get('audio').running);
    firstSession ??= await page.evaluateHandle(
      (): WeakRef<object> => new WeakRef(window.__ENGINE__!)
    );
    await page.getByText('Quit to Menu').dispatchEvent('click');
    await page.waitForFunction((): boolean => !window.__ENGINE__);
  }
  await page.requestGC();
  const sessionLeaked = await firstSession!.evaluate((ref): boolean => !!ref.deref());
  await page.goto(`http://127.0.0.1:${port}/?capture=1&map=training-grounds`);
  await waitForGame(page);
  // Isolate the canopy underside's solar bounce by extinguishing the beam, not the sky.
  const canopy = await page.evaluate(
    async (sceneLux): Promise<{ bounce: number; roofSkyRatio: number }[]> => {
      const engine = window.__ENGINE__,
        measure = window.__MEASURE_FIELD__,
        pump = window.__PUMP__;
      if (!engine || !measure || !pump) throw Error('canopy capture unavailable');
      const meter = async (
        position: [number, number, number],
        normal: [number, number, number]
      ): Promise<number> => {
        await pump(1); // the sky sets its lights
        const [r, g, b] = await measure({ position, normal });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const sky = engine.ctx.get('sky');
      const read = (): Promise<number> => meter([1, 3.65, 9], [0, -1, 0.09]);
      const transfer: { bounce: number; roofSkyRatio: number }[] = [];
      for (const hour of [12, 16.5]) {
        sky.setTimeOfDay(hour);
        const lit = await read(),
          { color: c, intensity } = sky.sunLight;
        const beam = sceneLux * intensity * (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b);
        sky._baseSunIntensity = 0;
        const bounce = (lit - (await read())) / beam;
        const roof = await meter([1, 3.87, 9], [0, 1, -0.09]);
        // Independent irradiance integral over the unobstructed upper hemisphere.
        // In the QuadMesh bake latitude increases with native texture row.
        const rt = sky.envEquirect,
          { width: w, height: h } = rt;
        const pixels = await engine.ctx
          .get('render')
          .renderer.readRenderTargetPixelsAsync(rt, 0, h / 2, w, h / 2);
        const rgb = new Float16Array(pixels.buffer, pixels.byteOffset, pixels.byteLength / 2);
        let sum = 0;
        for (let y = 0; y < h / 2; y++) {
          const lat = (Math.PI * (y + 0.5)) / h;
          for (let x = 0; x < w; x++) {
            const az = 2 * Math.PI * ((x + 0.5) / w - 0.5),
              i = 4 * (y * w + x);
            const cosine = Math.max(
              0,
              (Math.sin(lat) - 0.09 * Math.cos(lat) * Math.sin(az)) / Math.hypot(1, 0.09)
            );
            sum +=
              Math.cos(lat) *
              cosine *
              (0.2126 * rgb[i] + 0.7152 * rgb[i + 1] + 0.0722 * rgb[i + 2]);
          }
        }
        transfer.push({
          bounce,
          roofSkyRatio: roof / (sum * ((2 * Math.PI ** 2) / (w * h)) * sceneLux),
        });
      }
      return transfer;
    },
    SCENE_LUX
  );
  const failures = [...errors];
  // Independent first-hit gather for a unit solar beam (not the baked volume).
  for (const [i, expected] of [0.08783, 0.04363].entries()) {
    if (!(Math.abs(canopy[i].bounce / expected - 1) < 0.1))
      failures.push(`canopy solar response ${i}: ${canopy[i].bounce}, expected ${expected}`);
    if (!(Math.abs(canopy[i].roofSkyRatio - 1) < 0.2))
      failures.push(`canopy roof / sky integral ${i}: ${canopy[i].roofSkyRatio}`);
  }
  // Keep an exact budget so unrelated placement/batching changes still fail.
  if (result.stats.drawCalls !== 135 || result.stats.instances !== 3983)
    failures.push('world draw/instance budget changed');
  if (result.physicsTris < 290000 || result.physicsTris > 315000) {
    failures.push(`physics triangle budget changed: ${result.physicsTris}`);
  }
  if (result.buildings !== 20 || result.bulbs !== 15 || result.lamps !== 5)
    failures.push('manifest marker counts changed');
  if (result.roundTripError > 1e-5)
    failures.push(`level transform round-trip error ${result.roundTripError}`);
  for (const [i, spawn] of result.spawns.entries()) {
    if (!Number.isFinite(spawn.ground) || spawn.delta > 0.5) {
      failures.push(`spawn ${i} has invalid ground/collision`);
    }
  }
  const es = result.enemySpawns;
  if (es.missing) failures.push(`no place found for ${es.missing} of 120 enemies`);
  if (es.under) failures.push(`${es.under} enemies spawned underground`);
  for (const door of result.doorTraversal) {
    if (!door.passed) failures.push(`${door.name} blocked at ${door.progress.toFixed(2)} m`);
  }
  for (const opening of result.aiOpenings) {
    if (!opening.walkable) failures.push(`${opening.name} is not walkable just inside`);
  }
  if (sessionLeaked) failures.push('quitting a match kept its whole session in memory');
  if (!(flashStops > 0 && flashStops < 2))
    failures.push(
      `a grenade at night moved the exposure ${flashStops} stops in a third of a second`
    );
  if (!hudText.draws) failures.push('changed HUD text did not redraw');
  if (hudText.uploads) failures.push(`changed HUD text uploaded ${hudText.uploads} canvases`);
  console.log(
    JSON.stringify(
      {
        ok: failures.length === 0,
        ...result,
        hudText,
        canopy,
        errors: failures,
      },
      null,
      2
    )
  );
  if (failures.length) process.exitCode = 1;
} finally {
  await browser.close();
  stopDevServer(server);
}
