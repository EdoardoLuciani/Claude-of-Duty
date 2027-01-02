/** Respawn must publish the reset damage capsule before nested restart consumers run. */
import { test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import { EventBus } from '../../src/core/registry.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import { PlayerSystem } from '../../src/player/index.ts';
import type { PlayerStance } from '../../src/player/tuning.ts';
import { HEALING, HEALTH, STANCE } from '../../src/player/tuning.ts';
import { createTestContext, type TestProviders } from '../lib/context.ts';
import { flatWorld, initializePlayer } from '../lib/player-fixture.ts';

function fixture(dead: boolean, stance: PlayerStance): { player: PlayerSystem; events: EventBus } {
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
  return { player, events };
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
      const { player, events } = fixture(dead, stance);
      let respawns = 0;
      events.on('player:respawn', ({ position }): void => {
        respawns++;
        assertReset(player);
        assert.equal(player._death.active, false);
        assert.equal(player.controlEnabled, true);
        assert.deepEqual(position.toArray(), player.position.toArray());
      });
      events.emit('game:restart', { source: 'test' });
      assertReset(player);
      assert.equal(respawns, dead ? 1 : 0, 'living respawn retains its no-death-event behavior');
    }
  });
