import { spyOn, test, vi } from 'bun:test';
import assert from 'node:assert/strict';

import { Group } from 'three';

import type { EngineError } from '../../src/core/events.ts';
import { ModelSystem } from '../../src/core/models.ts';
import type { FrameHook, Subsystem } from '../../src/core/registry.ts';
import { addLifecycle, createCoreFixture } from '../lib/core-fixture.ts';

// A partial update is terminal: later gameplay hooks and later frames cannot
// continue mutating the simulation, even if something tries to unpause it.
test('an engine failure is terminal', async (): Promise<void> => {
  spyOn(console, 'error').mockImplementation((): void => {});
  for (const phase of ['fixedUpdate', 'update', 'lateUpdate', 'render']) {
    const { engine, registry } = createCoreFixture();
    const calls: string[] = [],
      errors: EngineError[] = [];
    const sys: Subsystem = {};
    const methods: FrameHook[] = ['fixedUpdate', 'update', 'lateUpdate'];
    for (const method of methods)
      sys[method] = (): void => {
        calls.push(method);
        if (method === phase) throw new Error(`broken ${phase}`);
      };
    addLifecycle(registry, 'broken', sys);
    addLifecycle(registry, 'after', {
      fixedUpdate: (): number => calls.push('after-fixed'),
      update: (): number => calls.push('after-update'),
      lateUpdate: (): number => calls.push('after-late'),
    });
    let renders = 0;
    addLifecycle(registry, 'render', {
      render(): void {
        renders++;
        if (phase === 'render') throw new Error('broken render');
      },
    });
    engine.events.on('engine:error', (e): number => errors.push(e));
    engine._running = true;
    engine.step(20);
    assert.equal(errors.length, 1);
    assert(engine.error);
    assert.equal(engine.error.method, phase);
    assert.equal(engine.input.enabled, false);
    assert.equal(engine.input.frozen, true);
    assert.equal(engine.time.dt, 0);
    assert.equal(engine._accum, 0);
    if (phase !== 'render') assert.equal(calls.at(-1), phase, 'no later hook after failure');
    else assert.equal(engine._running, false, 'render failures stop the loop');
    const count = calls.length,
      elapsed = engine.time.elapsed;
    engine.time.scale = 1;
    engine.step(40);
    assert.equal(calls.length, count);
    assert.equal(engine.time.elapsed, elapsed);
    assert.equal(errors.length, 1);
    assert.equal(renders, 2, 'simulation failure does not prevent presentation');
  }
  for (const origin of ['update-event', 'external-event', 'resize-hook']) {
    const { engine, registry } = createCoreFixture();
    const calls: string[] = [],
      errors: EngineError[] = [];
    const fault = (): void => {
      throw new Error(origin);
    };
    engine.events.on('damage:dealt', fault);
    engine.events.on('damage:dealt', (): number => calls.push('later listener'));
    engine.events.on('game:restart', (): void => {
      engine.events.emit('damage:dealt', { target: null, amount: 0 });
      calls.push('continued outer listener');
    });
    // A broken diagnostic subscriber cannot prevent the modal/recorder receiving
    // the original failure or replace it with a recursive engine:error failure.
    engine.events.on('engine:error', (): void => {
      throw new Error('broken diagnostic');
    });
    engine.events.on('engine:error', (e): number => errors.push(e));
    addLifecycle(registry, 'broken', {
      update(): void {
        engine.events.emit('game:restart', {});
        calls.push('continued update');
      },
      resize: origin === 'resize-hook' ? fault : (): void => {},
    });
    addLifecycle(registry, 'after', {
      update: (): number => calls.push('later update'),
      resize: (): number => calls.push('later resize'),
    });
    if (origin === 'update-event') engine.step(20);
    else if (origin === 'external-event')
      assert.throws((): void => engine.events.emit('game:restart', {}), /external-event/);
    else engine.resize();
    assert(engine.error);
    assert.equal(engine.error.message, origin);
    assert.equal(engine.error.system, origin === 'resize-hook' ? 'broken' : 'events');
    assert.equal(engine.error.method, origin === 'resize-hook' ? 'resize' : 'damage:dealt');
    assert.deepEqual(calls, [], 'nothing after the exception may execute');
    const count = calls.length,
      elapsed = engine.time.elapsed;
    engine.time.scale = 1;
    engine.resize();
    engine.step(40);
    engine.step(60);
    assert.equal(calls.length, count);
    assert.equal(engine.time.elapsed, elapsed);
    assert.deepEqual(errors, [engine.error]);
  }
  // resize() hooks may report a terminal failure without throwing. Rechecking
  // the error after each hook is not a constant condition (DeepScan #236542430).
  const { engine: resized, registry: resizeRegistry } = createCoreFixture();
  const resizeCalls: string[] = [];
  addLifecycle(resizeRegistry, 'reported', {
    resize(_w, _h, ctx): void {
      resizeCalls.push('reported');
      ctx.engine.fail('reported', 'resize', new Error('reported without throwing'));
    },
  });
  addLifecycle(resizeRegistry, 'later', {
    resize(): void {
      resizeCalls.push('later');
    },
  });
  resized.resize();
  assert(resized.error);
  assert.equal(resized.error.message, 'reported without throwing');
  assert.deepEqual(
    resizeCalls,
    ['reported'],
    'skip later hooks and notification after explicit failure'
  );

  // An asynchronous terminal failure during init must not mount later systems
  // or allow start() to schedule gameplay after the initialization rejection.
  const { engine: boot, registry: bootRegistry } = createCoreFixture();
  const failures: EngineError[] = [];
  let laterInit = false;
  boot.events.on('engine:error', (event): number => failures.push(event));
  addLifecycle(bootRegistry, 'render', {
    async init(ctx): Promise<void> {
      await Promise.resolve();
      ctx.engine.fail('render', 'deviceLost', new Error('lost during init'));
    },
  });
  addLifecycle(
    bootRegistry,
    'later',
    {
      init(): void {
        laterInit = true;
      },
    },
    ['render']
  );
  await assert.rejects(boot.init(), /lost during init/);
  boot.fail('render', 'deviceLost', new Error('duplicate notification'));
  boot.start();
  assert.equal(laterInit, false);
  assert.equal(boot._running, false);
  assert.equal(boot.input.enabled, false);
  assert.deepEqual(failures, [boot.error]);
  assert(boot.error);
  assert.equal(boot.error.message, 'lost during init');

  // onFirstRender completes only on a successful gameplay render, not on update/render/missing failure.
  for (const failure of [null, 'update', 'render', 'missing'] as const) {
    const { engine, registry } = createCoreFixture();
    engine.input.beginFrame = (): void => {};
    let completed = 0,
      renders = 0;
    engine.onFirstRender = (): void => {
      completed++;
    };
    addLifecycle(registry, 'game', {
      update(): void {
        if (failure === 'update') engine.fail('game', 'update', Error('controlled update failure'));
      },
    });
    addLifecycle(
      registry,
      'render',
      failure === 'missing'
        ? {}
        : {
            render(): void {
              renders++;
              assert.equal(completed, 0, 'completion cannot precede render returning');
              if (failure === 'render') throw Error('controlled render failure');
            },
          }
    );
    engine.step(0);
    assert.equal(completed, failure ? 0 : 1);
    if (!failure) {
      engine.step(0);
      assert.equal(completed, 1, 'one-shot completion');
      assert.equal(renders, 2, 'one gameplay render per step');
    }
  }
});

