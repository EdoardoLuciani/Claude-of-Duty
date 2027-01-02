import { test, vi } from 'bun:test';
import assert from 'node:assert/strict';

import { Vector3 } from 'three';

import type { AiSystem } from '../../src/ai/index.ts';
import { RIFLE, type Soldier } from '../../src/ai/soldier.ts';
import { type Box, hold, run, startAi } from '../lib/ai-fixture.ts';

const WALL: Box = [0, 1.5, 3, 8, 3, 0.2];

/** Stand the player at a place, on the real capsule that bullets hit. */
function playerAt(ai: AiSystem, x: number, z: number): void {
  const player = ai.ctx.get('player');
  player.teleport({ x, y: 1.7, z }, 0);
  player._syncHitbox();
}
const soldierAt = (ai: AiSystem, x: number, z: number, yaw = 0): Soldier =>
  ai.spawn('vanguard', new Vector3(x, 0, z), yaw);

test('a soldier shoots who it has seen for a moment, and nobody behind a wall', async (): Promise<void> => {
  for (const boxes of [[], [WALL]]) {
    const ai = await startAi(boxes);
    playerAt(ai, 0, 8);
    const soldier = soldierAt(ai, 0, 0);
    hold(soldier, { fire: true });
    let hits = 0;
    ai.ctx.events.on('damage:dealt', ({ target }): void => {
      if (target !== soldier) hits++;
    });
    run(ai, 0.3);
    assert.equal(soldier.rounds, RIFLE.magazine, 'nobody shoots at once');
    run(ai, 1.5);
    assert.equal(soldier.rounds < RIFLE.magazine && hits > 5, !boxes.length);
    assert.equal(ai.squad.age < 1, !boxes.length, 'the squad knows only what it saw');
  }
});

test('an empty rifle is reloaded before it fires again', async (): Promise<void> => {
  const ai = await startAi();
  playerAt(ai, 0, 8);
  const soldier = soldierAt(ai, 0, 0);
  hold(soldier, { fire: true });
  soldier.power = 0;
  const shots: number[] = [];
  ai.ctx.events.on('weapon:fire', (): number => shots.push(ai.ctx.time.elapsed));
  run(ai, 8);
  const pause = Math.max(...shots.slice(1).map((t, i): number => t - shots[i]));
  assert.ok(shots.length > RIFLE.magazine && pause >= RIFLE.reload, `paused ${pause} s`);
});

test('a teammate in the way holds fire', async (): Promise<void> => {
  const ai = await startAi();
  playerAt(ai, 0, 8);
  const soldier = soldierAt(ai, 0, 0),
    mate = soldierAt(ai, 0, 2);
  hold(soldier, { fire: true });
  hold(mate);
  // The mate hides the player's body, but not his head.
  run(ai, 3);
  assert.equal(mate.health, 100);
});

test('bodies keep apart', async (): Promise<void> => {
  const ai = await startAi();
  playerAt(ai, 0, 4);
  // Two meet head on, and both walk into the player.
  const pair = [soldierAt(ai, -3, 4, Math.PI / 2), soldierAt(ai, 3, 4.1, -Math.PI / 2)];
  for (const soldier of pair) hold(soldier, { move: 1 });
  let closest = Infinity;
  run(ai, 2, (): void => {
    const [a, b] = pair.map(({ position }): Vector3 => position);
    const player = ai.ctx.get('player').feetPosition;
    closest = Math.min(closest, a.distanceTo(b), a.distanceTo(player), b.distanceTo(player));
  });
  assert.ok(closest > 0.4 && closest < 0.8, `${closest.toFixed(2)} m`);
});

test('what one soldier sees or hears, all know', async (): Promise<void> => {
  const ai = await startAi();
  playerAt(ai, 0, 8);
  for (const x of [-15, 15]) hold(soldierAt(ai, x, -15, Math.PI));
  run(ai, 1);
  assert.equal(ai.squad.age, Infinity, 'nobody looks that way');
  const origin = new Vector3(0, 1.5, 8);
  ai.ctx.events.emit('intel:noise', { position: origin, loudness: 10 });
  assert.equal(ai.squad.age, Infinity, 'too quiet');
  ai.ctx.events.emit('intel:noise', { position: origin, loudness: 60 });
  assert.ok(ai.squad.age === 0 && ai.squad.last.distanceTo(origin) < 12);
});

