import { test, vi } from 'bun:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Vector3 } from 'three';

import type { AiSystem } from '../../src/ai/index.ts';
import type { EngineContext } from '../../src/core/context.ts';
import type { TelemetryMark } from '../../src/dev/telemetry/format.ts';
import { TelemetrySystem } from '../../src/dev/telemetry/index.ts';
import { MarkPad } from '../../src/dev/telemetry/marks.ts';
import { Contacts } from '../../src/game/contacts.ts';
import { GameSystem } from '../../src/game/index.ts';
import { MarketSystem } from '../../src/market/index.ts';
import { WeaponSystem } from '../../src/weapons/index.ts';
import { readTelemetry } from '../../tools/lib/telemetry-archive.ts';
import { startAi } from '../lib/ai-fixture.ts';
import { createTestContext, createTestInput } from '../lib/context.ts';
import { fixture } from '../lib/fixture.ts';
import { initializePlayer, presentationViewmodel } from '../lib/player-fixture.ts';

const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);

/** The few page features the recorder needs. Returns the element made for each tag, by order. */
function stubPage(): Record<string, unknown>[] {
  const elements: Record<string, unknown>[] = [];
  const createElement = (): object => {
    const element = {
      style: {},
      value: '',
      append(): void {},
      remove(): void {},
      focus(): void {},
      click(): void {},
      getContext: (): null => null,
      toBlob: (done: (blob: Blob) => void): void => done(new Blob([JPEG])),
    };
    elements.push(element);
    return element;
  };
  vi.stubGlobal('document', { createElement, body: { append(): void {} } });
  vi.stubGlobal('location', { pathname: '/', search: '?telemetry=1' });
  vi.stubGlobal('window', {});
  vi.stubGlobal('addEventListener', (): void => {});
  vi.stubGlobal('requestAnimationFrame', (draw: () => void): void => draw());
  vi.stubGlobal('innerWidth', 1280);
  vi.stubGlobal('innerHeight', 720);
  return elements;
}

/** A player with a wound and two bandages, and everything else a sample reads. */
async function playContext(): Promise<{ ctx: EngineContext; ai: AiSystem }> {
  const input = createTestInput();
  input.action = (name): boolean => name === 'heal';
  const canvas = fixture<HTMLCanvasElement>({ width: 4, height: 4 });
  const base = createTestContext({ input, canvas });
  const player = initializePlayer(base);
  player.health.value = 40;
  player.healCtrl.bandages = 2;
  player.healCtrl.active = true;
  const weapons = new WeaponSystem();
  weapons.viewmodel = presentationViewmodel(base);
  const ai = await startAi([], { providers: { player } });
  const game = new GameSystem();
  game.ai = ai;
  const providers = { player, weapons, ai, game, market: new MarketSystem() };
  const ctx = createTestContext({ input, canvas, providers });
  game.contacts = new Contacts(ctx, ai);
  return { ctx, ai };
}

test('samples keep their rate, and stop while the game is paused', async (): Promise<void> => {
  stubPage();
  const { ctx } = await playContext();
  const recorder = new TelemetrySystem();
  recorder.init(ctx);
  recorder.lateUpdate(0.01);
  recorder.start();
  const frame = (ms: number, dt = 0.01): void => {
    ctx.time.raw = ms / 1000;
    recorder.lateUpdate(dt);
  };
  for (const ms of [0, 10, 40, 110]) frame(ms);
  frame(500, 0);
  const { playerSamples } = recorder.runs[0];
  assert.deepEqual(
    playerSamples.map(({ raw }): number | null => raw),
    [0, 0.11]
  );
  const [sample] = playerSamples;
  assert.deepEqual(
    [sample.health, sample.bandages, sample.healing, sample.actions],
    [40, 2, true, ['heal']]
  );
});

// Leaving the shop with a note open hands input back; closing the note must not take it away.
test('closing a note keeps its picture and does not take input back', async (): Promise<void> => {
  stubPage();
  const input = createTestInput();
  const canvas = fixture<HTMLCanvasElement>({ width: 4, height: 4 });
  const pad = new MarkPad(createTestContext({ input, canvas }));
  const mark: TelemetryMark = { t: 0, raw: 0, frame: 0, note: '', screenshot: null };
  input.enabled = false; // The shop is open.
  pad.add(mark);
  assert.equal(input.enabled, false);
  input.enabled = true; // The shop closes.
  assert(pad.handleKey('Enter'));
  assert.equal(input.enabled, true);
  const [picture] = await pad.screenshots([mark]);
  assert.equal(picture.name, mark.screenshot);
  assert.deepEqual(await picture.data.bytes(), JPEG);
});

