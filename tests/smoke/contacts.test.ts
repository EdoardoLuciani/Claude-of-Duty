/** What the HUD tells the player about soldiers, and what the game scores. */
import { test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import type { Soldier } from '../../src/ai/soldier.ts';
import { GameSystem } from '../../src/game/index.ts';
import type { PlayerSystem } from '../../src/player/index.ts';
import { WorldSystem } from '../../src/world/index.ts';
import { readWorldManifest } from '../../tools/lib/model-metadata-parse.ts';
import { type Box, hold, run, startAi } from '../lib/ai-fixture.ts';

const manifest = readWorldManifest(
  new URL('../../public/models/world/level.json', import.meta.url)
);

interface Play {
  game: GameSystem;
  player: PlayerSystem;
  spawn(x: number, z: number): Soldier;
  /** Play on for some seconds. */
  on(seconds: number): void;
  hints: { bearing: number; building: string; remaining: number }[];
  heard: number[];
}
/** The player stands at (0, 0) looking north, −Z. */
async function play(boxes: Box[] = []): Promise<Play> {
  const ai = await startAi(boxes),
    { ctx } = ai,
    player = ctx.get('player'),
    hints: Play['hints'] = [],
    heard: number[] = [];
  player.teleport({ x: 0, y: 1.7, z: 0 }, 0);
  player._syncHitbox();
  ctx.camera.position.set(0, 1.6, 0);
  ctx.camera.updateMatrixWorld(true);
  ctx.get('world').nearestBuilding = (): string => 'E3';
  ctx.config.deterministic = false;
  const game = new GameSystem();
  await game.init(ctx);
  ctx.events.on('hud:search', (e): number => hints.push(e));
  ctx.events.on('hud:heard', ({ bearing }): number => heard.push(bearing));
  return {
    game,
    player,
    spawn(x, z): Soldier {
      const soldier = ai.spawn('vanguard', new THREE.Vector3(x, 0, z), 0);
      hold(soldier);
      return soldier;
    },
    on: (seconds): void => run(ai, seconds, (): void => game.update(1 / 60, ctx)),
    hints,
    heard,
  };
}

test('a soldier in view gets a dot, which outlasts the sight of it', async (): Promise<void> => {
  const { game, spawn, on } = await play([[-3, 1.5, -8, 2, 3, 0.2]]);
  const { dots } = game.contacts;
  const soldier = spawn(0, -10);
  const behind = spawn(0, 10),
    covered = spawn(-4.5, -12);
  on(0.1);
  assert.deepEqual([...dots.keys()], [soldier], 'not one behind the player or a wall');
  assert.ok(!dots.has(behind) && !dots.has(covered));
  // It walks behind the wall; the dot stays where it was seen, then fades.
  soldier.position.set(0, 0, 14);
  soldier.controller.teleport(0, 0, 14);
  on(1);
  assert.equal(dots.get(soldier)?.hudZ, -10);
  on(1.5);
  assert.equal(dots.size, 0);
});

test('a shot gives a soldier away, and steps do while it is out of sight', async (): Promise<void> => {
  const { game, spawn, on, heard } = await play();
  const soldier = spawn(10, 10);
  on(0.2);
  assert.deepEqual([game.contacts.dots.size, heard.length], [0, 0], 'standing still is silent');
  hold(soldier, { move: 1 });
  on(1);
  assert.ok(heard.length === 2 && heard.every((b): boolean => b > 90 && b < 180), 'south east');
  hold(soldier, { move: 1, crouch: true });
  on(0.5);
  heard.length = 0;
  on(1);
  assert.equal(heard.length, 0, 'sneaking is silent');
  game.ctx.events.emit('weapon:fire', {
    actor: soldier,
    weapon: 'ai_rifle',
    origin: soldier.position,
    dir: new THREE.Vector3(0, 0, 1),
  });
  on(0.1);
  assert.ok(game.contacts.dots.has(soldier));
});

test('the last soldiers are hinted at after a quiet while', async (): Promise<void> => {
  const { game, player, spawn, on, hints } = await play();
  const near = spawn(8, 8),
    others = [spawn(-15, 15), spawn(-15, 18)];
  on(40);
  assert.equal(hints.length, 0, 'three are easy enough to find');
  others[0].die(near.position, new THREE.Vector3(0, 0, 1), 0);
  on(29);
  assert.equal(hints.length, 0);
  on(1.5);
  assert.deepEqual(hints, [{ bearing: 135, building: 'E3', remaining: 2 }]);
  on(15);
  assert.equal(hints.length, 2, 'it repeats');
  player.health.dead = true;
  on(40);
  player.health.dead = false;
  on(29);
  assert.equal(hints.length, 2, 'dying starts the wait again');
  on(1.5);
  assert.equal(hints.length, 3);
  game.ctx.events.emit('game:restart', {});
  on(29);
  assert.equal(hints.length, 3, 'and so does a new game');
});

test('only kills by the player score', async (): Promise<void> => {
  const { game, player, spawn } = await play();
  const target = spawn(0, -10),
    kill = { target, amount: 250, killed: true },
    { events } = game.ctx,
    deltas: number[] = [];
  events.on('score:change', ({ delta }): number => deltas.push(delta));
  target.alive = false;
  for (const source of [spawn(5, 5), undefined]) events.emit('damage:dealt', { ...kill, source });
  assert.deepEqual([game.score, game.kills], [0, 0]);
  events.emit('damage:dealt', { ...kill, source: player });
  events.emit('damage:dealt', { ...kill, source: player, headshot: true });
  assert.deepEqual([game.score, game.kills, deltas], [250, 2, [100, 150]]);
});

test('the nearest building matches its minimap label, indoors and out', (): void => {
  const world = new WorldSystem();
  world._inv = new THREE.Matrix4().fromArray(manifest.transform).invert();
  world.buildings = manifest.buildings;
  for (const { x, z, code } of manifest.minimap.labels)
    assert.equal(world.nearestBuilding(x, z), code);
  // In the street, closer to E3's wall than to the centre of any building across it.
  const e3 = manifest.buildings!.find(({ spec }): boolean => spec.id === 'E3')!.spec;
  const outside = new THREE.Vector3(e3.x - e3.w / 2 - 1, 0, e3.z + e3.d / 2 - 1).applyMatrix4(
    new THREE.Matrix4().fromArray(manifest.transform)
  );
  assert.equal(world.nearestBuilding(outside.x, outside.z), 'E3');
});
