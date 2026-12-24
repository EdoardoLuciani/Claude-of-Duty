/**
 * Bun smoke test for telemetry archives — no browser.
 *
 *   bun test ./tests/smoke/smoke-telemetry.ts
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock } from 'node:test';

import Info from 'three/src/renderers/common/Info.js';
import WebGPUBackend from 'three/src/renderers/webgpu/WebGPUBackend.js';
import type { Renderer } from 'three/webgpu';

import { AiSystem } from '../../src/ai/index.ts';
import type { Engine } from '../../src/core/engine.ts';
import type { WorldManifest, WorldPrefetch } from '../../src/core/model-metadata.ts';
import { ModelSystem } from '../../src/core/models.ts';
import { TelemetrySystem } from '../../src/dev/telemetry.ts';
import { GameSystem } from '../../src/game/index.ts';
import { MarketSystem } from '../../src/market/index.ts';
import { HealController } from '../../src/player/heal.ts';
import { Health } from '../../src/player/health.ts';
import { PlayerSystem } from '../../src/player/index.ts';
import { Movement } from '../../src/player/movement.ts';
import type { RenderSystem } from '../../src/render/index-webgpu.ts';
import { WeaponSystem } from '../../src/weapons/index.ts';
import { createTestContext, createTestInput } from '../lib/context.ts';
import { addLifecycle, createCoreFixture } from '../lib/core-fixture.ts';
import { fixture } from '../lib/fixture.ts';

function telemetryMeta(revision: string): NonNullable<TelemetrySystem['meta']> {
  return { startedAt: '', provenance: { revision, world: 'unknown' } };
}

// Provenance is the loaded world, not a newly deployed manifest. An older
// session's pending read must not overwrite a restarted recording either.
{
  const { promise, resolve } = Promise.withResolvers<WorldPrefetch>();
  const recorder = new TelemetrySystem();
  const meta = fixture<WorldManifest>({
    sourceHash: 'loaded-A',
    assets: {
      visual: 'visual-A',
      collision: 'collision-A',
      minimap: 'minimap-A',
      sky: 'sky-A',
      nav: 'nav-A',
    },
  });
  const models = new ModelSystem();
  models.worldPrefetch = promise;
  recorder.ctx = createTestContext({ providers: { models } });
  const first = (recorder.meta = telemetryMeta('code-A'));
  const fetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    (): never => {
      throw new Error('must not request deployment B');
    },
    { preconnect: fetch.preconnect }
  );
  try {
    recorder._fillWorldProvenance();
    recorder.meta = telemetryMeta('next-session');
    resolve(fixture<WorldPrefetch & { then?: undefined }>({ meta }, ['then']));
    await recorder._provenanceReady;
    assert(typeof first.provenance.world === 'object');
    assert.equal(first.provenance.world.sourceHash, 'loaded-A');
    assert.equal(first.provenance.world.nav, 'nav-A');
    assert.equal(recorder.meta.provenance.world, 'unknown');
  } finally {
    globalThis.fetch = fetch;
  }
}

// Canonical healing events and live inventory/progress survive recording.
{
  const recorder = new TelemetrySystem();
  const input = createTestInput();
  const info = new Info();
  const render = fixture<RenderSystem>({
    renderer: fixture<Renderer>({ info, backend: new WebGPUBackend() }),
    render(): void {
      info.reset(); // Three clears the per-frame counters before each frame's draws.
      info.render.drawCalls = 7;
    },
  });
  input.action = (name): boolean => name === 'heal';
  const ctx = createTestContext({ input });
  const player = new PlayerSystem();
  player.ctx = ctx;
  player.movement = new Movement(ctx, player);
  player.health = new Health(ctx, null);
  player.health.value = 40;
  player.healCtrl = new HealController(player);
  player.healCtrl.bandages = 2;
  player.healCtrl.active = true;
  player.healCtrl.progress = 0.5;
  const ai = new AiSystem();
  ai.ctx = ctx;
  ai.getWaveState = (): ReturnType<AiSystem['getWaveState']> => ({
    number: 0,
    remaining: 0,
    total: 0,
    incoming: false,
    nextIn: 0,
  });
  recorder.ctx = createTestContext({
    engine: fixture<Engine>({ error: null, gameplaySuspended: false }),
    input,
    providers: {
      player,
      weapons: new WeaponSystem(),
      ai,
      game: new GameSystem(),
      market: new MarketSystem(),
      render,
    },
  });
  recorder.ctx.time.frame = 1;
  recorder.recording = true;
  recorder.badge = fixture<HTMLDivElement>({ textContent: '' });
  recorder._wrapRender();
  const frame = (now: number): void => {
    recorder.ctx.time.raw = now / 1000;
    const clock = mock.method(performance, 'now', (): number => now);
    render.render(recorder.ctx);
    clock.mock.restore();
  };
  for (const now of [0, 10, 40, 110]) frame(now);
  const [first, sample] = recorder.playerSamples;
  assert.equal(recorder.playerSamples.length, 2);
  assert.equal(first.drawCallsFrame, 7, 'samples see the frame that was just drawn');
  assert.deepEqual([first.frameMs, first.frameMsMax], [null, null]);
  assert.deepEqual([sample.frameMs, sample.frameMsMax], [36.667, 70]);
  assert.deepEqual(sample.actions, ['heal']);
  assert.deepEqual([sample.bandages, sample.healing, sample.healProgress], [2, true, 0.5]);
  for (const phase of ['start', 'cancel', 'complete'] as const)
    recorder._recordEvent('player:heal', {
      phase,
      amount: phase === 'complete' ? 50 : 0,
      health: 40,
      bandages: 2,
      reason: phase,
    });
  assert.deepEqual(
    recorder.events.map((e): unknown => e.phase),
    ['start', 'cancel', 'complete']
  );
  assert.equal(recorder.events[2].amount, 50);
}

const wallGaps = (recorder: TelemetrySystem): (number | null)[] =>
  recorder.hitches.map((hitch): number | null => hitch.wallMs);

// The adaptive hitch threshold. A machine slower than the 50 ms floor has to raise
// the bar instead of logging every frame — an earlier version fed the baseline
// only from frames under the threshold, so on a 10 fps machine it could never
// move and all 300 frames of a steady stream were logged.
const sim = (frames: number[]): (number | null)[] => {
  const recorder = new TelemetrySystem();
  const render = fixture<RenderSystem>({ renderer: fixture<Renderer>({ info: new Info() }) });
  recorder.ctx = createTestContext({ providers: { render } });
  recorder.badge = fixture<HTMLDivElement>({ textContent: '' });
  let now = 0;
  recorder._probeFrame(now);
  for (const ms of frames) {
    now += ms;
    recorder._probeFrame(now);
  }
  return wallGaps(recorder);
};
const steady = (ms: number): number[] => Array<number>(300).fill(ms);
assert.deepEqual(sim([...steady(16.7), 2000]), [2000]);
assert.equal(sim(steady(100)).length, 4, 'a 10 fps machine stops logging its own frames');
assert.equal(sim([...steady(100), 2000]).at(-1), 2000);
assert.equal(sim(steady(52.6)).length, 1);
assert.equal(sim(steady(50)).length, 0);

// Gameplay stops at the market and restart handoffs, but the frames still draw.
{
  const { engine, registry } = createCoreFixture();
  const render = { renderer: fixture<Renderer>({ info: new Info() }), render(): void {} };
  addLifecycle(registry, 'render', render);
  const recorder = new TelemetrySystem();
  recorder.ctx = engine.ctx;
  recorder.badge = fixture<HTMLDivElement>({ textContent: '' });
  recorder.recording = true;
  recorder._nextPlayerRaw = recorder._nextEnemyRaw = Infinity;
  recorder._wrapRender();

  let now = 0;
  const clock = mock.method(performance, 'now', (): number => now);
  const step = (ms = 16): void => engine.step((now += ms));
  try {
    step();
    engine.setGameplaySuspended(true);
    for (let i = 0; i < 128; i++) step();
    engine.setGameplaySuspended(false);
    step();
    assert.deepEqual(wallGaps(recorder), [], 'steady renders across a handoff are not hitches');

    step(89);
    engine.setGameplaySuspended(true);
    step(96);
    engine.setGameplaySuspended(false);
    step(105);
    assert.deepEqual(
      wallGaps(recorder),
      [89, 96, 105],
      'real gaps count in play and across the suspension'
    );
  } finally {
    clock.mock.restore();
  }
}

// A crash stops recording samples, not drawing: a pending mark still gets its picture.
{
  const { engine, registry } = createCoreFixture();
  addLifecycle(registry, 'render', { render(): void {} });
  const recorder = new TelemetrySystem();
  recorder.ctx = engine.ctx;
  recorder.recording = true;
  recorder._wrapRender();
  const grab = mock.method(recorder, '_grab', (): void => {});
  recorder._grabQueue.push({ label: 'manual', note: '', screenshot: null });
  engine.error = { system: 'ai', method: 'update', message: 'crash' };
  engine.step(16);
  assert.equal(grab.mock.callCount(), 1);
}

// Leaving the shop with a note open hands input back; closing the note must not take it away.
{
  const input = createTestInput();
  const player = new PlayerSystem();
  player.setControlEnabled = (on): void => {
    player.controlEnabled = on;
  };
  const recorder = new TelemetrySystem();
  recorder.ctx = createTestContext({ input, providers: { player } });
  recorder.badge = fixture<HTMLDivElement>({ textContent: '' });
  recorder._note = fixture<HTMLDivElement>({
    style: fixture<CSSStyleDeclaration>({ display: '' }),
  });
  recorder._noteInput = fixture<HTMLInputElement>({ value: '', focus(): void {} });
  input.enabled = false; // The shop is open.
  player.controlEnabled = true;
  recorder._openNote({ label: 'manual', note: '', screenshot: null });
  input.enabled = true; // The shop closes.
  recorder._closeNote();
  assert.deepEqual([input.enabled, input.frozen, player.controlEnabled], [true, false, true]);
}

// Browsers freeze a long frame's script list; a stall with several scripts must survive.
{
  const recorder = new TelemetrySystem();
  recorder.recording = true;
  const scripts = Object.freeze([
    { duration: 5, sourceFunctionName: 'minor' },
    { duration: 80, sourceFunctionName: 'major' },
  ]);
  recorder._recordTask(
    fixture<PerformanceEntry & { scripts: unknown; blockingDuration: number }>({
      entryType: 'long-animation-frame',
      startTime: 0,
      duration: 90,
      blockingDuration: 40,
      scripts,
    })
  );
  const [task] = recorder.longTasks;
  assert.deepEqual([task.ms, task.blockingMs], [90, 40]);
  assert.deepEqual(task.scripts, [
    { ms: 80, fn: 'major', url: null, type: null, forcedMs: null },
    { ms: 5, fn: 'minor', url: null, type: null, forcedMs: null },
  ]);
}

// The archive must open with the system tar, which is what users extract it with.
const archiveDir = mkdtempSync(join(tmpdir(), 'cod-telemetry-'));
try {
  const archive = join(archiveDir, 'telemetry.tgz');
  const recorder = new TelemetrySystem();
  recorder.ctx = createTestContext();
  recorder.meta = telemetryMeta('code-A');
  recorder.badge = fixture<HTMLDivElement>({ textContent: '' });
  const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);
  const mark = { label: 'manual', note: '', screenshot: null };
  recorder.markers.push(mark);
  recorder._shots.set(mark, Promise.resolve(new Blob([jpeg])));
  const anchor = { href: '', click(): void {} };
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  try {
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: { createElement: (): typeof anchor => anchor },
    });
    const result = await recorder.download();
    assert(result);
    const tgz = await (await fetch(anchor.href)).arrayBuffer();
    assert.equal(tgz.byteLength, result.bytes);
    writeFileSync(archive, Buffer.from(tgz));
  } finally {
    if (original) Object.defineProperty(globalThis, 'document', original);
    else Reflect.deleteProperty(globalThis, 'document');
  }
  const extract = (name: string): Buffer => {
    const result = spawnSync('tar', ['-xzOf', archive, name]);
    assert.equal(result.status, 0, `tar failed: ${result.error?.message ?? String(result.stderr)}`);
    return result.stdout;
  };
  assert.equal(extract('telemetry.json').toString(), JSON.stringify(recorder.snapshot()));
  assert.deepEqual(extract('marks/001.jpg'), Buffer.from(jpeg));
} finally {
  rmSync(archiveDir, { recursive: true, force: true });
}

console.log('telemetry smoke ok');
