import { test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import type { EngineEventMap } from '../../src/core/events.ts';
import type { Input } from '../../src/core/input.ts';
import { Rng } from '../../src/core/rng.ts';
import { IntelSystem } from '../../src/intel/index.ts';
import type { PlayerSystem } from '../../src/player/index.ts';
import { UiSystem } from '../../src/ui/index.ts';
import type { AmmoPickups } from '../../src/weapons/ammo-pickups.ts';
import { WeaponSystem } from '../../src/weapons/index.ts';
import { ammoPickupFixture } from '../lib/ammo-pickup-fixture.ts';
import { createTestContext, createTestInput } from '../lib/context.ts';
import type { TestProviders } from '../lib/context.ts';
import { initializePlayer } from '../lib/player-fixture.ts';

type PromptData = Parameters<UiSystem['setPrompt']>[0];
interface AmmoHarness {
  pickups: AmmoPickups;
  owner: WeaponSystem;
  ctx: import('../../src/core/context.ts').EngineContext;
  input: Input;
  player: PlayerSystem;
  intel: IntelSystem;
  prompts: (PromptData & { owner: unknown })[];
  cleared: unknown[];
  events: EngineEventMap['ammo:pickup'][];
}
function harness(): AmmoHarness {
  const prompts: (PromptData & { owner: unknown })[] = [],
    cleared: unknown[] = [];
  const events: EngineEventMap['ammo:pickup'][] = [];
  const input = createTestInput();
  const providers: TestProviders = {};
  const ctx = createTestContext({ input, providers });
  const player = initializePlayer(ctx);
  const ui = new UiSystem();
  ui.setPrompt = (p: PromptData, owner: unknown): void => {
    prompts.push({ ...p, owner });
  };
  ui.clearPrompt = (owner: unknown): void => {
    cleared.push(owner);
  };
  const intel = new IntelSystem();
  intel.blocksUse = (): boolean => false;
  providers.player = player;
  providers.ui = ui;
  providers.intel = intel;
  ctx.events.on('ammo:pickup', (payload): void => {
    events.push(payload);
  });
  const owner = new WeaponSystem();
  owner.ctx = ctx;
  owner.rng = new Rng(123);
  owner.player = player;
  owner.state.spares.length = 0;
  return {
    pickups: ammoPickupFixture(owner),
    owner,
    ctx,
    input,
    player,
    intel,
    prompts,
    cleared,
    events,
  };
}

function matricesMatch(pickups: AmmoPickups): void {
  const actual = new THREE.Matrix4();
  for (const mesh of pickups._batches) {
    assert.equal(mesh.count, pickups.items.length);
    for (const [i, { group }] of pickups.items.entries()) {
      group.updateMatrix();
      mesh.getMatrixAt(i, actual);
      actual.elements.forEach((n, j): void =>
        assert(Math.abs(n - group.matrix.elements[j]) < 1e-6)
      );
    }
  }
}

test('the cap evicts the oldest pickup and every pickup shares one pair of batches', (): void => {
  const { pickups, ctx } = harness();
  const spawned = Array.from({ length: 33 }, (_, i): AmmoPickups['items'][number] => {
    const item = pickups.spawn({ x: i * 2, y: i * 0.1, z: -i });
    assert.equal(item.expires, 180);
    assert.equal(item.group.position.y, i * 0.1 + 0.035);
    matricesMatch(pickups);
    return item;
  });
  spawned.shift();
  assert.deepEqual(pickups.items, spawned);
  assert.deepEqual(ctx.scene.children, [pickups.visual]);
  assert.deepEqual(pickups.visual.children, pickups._batches);
  for (const index of [0, 15, 29]) {
    pickups._remove(pickups.items[index]);
    spawned.splice(index, 1);
    assert.deepEqual(pickups.items, spawned, 'the rest keep their order');
    matricesMatch(pickups);
  }
  const yaw = pickups.items[0].group.rotation.y;
  ctx.time.elapsed = 2.5;
  pickups.update(0.25);
  assert.equal(pickups.items[0].group.rotation.y, yaw + 0.25 * 0.28);
  assert.equal(
    pickups.items[0].group.position.y,
    pickups.items[0].baseY + Math.sin(2.5 * 1.8 + pickups.items[0].phase) * 0.025
  );
  matricesMatch(pickups);
  pickups.clear();
  assert.equal(ctx.scene.children.length, 0);
  matricesMatch(pickups);
  const reused = pickups.spawn({ x: -40, y: 10, z: 25 });
  matricesMatch(pickups);
  ctx.time.elapsed = reused.expires - 0.001;
  pickups.update(0.01);
  assert.equal(pickups.items.length, 1);
  ctx.time.elapsed = reused.expires;
  pickups.update(0.01);
  assert.equal(pickups.items.length, 0);
  matricesMatch(pickups);
});

// Nearest item, hold reset/decay, expiry and owner-scoped cleanup; intel and
// busy/dead/paused hands still have priority over ammunition.
test('the nearest pickup is held, with intel and busy hands first', (): void => {
  const h = harness(),
    { pickups, ctx, input, owner, intel, prompts, cleared, events } = h;
  const first = pickups.spawn({ x: 1, y: 0, z: 0 });
  const nearest = pickups.spawn({ x: 0.2, y: 0, z: 0 });
  input.down.add('KeyT');
  pickups.update(0.2);
  assert.equal(pickups._nearest, nearest);
  assert.equal(prompts.at(-1)?.owner, 'ammo');
  input.down.clear();
  pickups.update(0.04);
  assert.equal(pickups._hold, 0.1);
  input.down.add('KeyT');
  pickups._remove(nearest);
  assert.equal(pickups._hold, 0);
  assert.equal(cleared.at(-1), 'ammo');
  pickups.update(0.2);
  assert.equal(pickups._nearest, first);
  const assertBlocked = (): void => {
    pickups.update(0.5);
    assert.equal(pickups._nearest, null);
    assert.equal(owner.state.reserve, 0);
  };
  const block = <T, K extends keyof T>(target: T, key: K, value: T[K]): void => {
    const previous = target[key];
    target[key] = value;
    assertBlocked();
    target[key] = previous;
  };
  block(intel, 'blocksUse', (): boolean => true);
  block(owner, 'disabled', true);
  for (const item of ['grenade', 'radio'] as const) {
    assert(owner._hands.hold(item));
    assertBlocked();
    owner._hands.reset();
  }
  block(input, 'frozen', true);
  block(input, 'enabled', false);
  block(h.player.health, 'dead', true);
  block(h.player, 'controlEnabled', false);
  block(h.player.healCtrl, 'active', true);
  pickups.update(0.1);
  assert.equal(pickups._nearest, first);
  pickups.update(0);
  assert.equal(pickups._nearest, null, 'a paused frame drops the interaction');
  pickups.update(0.45);
  assert.deepEqual(owner.state.spares, [owner.current.magSize]);
  assert.equal(prompts.at(-1)?.sub, '+1 full magazine · hold');
  assert.equal(pickups.items.length, 0);
  assert.equal(events[0].amount, owner.current.magSize);
  assert.equal(events[0].pack, 'magazine');
  assert.equal(events[0].replacedSpare, false);
  assert.equal(events[0].weapon, owner.current);
  assert.equal(owner.current.id, 'pistol');
  assert(events[0].position.equals(first.group.position));
  matricesMatch(pickups);
  pickups.spawn({ x: 0, y: 0, z: 0 });
  pickups.update(0.1);
  ctx.time.elapsed = 180;
  pickups.update(0.1);
  assert.equal(pickups._nearest, null);
});

test('the prompt distinguishes a replacement from a spare', (): void => {
  const { pickups, input, owner, prompts, events } = harness();
  const capacity = owner.current.magSize;
  owner.state.spares.push(capacity, capacity, capacity, 2);
  pickups.spawn({ x: 0, y: 0, z: 0 });
  input.down.add('KeyT');
  pickups.update(0.45);
  assert.equal(prompts.at(-1)?.sub, 'Replace lowest spare · hold');
  assert.deepEqual(owner.state.spares, Array<number>(4).fill(capacity));
  assert.equal(events[0].amount, capacity - 2);
  assert.equal(events[0].replacedSpare, true);
  assert.equal(pickups.items.length, 0);
});

test('low ammo always drops a pickup and a stocked gun drops some', (): void => {
  const { pickups, owner } = harness();
  const point = new THREE.Vector3(1, 2, 3);
  const dropRate = (): number => {
    const deaths = 2000;
    let drops = 0;
    for (let i = 0; i < deaths; i++) {
      pickups.onActorDeath({ actor: null, point, impulse: new THREE.Vector3() });
      drops += pickups.items.length;
      pickups.clear();
    }
    return drops / deaths;
  };
  assert.equal(dropRate(), 1, 'a player without spares is always resupplied');
  owner.fillSpares(owner.state, 4);
  const stocked = dropRate();
  assert(Math.abs(stocked - 0.38) < 0.04, `stocked drop rate: ${stocked}`);
});
