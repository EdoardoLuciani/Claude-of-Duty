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
import { presentationViewmodel } from '../lib/player-fixture.ts';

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
    renderer: fixture<Renderer>({ info }),
    render(): void {
      info.reset(); // Three clears the per-frame counters before each frame's draws.
      info.render.drawCalls = 7;
    },
  });
  input.action = (name): boolean => name === 'heal';
  const ctx = createTestContext({ input });
  const player = new PlayerSystem();
  player.ctx = ctx;
  player.movement = new Movement(ctx);
  player.health = new Health(ctx, null);
  player.health.value = 40;
  player.healCtrl = new HealController(player);
  player.healCtrl.bandages = 2;
  player.healCtrl.active = true;
  player.healCtrl.progress = 0.5;
  const weapons = new WeaponSystem();
  weapons.viewmodel = presentationViewmodel(ctx);
  const ai = new AiSystem();
  ai.ctx = ctx;
  ai.getWaveState = (): ReturnType<AiSystem['getWaveState']> => ({
    number: 0,
    remaining: 0,
    incoming: false,
    nextIn: 0,
  });
  recorder.ctx = createTestContext({
    engine: fixture<Engine>({ error: null, gameplaySuspended: false }),
    input,
    providers: {
      player,
      weapons,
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
    render.render(recorder.ctx);
  };
  for (const now of [0, 10, 40, 110]) frame(now);
  const [first, sample] = recorder.playerSamples;
  assert.equal(recorder.playerSamples.length, 2);
  assert.equal(first.drawCallsFrame, 7, 'samples see the frame that was just drawn');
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
    recorder.events.map((e): unknown => e.data.phase),
    ['start', 'cancel', 'complete']
  );
  assert.equal(recorder.events[2].data.amount, 50);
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