test('the network sees the same wherever a fight is and whichever way it faces', async (): Promise<void> => {
  const seen = [0, 1, 2, 3].map(async (quarter): Promise<Float32Array> => {
    const yaw = (quarter * Math.PI) / 2,
      turned = (x: number, z: number): [number, number] => [
        Math.round(x * Math.cos(yaw) + z * Math.sin(yaw)),
        Math.round(z * Math.cos(yaw) - x * Math.sin(yaw)),
      ],
      [bx, bz] = turned(4, 4);
    const ai = await startAi([[bx, 1, bz, 2, 2, 2]]);
    playerAt(ai, ...turned(0, 8));
    const soldier = soldierAt(ai, 0, 0, yaw);
    hold(soldier);
    hold(soldierAt(ai, ...turned(-4, 2), yaw));
    run(ai, 1.5);
    soldier.look();
    return soldier.inputs;
  });
  const [first, ...rest] = await Promise.all(seen);
  for (const inputs of rest)
    for (const [i, value] of inputs.entries())
      assert.ok(Math.abs(value - first[i]) < 0.15, `input ${i}: ${first[i]} and ${value}`);
});

test('a thrown grenade comes down on the last known place', async (): Promise<void> => {
  for (const away of [8, 16, 30]) {
    const ai = await startAi();
    const soldier = soldierAt(ai, 0, -15);
    ai.squad.learn(new Vector3(0, 1.2, away - 15));
    soldier.grenades = 1;
    let landed: Vector3 | null = null;
    const blank = soldier.net.draw.bind(soldier.net);
    soldier.net.draw = (rng, picks): void => {
      blank(rng, picks);
      picks.set([0, 0, 0, 0, 1]);
    };
    run(ai, 4, (): void => {
      ai.phys.fixedUpdate(1 / 60);
      const [grenade] = soldier.squad.field.grenades;
      if (!landed && grenade?.body.position.y < 0.15) landed = grenade.body.position.clone();
    });
    assert.ok(landed, 'it was thrown');
    const off = (landed as Vector3).distanceTo(new Vector3(0, 0, away - 15));
    assert.ok(off < 2, `${off.toFixed(1)} m off at ${away} m`);
  }
});

test('the way shown to walk leads around walls', async (): Promise<void> => {
  const ai = await startAi([WALL]),
    { grid } = ai,
    steps = new Int32Array(grid.size),
    goal = new Vector3(0, 0, 6);
  let cell = grid.cell(new Vector3());
  grid.spread([grid.cell(goal)], [cell], steps);
  const at = new Vector3();
  for (let n = 0; n < 40 && steps[cell]; n++) {
    const next = grid.ahead(cell, steps);
    assert.ok(steps[next] < steps[cell]);
    cell = next;
    at.fromArray(grid.at, cell * 3);
    assert.ok(Math.abs(at.z - 3) > 0.3 || Math.abs(at.x) > 4, 'through the wall');
  }
  assert.ok(at.distanceTo(goal) < 1);
});

test('waves come after the shop, hide from the player and grow', async (): Promise<void> => {
  const ai = await startAi([[3, 2, 0, 0.3, 4, 40]]),
    { ctx } = ai,
    hud = { wave: 0, enemiesRemaining: 0, waveIncoming: false, nextWaveIn: 0 },
    enemies: number[] = [];
  ctx.events.on('wave:start', (e): number => enemies.push(e.enemies));
  const waiting = (): number => {
    ai.fillHud(hud);
    return hud.nextWaveIn;
  };
  ctx.config.deterministic = false;
  ctx.events.emit('game:restart', {}); // which also puts the player back at their spawn
  playerAt(ai, 18, 18);
  const opening = waiting();
  assert.ok(opening > 0);
  run(ai, opening - 0.5);
  assert.equal(ai.agents.length, 0);
  for (let wave = 1; wave <= 3; wave++) {
    run(ai, waiting() + 0.1);
    waiting();
    assert.deepEqual([hud.wave, hud.waveIncoming], [wave, false]);
    for (const { position } of ai.agents) assert.ok(position.x < 3, 'beyond the wall');
    for (const a of ai.agents) a.hurt(1000, a.position, new Vector3(0, 0, 1));
    run(ai, 0.1);
    assert.ok(waiting() > 0, 'the next one is coming');
  }
  assert.deepEqual(enemies, [1, 2, 3]);

  ctx.events.emit('game:restart', {});
  assert.equal(waiting(), opening, 'a restart begins again');
  assert.equal(hud.wave, 0);
  vi.stubGlobal('location', { search: '?enemies=0' });
  ctx.events.emit('game:restart', {});
  waiting();
  assert.equal(hud.waveIncoming, false, 'an empty map stays empty');
});
