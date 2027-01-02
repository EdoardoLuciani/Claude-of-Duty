#!/usr/bin/env bun
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import type { Container } from 'pixi.js';
import type { JSHandle } from 'playwright';
import { DataUtils, type PointLight, type SpotLight } from 'three';

import buildPlugin from '../../build/bun-plugin.ts';
import type { StableCSMShadowNode } from '../../src/render/csm-webgpu.ts';
import type { WorldDrawingPipeline } from '../../src/render/world-drawing-pipeline.ts';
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

declare global {
  interface Window {
    __LATE_PIPELINES__: string[];
  }
}

const { port, server } = await ensureDevServer();
const browser = await launchChromium();
const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
const errors: string[] = [];
collectBrowserErrors(page, errors);

try {
  // Three's pipelines compiled once prewarm is over, boot frames included; the HUD's own are Pixi's.
  await page.addInitScript((): void => {
    const create = GPUDevice.prototype.createRenderPipeline;
    window.__LATE_PIPELINES__ = [];
    GPUDevice.prototype.createRenderPipeline = function (descriptor): GPURenderPipeline {
      if (window.__PREWARM__ && descriptor.label?.startsWith('renderPipeline_'))
        window.__LATE_PIPELINES__.push(descriptor.label);
      return create.call(this, descriptor);
    };
  });
  // Four Ultra cascades exercise the tightest sampled-texture budget on world materials.
  await page.goto(`http://127.0.0.1:${port}/?capture=1&q=ultra`, {
    waitUntil: 'domcontentloaded',
    timeout: 90000,
  });
  await waitForGame(page);
  const latePipelines = await page.evaluate(async (): Promise<string[]> => {
    if (!window.__PUMP__) throw Error('capture not ready');
    await window.__PUMP__(15);
    return window.__LATE_PIPELINES__;
  });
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

  // Static casters bypass Three in the sun cascades. Redraw one frame through
  // Three and through the raw pass; their cascade depths must match.
  const staticShadows = await page.evaluate(
    async (): Promise<Array<{ covered: number; differing: number; pixels: number }>> => {
      const engine = window.__ENGINE__,
        pump = window.__PUMP__;
      if (!engine || !pump) throw Error('capture not ready');
      const render = engine.ctx.get('render'),
        renderer = render.renderer;
      const pass = render._staticShadows;
      if (!pass) throw Error('static shadow pass not installed');
      // Shadows update once per node frame; a second render reuses the maps.
      const device = pass.device;
      const read = device.createComputePipeline({
        layout: 'auto',
        compute: {
          module: device.createShaderModule({
            code: `@group(0) @binding(0) var depth: texture_depth_2d;
@group(0) @binding(1) var<storage, read_write> out: array<f32>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(depth);
  if (all(id.xy < size)) { out[id.y * size.x + id.x] = textureLoad(depth, id.xy, 0); }
}`,
          }),
          entryPoint: 'main',
        },
      });
      // depth24plus cannot be copied to a buffer; load every texel instead.
      const depths = (): Promise<Float32Array[]> =>
        Promise.all(
          pass.cascades.map(async ({ node }): Promise<Float32Array> => {
            const texture = node.shadowMap.depthTexture;
            const gpu = texture ? pass._gpuTexture(texture) : null;
            if (!gpu) throw Error('missing cascade depth');
            const size = gpu.width * gpu.height * 4;
            const storage = device.createBuffer({
              size,
              usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
            });
            const staging = device.createBuffer({
              size,
              usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
            });
            const encoder = device.createCommandEncoder(),
              compute = encoder.beginComputePass();
            compute.setPipeline(read);
            compute.setBindGroup(
              0,
              device.createBindGroup({
                layout: read.getBindGroupLayout(0),
                entries: [
                  { binding: 0, resource: gpu.createView() },
                  { binding: 1, resource: { buffer: storage } },
                ],
              })
            );
            compute.dispatchWorkgroups(Math.ceil(gpu.width / 8), Math.ceil(gpu.height / 8));
            compute.end();
            encoder.copyBufferToBuffer(storage, 0, staging, 0, size);
            device.queue.submit([encoder.finish()]);
            await staging.mapAsync(GPUMapMode.READ);
            const pixels = new Float32Array(staging.getMappedRange()).slice();
            staging.destroy();
            storage.destroy();
            return pixels;
          })
        );
      // The pass hooks each cascade; its original draw is Three's full pass.
      const counts = pass.cascades.map((): number => 0);
      const hook = (raw: boolean): void => {
        for (const [i, cascade] of pass.cascades.entries())
          cascade.node.renderShadow = raw
            ? (frame): void => {
                counts[i]++;
                pass._render(cascade, frame);
              }
            : cascade.original;
      };
      const frame = (): void => {
        renderer.updateFrame();
        render.render(engine.ctx);
      };
      const draw = async (raw: boolean): Promise<Float32Array[]> => {
        hook(raw);
        // Compare freshly rendered texels, never the same retained map twice.
        for (const { node } of pass.cascades) node.shadow.needsUpdate = true;
        frame();
        return depths();
      };
      try {
        frame(); // Establish the current lens and pose before measuring a cycle.
        hook(true);
        counts.fill(0);
        const farCount = counts.length - 1;
        for (let i = 0; i < farCount; i++) frame();
        if (counts[0] !== farCount || counts.slice(1).some((n): boolean => n !== 1))
          throw Error(`unexpected steady-state cascade draws: ${counts.join(', ')}`);
        const camera = engine.ctx.camera;
        const fov = camera.fov;
        try {
          counts.fill(0);
          camera.fov *= 0.75;
          camera.updateProjectionMatrix();
          frame();
          if (counts.some((n): boolean => n !== 1)) throw Error('lens change kept stale shadows');
        } finally {
          camera.fov = fov;
          camera.updateProjectionMatrix();
        }
        // Turning keeps staggering, but never samples a distant map outside the
        // area it was drawn for. A high sun turns the cascades fastest. Allow
        // the texel Three's own snapping can miss.
        const csm: unknown = render._key.shadow.shadowNode;
        const isCsm = (node: unknown): node is StableCSMShadowNode =>
          typeof node === 'object' && node !== null && 'frustums' in node;
        if (!isCsm(csm)) throw Error('sun has no cascaded shadow node');
        const corner = camera.position.clone(),
          yaw = camera.rotation.y;
        const sky = engine.ctx.get('sky'),
          hour = sky.hour;
        try {
          sky.setTimeOfDay(12);
          frame();
          for (let step = 1; step <= 3 * farCount; step++) {
            camera.rotation.y = yaw + (step * 7.5 * Math.PI) / 180;
            camera.updateMatrixWorld();
            frame();
            for (const [i, { node }] of pass.cascades.entries()) {
              const { near, far } = csm.frustums[i].vertices;
              const slack = 1 / node.shadow.mapSize.x;
              for (const v of [...near, ...far]) {
                const { x, y, z } = corner
                  .copy(v)
                  .applyMatrix4(camera.matrixWorld)
                  .applyMatrix4(node.shadow.matrix);
                if (x < -slack || x > 1 + slack || y < -slack || y > 1 + slack || z < 0)
                  throw Error(`turning sampled cascade ${i} outside its map`);
              }
            }
          }
        } finally {
          camera.rotation.y = yaw;
          camera.updateMatrixWorld();
          sky.setTimeOfDay(hour);
        }
        const three = await draw(false),
          raw = await draw(true);
        return three.map((reference, i): { covered: number; differing: number; pixels: number } => {
          let covered = 0,
            differing = 0;
          for (let j = 0; j < reference.length; j++) {
            if (reference[j] < 1) covered++;
            if (!(Math.abs(reference[j] - raw[i][j]) <= 2e-5)) differing++;
          }
          return { covered, differing, pixels: reference.length };
        });
      } finally {
        hook(true);
      }
    }
  );

  // The static world skips Three's per-object work. Light the same frame through Three's own
  // drawing pipeline; a render scale change first makes the world one prepare its draws again.
  const worldDraws = await page.evaluate(
    async (): Promise<{
      lit: number;
      differing: number;
      kept: boolean;
      replayed: number[];
      visible: number[];
    }> => {
      const engine = window.__ENGINE__;
      if (!engine) throw Error('capture not ready');
      const render = engine.ctx.get('render'),
        { renderer, _graph: graph } = render;
      const isWorld = (pipeline: object): pipeline is WorldDrawingPipeline => 'passes' in pipeline;
      const world = renderer.drawingPipeline;
      if (!graph || !isWorld(world)) throw Error('world drawing pipeline not installed');
      const passes = [...world.passes],
        { worldScale } = engine.config,
        exposure = render._exposure,
        target = graph.worldPass.renderTarget;
      const frame = (): void => {
        render._exposure = exposure;
        renderer.updateFrame();
        render.render(engine.ctx);
      };
      // AO repeats its sampling pattern every 12 frames.
      const draw = async (): Promise<Uint16Array> => {
        engine.config.worldScale = 1;
        frame();
        engine.config.worldScale = 0.6;
        graph.temporal?.reset();
        for (let i = 0; i < 11; i++) frame();
        const { width, height } = target;
        const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height);
        if (!(pixels instanceof Uint16Array)) throw Error('world target is not half float');
        return pixels;
      };
      try {
        const own = await draw();
        const states = passes.map(([, pass]): unknown[] => pass.state);
        frame(); // nothing changed, so this must replay rather than prepare again
        const kept = passes.every(([, pass], i): boolean => pass.state === states[i]);
        for (let i = 0; i < 11; i++) frame(); // back to the same AO pattern
        world.passes.clear(); // without passes of its own it is Three's pipeline
        const three = await draw();
        let lit = 0,
          differing = 0;
        for (let i = 0; i < three.length; i++) {
          if (i % 4 === 3) continue;
          if (three[i] > 0) lit++;
          if (Math.abs(three[i] - own[i]) > 8) differing++; // half-float steps, under 1%
        }
        return {
          lit: lit / three.length,
          differing: differing / three.length,
          kept,
          replayed: passes.map(
            ([, { visible }]): number => visible.filter((d): boolean => d.prepared !== null).length
          ),
          visible: passes.map(([, { visible }]): number => visible.length),
        };
      } finally {
        engine.config.worldScale = worldScale;
        for (const [key, pass] of passes) world.passes.set(key, pass);
      }
    }
  );
  const photometry = await page.evaluate(
    async (): Promise<{ radianceRatio: number; distanceRatio: number }> => {
      const meter = window.__MEASURE_LUX__,
        engine = window.__ENGINE__;
      if (!engine || !meter || !window.__APPLY_SHOT__) throw Error('lux capture unavailable');
      window.__APPLY_SHOT__('bulbRoom');
      const lamps = engine.ctx.get('world').practicals.map((p): PointLight | SpotLight => p.light);
      const eye = engine.camera.position;
      const bulb = lamps.reduce((a, b): PointLight | SpotLight =>
        b.position.distanceTo(eye) < a.position.distanceTo(eye) ? b : a
      );
      const saved = lamps.map((l): number => l.intensity);
      const below = (r: number, reflectance = 0.18): Promise<number> =>
        meter({ position: [bulb.position.x, bulb.position.y - r, bulb.position.z], reflectance });
      try {
        for (const light of lamps) light.intensity = 0;
        const nearBg = await below(1),
          farBg = await below(2);
        bulb.intensity = 1;
        const near = await below(1),
          far = await below(2);
        const white = await below(1, 0.9);
        const range = (r: number): number => (1 - (r / bulb.distance) ** 4) ** 2;
        return {
          // Undo the meter's division by reflectance to compare the HDR signals.
          radianceRatio: (white * 0.9) / (near * 0.18),
          distanceRatio: (((near - nearBg) / (far - farBg)) * range(2)) / range(1),
        };
      } finally {
        lamps.forEach((light, i): void => {
          light.intensity = saved[i];
        });
      }
    }
  );

  // The dark indoor loadout must not reflect a sky brighter than a white card
  // in the room. Sample only opaque foreground, before grading and bloom.
  const indoor = await page.evaluate(
    async (): Promise<{ lux: number; gain: number; rgb: number[][] }> => {
      const e = window.__ENGINE__,
        meter = window.__MEASURE_LUX__,
        pump = window.__PUMP__;
      if (!e || !meter || !pump || !window.__APPLY_SHOT__)
        throw Error('indoor capture unavailable');
      window.__APPLY_SHOT__('roomDay');
      const lux = await meter({ position: e.camera.position.toArray() });
      await pump(12);
      const r = e.ctx.get('render'),
        rt = r._graph!.viewPass.renderTarget;
      const gain = r._graph?.preGain.value;
      if (!gain) throw Error('missing storage gain');
      const pixels = await r.renderer.readRenderTargetPixelsAsync(rt, 0, 0, rt.width, rt.height);
      const rgb: number[][] = [];
      for (let y = 8; y < rt.height; y += 16)
        for (let x = 8; x < rt.width; x += 16) {
          const i = (y * rt.width + x) * 4;
          if (pixels[i + 3] === 0x3c00) rgb.push([pixels[i], pixels[i + 1], pixels[i + 2]]);
        }
      return { lux, gain, rgb };
    }
  );
  const ys = indoor.rgb
    .map(
      ([r, g, b]): number =>
        ((0.2126 * DataUtils.fromHalfFloat(r) +
          0.7152 * DataUtils.fromHalfFloat(g) +
          0.0722 * DataUtils.fromHalfFloat(b)) *
          SCENE_LUX) /
        indoor.gain
    )
    .sort((a, b): number => a - b);
  const indoorToWhiteCard = ys[ys.length >> 1] / (indoor.lux / Math.PI);
  // Quitting must release the session. Three's module caches may hold the last
  // one, so watch the first across a second.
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
  // The Training session and probes need one Three/TSL instance: node building
  // uses a shared stack. Serve this split build only to the test page.
  const prefix = '/__world_smoke__/';
  const probe = await Bun.build({
    entrypoints: [
      fileURLToPath(new URL('../../index.html', import.meta.url)),
      fileURLToPath(new URL('../lib/glare-probe.ts', import.meta.url)),
      fileURLToPath(new URL('../lib/temporal-probe.ts', import.meta.url)),
    ],
    target: 'browser',
    splitting: true,
    naming: { entry: '[name].[ext]' },
    publicPath: prefix,
    plugins: [buildPlugin],
  });
  const files = new Map(
    probe.outputs.map((file): [string, Bun.BuildArtifact] => [file.path.replace(/^\.\//, ''), file])
  );
  const origin = `http://127.0.0.1:${port}`;
  await page.route(
    (url): boolean =>
      url.origin === origin && (url.pathname === '/' || url.pathname.startsWith(prefix)),
    async (route): Promise<void> => {
      const { pathname } = new URL(route.request().url());
      const key = pathname === '/' ? 'index.html' : pathname.slice(prefix.length);
      const file = files.get(key);
      if (!file) throw Error(`Missing world smoke bundle asset: ${key}`);
      await route.fulfill({ contentType: file.type, body: Buffer.from(await file.arrayBuffer()) });
    }
  );
  await page.goto(`${origin}/?capture=1&map=training-grounds`);
  await waitForGame(page);
  // Switch the live graph before any fog/view read on that very frame. A
  // reduced preset canvas is a separate contract; this is a native High view.
  const sizes = await page.evaluate(async (): Promise<number[][]> => {
    const e = window.__ENGINE__!,
      pump = window.__PUMP__!,
      g = e.ctx.get('render')._graph!;
    const rows: number[][] = [];
    for (const scale of [0.75, 0.5, 1]) {
      e.config.worldScale = scale;
      await pump(1);
      const aa = g.temporal;
      if (!aa) throw Error('missing temporal resolve');
      rows.push([
        g.worldPass.renderTarget.width,
        g.prePass.renderTarget.depthTexture!.height,
        g.prePass.getTexture('velocity').width,
        g.aoBlur!.textureNode.value.width,
        aa.output.value.width,
        aa.output.value.height,
        g.viewPass.renderTarget.width,
        g.viewPass.renderTarget.height,
      ]);
    }
    return rows;
  });
  for (const [i, scale] of [0.75, 0.5, 1].entries()) {
    assert.deepEqual(sizes[i], [
      960 * scale,
      540 * scale,
      960 * scale,
      960 * scale,
      960,
      540,
      960,
      540,
    ]);
  }
  type TemporalProbe = typeof import('../lib/temporal-probe.ts');
  const { accumulated, exposed, switched, cold, occluded, firstOpaque, moving } =
    await page.evaluate(async (url): ReturnType<TemporalProbe['measureTemporal']> => {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- first-party fixture bundled above
      const probe = (await import(url)) as TemporalProbe;
      return probe.measureTemporal(window.__ENGINE__!.ctx.get('render').renderer);
    }, `${origin}${prefix}temporal-probe.js`);
  assert(accumulated > 0.25 && accumulated < 0.4, `expected a blended centre, got ${accumulated}`);
  assert(
    Math.abs(exposed / 4 - accumulated) < 0.01,
    `gain step left mismatched history: ${exposed}`
  );
  assert.equal(switched, cold, 'a new input lattice must not reuse the old history');
  assert.equal(occluded, firstOpaque, 'a newly occluding surface must reject old sky history');
  assert(moving < 0.25, `object motion did not fetch the dark surface: ${moving}`);
  // Nothing in the sky draws depth, so its motion has to come from its own prepass mesh.
  const sky = await page.evaluate(async (): Promise<{ motion: number[]; expected: number }> => {
    const { ctx, camera } = window.__ENGINE__!,
      render = ctx.get('render'),
      { renderTarget: target } = render._graph!.prePass,
      draw = render.render,
      step = 0.01;
    let pitch = 1;
    render.render = (c): void => {
      camera.position.y = 500; // Above every roof, only sky is in view.
      camera.rotation.set((pitch += step), 0, 0, 'YXZ');
      draw.call(render, c);
    };
    try {
      await window.__PUMP__!(3);
    } finally {
      render.render = draw;
    }
    const index = target.textures.findIndex(({ name }): boolean => name === 'velocity');
    const motion = await render.renderer.readRenderTargetPixelsAsync(
      target,
      target.width / 2,
      target.height / 2,
      1,
      1,
      index
    );
    return {
      motion: [...motion.slice(0, 2)],
      expected: -Math.tan(step) / Math.tan((camera.fov * Math.PI) / 360),
    };
  });
  const [skyX, skyY] = sky.motion.map((half): number => DataUtils.fromHalfFloat(half));
  assert(
    Math.hypot(skyX, skyY - sky.expected) < 2e-4,
    `sky motion ${skyX}, ${skyY} must follow the camera's turn (0, ${sky.expected})`
  );
  // Isolate the canopy underside's solar bounce by extinguishing the beam, not the sky.
  const canopy = await page.evaluate(
    async (sceneLux): Promise<{ bounce: number; roofSkyRatio: number }[]> => {
      const engine = window.__ENGINE__,
        meter = window.__MEASURE_LUX__;
      if (!engine || !meter || !window.__APPLY_SHOT__) throw Error('canopy capture unavailable');
      window.__APPLY_SHOT__('hero'); // release the gameplay camera for the card
      const sky = engine.ctx.get('sky');
      const read = (): Promise<number> => meter({ position: [1, 3.65, 9], normal: [0, -1, 0.09] });
      const transfer: { bounce: number; roofSkyRatio: number }[] = [];
      for (const hour of [12, 16.5]) {
        sky.setTimeOfDay(hour);
        const lit = await read(),
          { color: c, intensity } = sky.sunLight;
        const beam = sceneLux * intensity * (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b);
        sky._baseSunIntensity = 0;
        const bounce = (lit - (await read())) / beam;
        const roof = await meter({ position: [1, 3.87, 9], normal: [0, 1, -0.09] });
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
  // Sample the production optical responses before tone mapping on the game renderer.
  const probeURL = `${origin}${prefix}glare-probe.js`;
  type GlareProbe = typeof import('../lib/glare-probe.ts');
  const { glare, cloth, fog } = await page.evaluate(
    async (url): ReturnType<GlareProbe['measureLighting']> => {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- first-party fixture bundled and served above
      const mod = (await import(url)) as GlareProbe;
      return mod.measureLighting();
    },
    probeURL
  );
  console.log('Glare point-spread response:', JSON.stringify(glare));
  console.log('Cloth backlight (linear):', cloth);
  console.log('Fog beam response:', fog);

  const failures = [...errors];
  if (!(cloth.lit > 0.01 && cloth.shaded < cloth.lit * 0.01 && cloth.dark < 1e-6))
    failures.push('thin-sheet transmission should require visible incident light');
  if (
    fog.some(
      ({ transmittance, albedo, asymmetry }): boolean =>
        Math.abs(transmittance - Math.exp(-0.5)) > 0.001 ||
        Math.abs(albedo - 1) > 0.01 ||
        Math.abs(asymmetry - 0.85) > 0.01
    )
  )
    failures.push('analytic and marched fog should conserve the same Beer/phase energy');
  for (const { gain, energyRatio, rings } of glare) {
    if (Math.abs(energyRatio - 1) > 0.015)
      failures.push(`glare at gain ${gain} did not conserve source energy: ${energyRatio}`);
    for (const [i, { angle, perSteradian, angularVariation }] of rings.entries()) {
      const sh = 10 / angle ** 2;
      if (Math.abs(perSteradian / sh - 1) > 0.3 || angularVariation > 0.15)
        failures.push(`glare at gain ${gain} differs from the angular PSF at ${angle}°`);
      if (Math.abs(perSteradian / glare[1].rings[i].perSteradian - 1) > 0.02)
        failures.push(`glare changes relative strength at gain ${gain}`);
    }
  }
  // Independent first-hit gather for a unit solar beam (not the baked volume).
  for (const [i, expected] of [0.08783, 0.04363].entries()) {
    if (!(Math.abs(canopy[i].bounce / expected - 1) < 0.1))
      failures.push(`canopy solar response ${i}: ${canopy[i].bounce}, expected ${expected}`);
    if (!(Math.abs(canopy[i].roofSkyRatio - 1) < 0.2))
      failures.push(`canopy roof / sky integral ${i}: ${canopy[i].roofSkyRatio}`);
  }
  if (!(indoorToWhiteCard > 0 && indoorToWhiteCard < 1))
    failures.push(`indoor foreground / white room card: ${indoorToWhiteCard}`);
  if (!(Math.abs(photometry.radianceRatio / 5 - 1) <= 0.01))
    failures.push('neutral card radiance is not proportional to reflectance');
  if (!(Math.abs(photometry.distanceRatio / 4 - 1) <= 0.03))
    failures.push('isolated practical does not follow inverse-square attenuation');
  // Keep an exact budget so unrelated placement/batching changes still fail.
  if (result.stats.drawCalls !== 146 || result.stats.instances !== 3983)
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
  if (worldDraws.lit < 0.5) failures.push(`world frame is mostly black: ${worldDraws.lit}`);
  if (worldDraws.visible.some((n): boolean => n < 20)) failures.push('too few world draws');
  if (!worldDraws.kept || String(worldDraws.replayed) !== String(worldDraws.visible))
    failures.push('world draws still go through Three');
  if (worldDraws.differing > 1e-4)
    failures.push(`world differs from Three's drawing: ${worldDraws.differing}`);
  for (const [i, cascade] of staticShadows.entries()) {
    if (!cascade.covered) failures.push(`sun cascade ${i} has no casters`);
    // Foliage cutout edges may sample alpha a hair apart; geometry must not.
    if (cascade.differing > cascade.pixels * 2e-4)
      failures.push(`sun cascade ${i}: ${cascade.differing} raw static shadow texels differ`);
  }
  if (sessionLeaked) failures.push('quitting a match kept its whole session in memory');
  if (latePipelines.length)
    failures.push(
      `first frames compiled ${latePipelines.length} pipelines: ${latePipelines.join()}`
    );
  if (!hudText.draws) failures.push('changed HUD text did not redraw');
  if (hudText.uploads) failures.push(`changed HUD text uploaded ${hudText.uploads} canvases`);
  console.log(
    JSON.stringify(
      {
        ok: failures.length === 0,
        ...result,
        hudText,
        staticShadows,
        worldDraws,
        photometry,
        canopy,
        indoorToWhiteCard,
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
