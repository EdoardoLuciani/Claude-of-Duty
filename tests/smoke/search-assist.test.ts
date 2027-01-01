/** Headless regressions for issue 277: last-enemy search assist. */
import { test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import type { Agent } from '../../src/ai/agent.ts';
import type { EngineEventMap } from '../../src/core/events.ts';
import { GameSystem } from '../../src/game/index.ts';
import type { SearchAgent, SearchCue, SearchState } from '../../src/game/search-assist.ts';
import { resetSearchState, tickSearchAssist } from '../../src/game/search-assist.ts';
import type { WorldSystem } from '../../src/world/index.ts';
import { WorldQueries } from '../../src/world/queries.ts';
import { readWorldManifest } from '../../tools/lib/model-metadata-parse.ts';
import { makeAgent, makeAi } from '../lib/agent-fixture.ts';
import { BrainPlayer } from '../lib/ai-brain-fixture.ts';
import { createTestContext } from '../lib/context.ts';
import { fixture } from '../lib/fixture.ts';

const manifest = readWorldManifest(
  new URL('../../public/models/world/level.json', import.meta.url)
);
const queries = new WorldQueries(manifest);
const ORIGIN = { x: 0, z: 0 };
const Q = 30;
const R = 15;

function agent(partial: Partial<SearchAgent> = {}): SearchAgent {
  return {
    alive: true,
    lastSeen: -Infinity,
    lastFired: -Infinity,
    position: { x: 0, z: -20 },
    ...partial,
  };
}

function fresh(): { quietSince: number; lastCueAt: number } {
  return { quietSince: -1, lastCueAt: -1 };
}

function tick(
  state: SearchState,
  now: number,
  agents: SearchAgent[],
  origin = ORIGIN
): SearchCue | null {
  return tickSearchAssist(state, now, agents, origin);
}

test('the cue bearing snaps to 45°', (): void => {
  const cases: Array<[number, number, number]> = [
    [0, -10, 0],
    [10, 0, 90],
    [0, 10, 180],
    [-10, 0, 270],
    [10, -10, 45],
    [10, 10, 135],
    [-10, 10, 225],
    [-10, -10, 315],
    [-1, -10, 0],
    [1, -10, 0],
    [0, 0, 0],
  ];
  for (const [dx, dz, deg] of cases) {
    const s = fresh();
    const position = { x: dx, z: dz };
    const enemies = [agent({ position })];
    tick(s, 0, enemies);
    assert.deepEqual(tick(s, Q, enemies), { bearing: deg, position, remaining: 1 });
  }
});

test('the nearest building matches its minimap label, indoors and out', (): void => {
  for (const { x, z, code } of manifest.minimap.labels)
    assert.equal(queries.nearestBuilding(x, z), code);
  // In the street, closer to E3's wall than to the centre of any building across it.
  const e3 = manifest.buildings!.find(({ spec }): boolean => spec.id === 'E3')!.spec;
  const outside = new THREE.Vector3(e3.x - e3.w / 2 - 1, 0, e3.z + e3.d / 2 - 1).applyMatrix4(
    new THREE.Matrix4().fromArray(manifest.transform)
  );
  assert.equal(queries.nearestBuilding(outside.x, outside.z), 'E3');
});

test('the assist triggers for a quiet survivor, not in contact or pause', (): void => {
  const north = [agent({ position: { x: 0, z: -12 } })];
  const s = fresh();
  assert.equal(tick(s, 0, north), null);
  assert.equal(s.quietSince, 0);
  assert.equal(tick(s, Q - 0.01, north), null);
  const cue = tick(s, Q, north);
  assert.ok(cue, 'reachable quiet survivor cues after the window');
  assert.equal(cue.bearing, 0);
  assert.equal(cue.remaining, 1);

  assert.equal(tick(s, Q + R - 0.01, north), null);
  const repeated = tick(s, Q + R, north);
  assert.ok(repeated);

  const frozen = fresh();
  tick(frozen, 10, north);
  assert.equal(tick(frozen, 10, north), null, 'paused elapsed time does not cue');

  const crowd = Array.from({ length: 6 }, (_, i): SearchAgent =>
    agent({ position: { x: i, z: -8 } })
  );
  const combat = fresh();
  assert.equal(tick(combat, Q + 40, crowd), null, 'no cue during multi-enemy combat');

  const live = fresh();
  assert.equal(tick(live, 10, [agent({ lastSeen: 9.5 })]), null);
  assert.equal(live.quietSince, -1, 'LOS grace is contact');
  const stale = fresh();
  assert.equal(tick(stale, 10, [agent({ lastSeen: 7.9 })]), null);
  assert.equal(stale.quietSince, 10, 'LOS grace has ended');
  const fired = fresh();
  assert.equal(tick(fired, 10, [agent({ lastFired: 8 })]), null);
  assert.equal(fired.quietSince, -1, 'muzzle flash is contact');

  assert.equal(
    tick(fresh(), 10, [agent({ alive: false }), agent({ staged: true })]),
    null,
    'non-wave actors do not arm the timer'
  );

  const drop = fresh();
  tick(drop, 0, [agent(), agent({ position: { x: 2, z: -8 } })]);
  assert.ok(tick(drop, Q, north), '2→1 without contact keeps the quiet timer');
});

test('GameSystem wires kills, score and cues', async (): Promise<void> => {
  type RecordedEvent =
    | { type: 'score:change'; payload: EngineEventMap['score:change'] }
    | { type: 'hud:search'; payload: EngineEventMap['hud:search'] };
  const events: RecordedEvent[] = [];
  const player = new BrainPlayer();
  player.position.set(0, 1, 0);
  const gameAgent = (): Agent => makeAgent({ position: new THREE.Vector3(0, 0, -20) });
  const quiet = gameAgent();
  const ai = makeAi();
  ai.agents = Array.from({ length: 6 }, (): Agent => gameAgent());
  const ctx = createTestContext({
    providers: { player, ai, world: fixture<WorldSystem>({ queries }) },
  });
  ctx.config.deterministic = false;
  ctx.time.dt = 1 / 60;
  ctx.camera.position.set(0, 1.6, 0);
  ctx.events.on('score:change', (payload): number =>
    events.push({ type: 'score:change', payload })
  );
  ctx.events.on('hud:search', (payload): number => events.push({ type: 'hud:search', payload }));
  ai.ctx = ctx;
  ai._wave = 3;
  ai._waveRemaining = 6;
  ai._wavePending = true;
  ai._nextWaveAt = ctx.time.elapsed + 10;
  const game = new GameSystem();
  await game.init(ctx);
  const hud = { score: 1, wave: 0, enemiesRemaining: 0, waveIncoming: false, nextWaveIn: 0 };
  game.fillHud(hud);
  assert.deepEqual(hud, {
    score: 0,
    wave: 3,
    enemiesRemaining: 6,
    waveIncoming: true,
    nextWaveIn: 10,
  });
  // Issue 608: AI-on-AI grenade kills must not award player score/shop credits.
  const kill = { target: gameAgent(), amount: 250, killed: true };
  for (const source of [gameAgent(), undefined]) {
    ctx.events.emit('damage:dealt', { ...kill, source });
    assert.equal(game.score, 0, 'non-player kills give no score');
    assert.equal(game.kills, 0, 'non-player kills give no kill credit');
  }
  assert.equal(events.filter((e): boolean => e.type === 'score:change').length, 0);
  for (const source of [player, { isPlayer: true }]) {
    for (const headshot of [false, true]) {
      const score = game.score;
      const kills = game.kills;
      const points = headshot ? 150 : 100;
      ctx.events.emit('damage:dealt', { ...kill, source, headshot });
      assert.equal(game.score, score + points, 'player kills retain normal rewards');
      assert.equal(game.kills, kills + 1);
      assert.deepEqual(events.at(-1), {
        type: 'score:change',
        payload: {
          score: game.score,
          delta: points,
          reason: headshot ? 'headshot' : 'elimination',
          kills: game.kills,
        },
      });
    }
  }
  game.reset();
  events.length = 0;

  let t = 0;
  const pump = (dt = 0): void => {
    t += dt;
    ctx.time.elapsed = t;
    game.update(ctx.time.dt, ctx);
  };
  const count = (): number => events.filter((e): boolean => e.type === 'hud:search').length;
  const six = Array.from({ length: 6 }, (): Agent => gameAgent());

  ai.agents = [quiet];
  pump(0);
  ai.agents = six;
  pump(20);
  ai.agents = [quiet];
  pump(0);
  pump(10);
  assert.equal(count(), 0, 're-entering after 6 enemies does not inherit an old timer');
  pump(Q - 10);
  assert.equal(count(), 1, 'fresh quiet window after multi-enemy combat');
  const last = events.at(-1);
  assert.ok(last?.type === 'hud:search');
  assert.deepEqual(last.payload, { bearing: 0, building: 'E3', remaining: 1 });

  const paused = count();
  ctx.time.dt = 0;
  pump(0);
  pump(0);
  assert.equal(count(), paused, 'paused elapsed time does not re-cue');
  ctx.time.dt = 1 / 60;

  // Arm, restart at 29s: without reset a cue would fire at 30s.
  events.length = 0;
  ctx.events.emit('game:restart', { source: 'test' });
  pump(0);
  pump(Q - 1);
  ctx.events.emit('game:restart', { source: 'test' });
  pump(0);
  pump(1);
  assert.equal(count(), 0, 'restart at 29s blocks the cue that would have fired at 30');
  pump(Q - 1);
  assert.equal(count(), 1, 'fresh 30s window after restart');

  events.length = 0;
  ctx.events.emit('game:restart', { source: 'test' });
  pump(0);
  ai.agents = [];
  pump(20);
  ai.agents = [quiet];
  pump(0);
  pump(10);
  assert.equal(count(), 0, 're-entering after 0 remaining does not inherit the old timer');
  pump(Q - 10);
  assert.equal(count(), 1, 'fresh quiet window after wave complete');

  events.length = 0;
  ctx.events.emit('player:death', { position: player.position, from: null, amount: 100 });
  player.health.dead = true;
  pump(Q - 1);
  assert.equal(count(), 0, 'death clears and blocks the cue');
  player.health.dead = false;
  pump(0);
  pump(1);
  assert.equal(count(), 0, 'respawn does not inherit the pre-death timer');
  pump(Q - 1);
  assert.equal(count(), 1, 'a fresh quiet window after respawn can still cue');

  ctx.config.deterministic = true;
  resetSearchState(game._search);
  events.length = 0;
  pump(0);
  pump(Q);
  assert.equal(count(), 0, 'deterministic captures skip the cue');
});