// Until the file exists, closing the page would lose the runs.
test('leaving asks first until an export has finished', async (): Promise<void> => {
  stubPage();
  const listeners = new Map<string, (e: unknown) => void>();
  vi.stubGlobal('addEventListener', (type: string, run: (e: unknown) => void): void => {
    listeners.set(type, run);
  });
  vi.stubGlobal('removeEventListener', (type: string): boolean => listeners.delete(type));
  const { ctx } = await playContext();
  const recorder = new TelemetrySystem();
  recorder.init(ctx);
  recorder.start();
  const asks = (): boolean => {
    let asked = false;
    listeners.get('beforeunload')?.({ preventDefault: (): boolean => (asked = true) });
    return asked;
  };
  assert.equal(asks(), false);
  const play = (): void => {
    for (let i = 0; i < 60; i++) {
      ctx.time.raw += 0.1;
      recorder.lateUpdate(0.1);
    }
  };
  play();
  const saving = recorder.download();
  assert.equal(asks(), true, 'the export is still being packed');
  await saving;
  assert.equal(asks(), false);
  play();
  const leaving = recorder.dispose();
  assert.equal(asks(), true, 'the runs are still being saved on the way to the Start menu');
  await leaving;
  assert.equal(asks(), false);
});

// The archive must also open with the system tar, which is what users extract it with.
test('an export holds one file per run and the marks, and recording goes on', async (): Promise<void> => {
  const elements = stubPage();
  const { ctx, ai } = await playContext();
  const recorder = new TelemetrySystem();
  recorder.init(ctx);
  ctx.time.elapsed = 10; // Recording starts after warm-up.
  recorder.start();
  recorder.runs[0].marks.push({ t: 0, raw: 0, frame: 0, note: 'odd wall', screenshot: null });
  ctx.time.elapsed = 40;
  const soldier = ai.spawn('vanguard', new Vector3(), 0);
  const { events } = ctx;
  events.emit('wave:start', { wave: 4, enemies: 1 });
  const cause = { source: { isPlayer: true }, weapon: 'grenade', shot: 7 } as const;
  events.emit('damage:dealt', { target: soldier, amount: 80, killed: true, ...cause });
  events.emit('shot:fired', {
    shot: 8,
    shooter: soldier,
    weapon: 'ai_rifle',
    from: new Vector3(1, 2, 3.00049),
    aim: new Vector3(1, 0, 0),
    bore: new Vector3(1, 0, 0),
    targetAt: null,
    targetVisible: false,
    speed: 0,
    stance: 'stand',
    rounds: 3,
    spread: { rested: 0.01234, sway: 0 },
  });
  events.emit('player:death', { position: new Vector3(), from: null, amount: 100 });
  ctx.time.elapsed = 50; // The game-over screen is not part of the run.
  events.emit('game:restart', { source: 'test' });
  ctx.time.elapsed = 55;
  events.emit('wave:start', { wave: 1, enemies: 1 });
  await recorder.download();
  ctx.time.elapsed = 56;
  events.emit('wave:complete', { wave: 1, nextWave: 2, delay: 1 });
  assert.equal(recorder.runs[1].events.length, 2, 'exporting does not end the recording');

  const directory = mkdtempSync(join(tmpdir(), 'cod-telemetry-'));
  try {
    const path = join(directory, 'telemetry.tgz');
    const link = elements.at(-1)!;
    assert(typeof link.href === 'string');
    await Bun.write(path, await fetch(link.href));
    const { status, stdout } = spawnSync('tar', ['-tzf', path], { encoding: 'utf8' });
    assert.deepEqual([status, stdout], [0, 'run-1.json\nrun-2.json\n']);

    const [first, second] = await readTelemetry(path);
    assert.equal(first.marks[0].note, 'odd wall');
    const report = spawnSync(process.execPath, ['tools/telemetry.ts', path], { encoding: 'utf8' });
    assert.match(report.stdout, /run 1 +0:30, wave 4, 1 kills, death/);
    assert.match(report.stdout, /run 2 +0:05, wave 1, 0 kills, still playing/);
    assert.equal(second.events[0].t, 5, 'each run has its own clock');
    const [, kill, shot] = first.events;
    assert(kill.type === 'damage:dealt' && shot.type === 'shot:fired');
    assert.deepEqual([kill.data.target, kill.data.source], [`ai:${soldier.id}`, 'player']);
    assert.deepEqual([kill.data.weapon, kill.data.shot], ['grenade', 7]);
    assert.deepEqual(shot.data.from, [1, 2, 3]);
    assert.deepEqual(shot.data.spread, { rested: 0.01234, sway: 0 });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