test('a navigation download failure propagates', async (): Promise<void> => {
  const models = new ModelSystem();
  models._loadWorldGLB = async (): Promise<Group> => new Group();
  const assets = {
    visual: 'visual',
    collision: 'collision',
    minimap: 'minimap.png',
    nav: 'nav.gz',
    sky: 'sky.gz',
  };
  vi.stubGlobal('fetch', async (input: Parameters<typeof fetch>[0]): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.endsWith('level.json')) return Response.json({ assets });
    if (url.endsWith('/sky.gz')) return new Response(Bun.gzipSync(new Uint8Array()));
    if (url.endsWith('/minimap.png')) return new Response(new Blob());
    return new Response(null, { status: 503 });
  });
  await assert.rejects(
    models._prefetchWorld(),
    /nav\.gz: HTTP 503/,
    'nav download failure propagates'
  );
});

// Teardown must silence events first, then report both sync and async failures after all owners.
test('teardown silences events first and reports every failure', async (): Promise<void> => {
  const order: string[] = [];
  spyOn(console, 'error').mockImplementation((): void => {});
  const { engine, registry } = createCoreFixture();
  engine.input.detach = async (): Promise<void> => {};
  engine.events.clear = (): void => {
    order.push('events');
  };
  addLifecycle(registry, 'last', {
    dispose(): void {
      order.push('last');
    },
  });
  addLifecycle(registry, 'sync', {
    dispose(): void {
      order.push('sync');
      throw Error('sync');
    },
  });
  addLifecycle(registry, 'async', {
    async dispose(): Promise<void> {
      order.push('async');
      throw Error('async');
    },
  });
  await assert.rejects(
    engine.dispose(),
    (e: unknown): boolean => e instanceof AggregateError && e.errors.length === 2
  );
  assert.deepEqual(order, ['events', 'async', 'sync', 'last']);
});
