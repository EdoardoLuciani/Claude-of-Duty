import assert from 'node:assert/strict';

import {
  BoxGeometry,
  DataUtils,
  Mesh,
  MeshBasicNodeMaterial,
  PerspectiveCamera,
  type Renderer,
  type RenderTarget,
  Scene,
  SpotLight,
  Texture,
  WebGPUBackend,
} from 'three/webgpu';

import { Engine } from '../../src/core/engine.ts';
import { RenderSystem } from '../../src/render/index-webgpu.ts';
import { createHdrMeter } from '../../src/render/meter-webgpu.ts';
import { warmFrame } from '../../src/render/warm-frame.ts';
import { createTestContext } from '../lib/context.ts';
import { fixture } from '../lib/fixture.ts';
import { captureMethod, renderFixture } from '../lib/render-fixture.ts';

// Teardown must report both sync and async failures, after all owners and events.
const order: string[] = [],
  error = console.error;
console.error = (): void => {};
try {
  const engine = fixture<Engine>({
    dispose: captureMethod(Engine.prototype, 'dispose'),
    stop(): void {},
    _onResize(): void {},
    input: fixture<Engine['input']>({ async detach(): Promise<void> {} }),
    events: fixture<Engine['events']>({
      clear(): void {
        order.push('events');
      },
    }),
    registry: fixture<Engine['registry']>({
      ordered: [
        {
          dispose(): void {
            order.push('last');
          },
        },
        {
          dispose(): void {
            order.push('sync');
            throw Error('sync');
          },
        },
        {
          async dispose(): Promise<void> {
            order.push('async');
            throw Error('async');
          },
        },
      ],
    }),
  });
  globalThis.removeEventListener = (): void => {};
  await assert.rejects(
    engine.dispose(),
    (e: unknown): boolean => e instanceof AggregateError && e.errors.length === 2
  );
  assert.deepEqual(order, ['async', 'sync', 'last', 'events']);
} finally {
  console.error = error;
  Reflect.deleteProperty(globalThis, 'removeEventListener');
}

// rAF scheduling stays native, but cancellation/deadline removes pending work.
const callbacks = new Map<number, FrameRequestCallback>();
let serial = 0,
  draws = 0;
