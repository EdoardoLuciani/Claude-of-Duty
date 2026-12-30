import { test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import { AiSystem } from '../../src/ai/index.ts';
/** Respawn must publish the reset damage capsule before nested restart consumers run. */
import { OPENING_WAVE_DELAY } from '../../src/ai/tuning.ts';
import { EventBus } from '../../src/core/registry.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import { PlayerSystem } from '../../src/player/index.ts';
import type { PlayerStance } from '../../src/player/tuning.ts';
import { HEALING, HEALTH, STANCE } from '../../src/player/tuning.ts';
import { emptyCover, emptyNav } from '../lib/agent-fixture.ts';
import { createTestContext, type TestProviders } from '../lib/context.ts';
import { flatWorld, initializePlayer } from '../lib/player-fixture.ts';

interface RespawnFixture {
  player: PlayerSystem;
  events: EventBus;
  ai: AiSystem;
  placementOrigins: THREE.Vector3[];
  populate: () => number;
}
function fixture(dead: boolean, stance: PlayerStance): RespawnFixture {
  const spawn = { position: new THREE.Vector3(12, 2, 20), yaw: 0.7 };
  const world = flatWorld();
  world.spawnPoints = [spawn, { position: new THREE.Vector3(-60, 2, -40), yaw: 0 }];
  const events = new EventBus();
  const physics = new PhysicsSystem();
  physics.groundHeight = (): number => 2;
  const providers: TestProviders = { world, physics };
  const ctx = createTestContext({ events, providers });
  const player = initializePlayer(ctx);
  providers.player = player;
  player.movement.teleport(-35, 0, -45);
  player.movement.stance = stance;
  player.movement.stanceWant = stance;
  player.movement.leanAmount = 0.8;
  player.movement.leanOffsetX = 0.25;
  player.movement.leanOffsetZ = -0.15;
  player.rig.eye = STANCE[stance].eye;
  player.health.value = dead ? 0 : 25;
  player.health.dead = dead;
  player._death.active = dead;
  player.controlEnabled = !dead;
  player.healCtrl.bandages = 0;
  player._syncHitbox();
  assert(player.hitbox);
  assert.equal(player.hitbox.enabled, !dead, 'old death collider starts disabled');
  assert.equal(player.hitbox.ax, -35);
  assert.equal(player.hitbox.bx, -34.75, 'old capsule includes lean');

  const ai = new AiSystem();
  ai.ctx = ctx;
  const placementOrigins: THREE.Vector3[] = [];
  ai.playerPosition = function (out, sample): THREE.Vector3 {
    const result = AiSystem.prototype.playerPosition.call(this, out, sample);
    placementOrigins.push(result.clone());
    return result;
  };
  // Exercise populate's actual origin selection, without constructing/rendering soldiers.
  const populate = (): number => ai.populate({ squads: 1, perSquad: 0 });
  events.on('game:restart', populate);
  return { player, events, ai, placementOrigins, populate };
}

function assertReset(player: PlayerSystem): void {
  assert.equal(player.dead, false);
  assert.equal(player.health.value, HEALTH.max);
  assert.equal(player.health.armour, HEALTH.plateSize);
  assert.equal(player.bandages, HEALING.startCount);
  assert.equal(player.stance, 'stand');
  assert.equal(player.rig.eye, STANCE.stand.eye);
  assert.equal(player.movement.leanAmount, 0);
  assert.equal(player.movement.leanOffsetX, 0);
  assert.equal(player.movement.leanOffsetZ, 0);
  assert.deepEqual(player.position.toArray(), [12, 2.03, 20]);
  assert.ok(player.hitbox);
  assert.equal(player.hitbox.enabled, true, 'reset capsule is enabled synchronously');
  const c = player.hitbox;
  assert.deepEqual([c.ax, c.ay, c.az], [12, 2.03 + 0.3, 20]);
  assert.deepEqual([c.bx, c.by, c.bz], [12, 2.03 + STANCE.stand.height - 0.3, 20]);
}

for (const dead of [true, false])
  test(`respawning a ${dead ? 'dead' : 'living'} player syncs the capsule`, (): void => {
    for (const stance of ['crouch', 'prone'] as const) {
      const { player, events, ai, placementOrigins, populate } = fixture(dead, stance);
      let respawns = 0;
      events.on('player:respawn', ({ position }): void => {
        respawns++;
        assertReset(player);
        assert.equal(player._death.active, false);
        assert.equal(player.controlEnabled, true);
        assert.deepEqual(position.toArray(), player.position.toArray());
        populate(); // A synchronous nested observer must already see the new capsule.
      });
      events.emit('game:restart', { source: 'test' });
      assertReset(player);
      assert.equal(respawns, dead ? 1 : 0, 'living respawn retains its no-death-event behavior');
      assert.equal(placementOrigins.length, dead ? 2 : 1);
      const expectedY = 2.03 + STANCE.stand.height * 0.62;
      for (const origin of placementOrigins) {
        assert.deepEqual(
          origin.toArray(),
          [12, expectedY, 20],
          'actual populate uses reset origin'
        );
      }
      for (const sample of [0, 1, 2]) {
        const origin = ai.playerPosition(new THREE.Vector3(), sample);
        assert.equal(origin.x, 12);
        assert.equal(origin.z, 20);
      }
    }
  });
test('a restart rearms the opening wave', (): void => {
  const ai = new AiSystem();
  const ctx = createTestContext();
  ai.ctx = ctx;
  ai.grid = emptyNav();
  ai.cover = emptyCover(new PhysicsSystem());
  ai.populate = (): number => 6;
  ctx.config.deterministic = false;
  ai.startWave(2);

  const nextWaveIn = (): number => {
    const hud = { wave: 0, enemiesRemaining: 0, waveIncoming: false, nextWaveIn: 0 };
    ai.fillHud(hud);
    return hud.nextWaveIn;
  };
  const starts: number[] = [];
  ctx.events.on('wave:start', ({ wave }): void => {
    starts.push(wave);
  });
  ctx.events.on('wave:complete', (): never => assert.fail('no clear before the first wave'));
  ai.resetForNewGame();
  assert.equal(nextWaveIn(), OPENING_WAVE_DELAY);
  ctx.time.elapsed += OPENING_WAVE_DELAY - 0.5;
  ai._updateWaves(ctx);
  assert.deepEqual(starts, []);
  ctx.time.elapsed += 0.5;
  ai._updateWaves(ctx);
  assert.deepEqual(starts, [1]);
  assert.equal(ai._wavePending, false);

  // `?enemies=0` never queues a wave, including after a restart.
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { search: '?telemetry=1&enemies=0' },
  });
  try {
    ai.resetForNewGame();
    ctx.time.elapsed += OPENING_WAVE_DELAY + 1;
    ai._updateWaves(ctx);
    assert.deepEqual(starts, [1]);
    assert.equal(ai._wavePending, false);
  } finally {
    Reflect.deleteProperty(globalThis, 'location');
  }
});