globalThis.requestAnimationFrame = (cb): number => {
  callbacks.set(++serial, cb);
  return serial;
};
globalThis.cancelAnimationFrame = (id): void => {
  callbacks.delete(id);
};
const fireFrame = (): void => {
  const entry = callbacks.entries().next().value;
  assert(entry);
  const [id, callback] = entry;
  callbacks.delete(id); // The browser consumes a delivered rAF automatically.
  callback(performance.now());
};
try {
  const abort = new AbortController();
  const resumed = warmFrame(
    (): void => {
      draws++;
    },
    abort.signal,
    performance.now() + 1000
  );
  assert.equal(draws, 0);
  fireFrame();
  await resumed;
  assert.equal(draws, 1);
  assert.equal(callbacks.size, 0);
  const stalled = warmFrame(
    (): void => {
      draws++;
    },
    abort.signal,
    performance.now() + 5
  );
  await assert.rejects(stalled, /keep this tab visible/);
  assert.equal(callbacks.size, 0, 'pending rAF must be cancelled after timeout');
  assert.equal(draws, 1);
  const cancelled = warmFrame(
    (): void => {
      draws++;
    },
    abort.signal,
    performance.now() + 1000
  );
  abort.abort(Error('cancelled'));
  await assert.rejects(cancelled, /cancelled/);
  assert.equal(callbacks.size, 0);
  await assert.rejects(
    warmFrame(
      (): void => {
        draws++;
      },
      abort.signal,
      performance.now() + 1000
    ),
    /cancelled/
  );

  // A failed draw is terminal, but still restores what the warm itself staged:
  // hidden meshes, geometry ranges and shadow schedules.
  const owner = new RenderSystem(),
    camera = new PerspectiveCamera(60, 2, 0.1, 100);
  const mesh = new Mesh(new BoxGeometry(), new MeshBasicNodeMaterial());
  mesh.visible = false;
  mesh.geometry.setDrawRange(2, 12);
  // On-demand shadow maps redraw during the warm, then keep their schedule.
  const spot = new SpotLight();
  spot.castShadow = true;
  spot.shadow.autoUpdate = false;
  const scene = new Scene();
  scene.add(mesh, spot);
  let failed: unknown;
  owner.ctx = createTestContext({
    scene,
    viewScene: new Scene(),
    camera,
    viewCamera: camera.clone(),
    time: { elapsed: 0, raw: 0, dt: 0, fixed: 0, alpha: 0, scale: 1, frame: 42 },
    engine: fixture<Engine>({
      fail(_system, _method, e): void {
        failed = e;
      },
    }),
  });
  owner.renderer = fixture<Renderer>({
    backend: new WebGPUBackend(),
    setRenderTarget(): void {},
  });
  owner._warmAbort = new AbortController();
  owner._tagPrepassMesh = owner._tagViewMesh = (): void => {};
  let resets = 0;
  owner._graph = fixture<NonNullable<RenderSystem['_graph']>>({
    temporal: fixture<NonNullable<NonNullable<RenderSystem['_graph']>['temporal']>>({
      reset(): void {
        resets++;
      },
    }),
    render(): void {
      assert(spot.shadow.autoUpdate && spot.shadow.needsUpdate, 'warm on-demand shadow passes');
      throw Error('injected draw failure');
    },
  });
  const warm = owner.warmGraph();
  fireFrame();
  await assert.rejects(warm, /injected draw failure/);
  assert(failed instanceof Error);
  assert.match(failed.message, /injected draw failure/);
  assert.equal(resets, 1, 'warm frames never reach gameplay history');
  assert.equal(mesh.visible, false);
  assert.deepEqual(mesh.geometry.drawRange, { start: 2, count: 12 });
  assert.equal(callbacks.size, 0);
  assert.equal(owner.ctx.time.frame, 42);
  assert.equal(spot.shadow.autoUpdate || spot.shadow.needsUpdate, false);
  mesh.geometry.dispose();
  mesh.material.dispose();
} finally {
  Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
  Reflect.deleteProperty(globalThis, 'cancelAnimationFrame');
}

// Explicit fixed-target readback layout, including a wrong layout that would
// pass the old inferred-integer-stride test. Last valid exposure is not reset.
let pixels: Uint16Array | Float32Array = new Uint16Array(64 * 64 * 4),
  target: RenderTarget | null = null,
  warnings = 0;
for (let i = 0; i < pixels.length; i += 4) {
  pixels[i] = DataUtils.toHalfFloat(-1);
  pixels[i + 1] = DataUtils.toHalfFloat(1);
}
const renderer = renderFixture({
  xr: fixture<Renderer['xr']>({ enabled: false }),
  getRenderTarget: (): RenderTarget | null => target,
  setRenderTarget: (t): void => {
    target = t;
  },
  render(): void {},
  async readRenderTargetPixelsAsync(): Promise<Uint16Array | Float32Array> {
    return pixels;
  },
});
const meter = createHdrMeter(renderer, new Texture(), new Texture()),
  warn = console.warn;
try {
  assert.equal(await meter.sample(), 0.5);
  pixels.fill(0);
  assert.equal(await meter.sample(), null, 'no usable meter taps holds the previous target');
  console.warn = (): void => {
    warnings++;
  };
  pixels = new Uint16Array(256 + 63 * 512);
  assert.equal(await meter.sample(), null);
  pixels = new Float32Array(64 * 64 * 4);
  assert.equal(await meter.sample(), null);
  assert.equal(warnings, 1);
  assert.equal(target, null);
} finally {
  console.warn = warn;
  meter.dispose();
}
console.log(
  'teardown isolation, bounded/cancelled warmup, jitter restoration and meter layout passed'
);
