import assert from 'node:assert/strict';

import * as THREE from 'three';

/**
 * One round damages an actor once. Capsule hitboxes used to re-enter as 18 mm
 * sheets, so a 33-damage rifle body shot applied ~4× and one-shot 100 HP.
 */
import type { EngineEventMap } from '../../src/core/events.ts';
import { EventBus } from '../../src/core/registry.ts';
import { Rng } from '../../src/core/rng.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import { LAYER } from '../../src/physics/surfaces.ts';
import { PlayerSystem } from '../../src/player/index.ts';
import { ProjectileSim } from '../../src/weapons/ballistics.ts';
import { createTestContext } from '../lib/context.ts';

const HITBOXES: [string, number, number, number, number, number, number, number, number][] = [
  ['head', 0, 1.62, 0, 0, 1.78, 0, 0.098, 4.0],
  ['torso', 0, 1.18, 0, 0, 1.55, 0, 0.185, 1.0],
  ['torso', 0, 0.92, 0, 0, 1.18, 0, 0.175, 0.9],
  ['arm', 0.22, 1.35, 0.05, 0.45, 1.05, 0.25, 0.072, 0.65],
  ['arm', -0.22, 1.35, 0.05, -0.45, 1.05, 0.25, 0.072, 0.65],
  ['leg', 0.1, 0.92, 0, 0.12, 0.08, 0.04, 0.105, 0.7],
  ['leg', -0.1, 0.92, 0, -0.12, 0.08, 0.04, 0.105, 0.7],
];

const events = new EventBus();
const rng = new Rng(0x5eed1234);
const phys = new PhysicsSystem();
phys.ctx = createTestContext({ events, rng });
phys.rng = rng.fork();
phys.ballistics.rng = phys.rng;

const actor = { id: 'enemy' };
for (const [part, ax, ay, az, bx, by, bz, r, dmg] of HITBOXES) {
  phys
    .addCollider({
      shape: 'capsule',
      layer: LAYER.ACTOR,
      surface: 'flesh',
      owner: actor,
      part,
      radius: r,
      damageScale: dmg,
    })
    .setSegment(ax, ay, az, bx, by, bz);
}

function fire(y: number): EngineEventMap['damage:dealt'][] {
  const dealt: EngineEventMap['damage:dealt'][] = [];
  const off = events.on('damage:dealt', (e): void => {
    dealt.push(e);
  });
  phys.fireBullet({
    origin: { x: 0, y, z: 4 },
    dir: { x: 0, y: 0, z: -1 },
    damage: 33,
    penetration: 1.0,
    maxDist: 20,
  });
  off();
  return dealt;
}

const chest = fire(1.36);
assert.equal(chest.length, 1, `chest events=${chest.length}`);
assert.equal(chest[0].headshot, false);
assert.ok(chest[0].amount > 28 && chest[0].amount < 36, `chest amount=${chest[0].amount}`);

const head = fire(1.7);
assert.equal(head.length, 1, `head events=${head.length}`);
assert.equal(head[0].headshot, true);
assert.ok(head[0].amount > 110 && head[0].amount < 145, `head amount=${head[0].amount}`);

const sim = new ProjectileSim(
  createTestContext({ events, rng, providers: { physics: phys, player: new PlayerSystem() } })
);
const proj: number[] = [];
events.on('damage:dealt', (e): void => {
  proj.push(e.amount);
});
sim.spawn({
  origin: new THREE.Vector3(0, 1.36, 4),
  dir: new THREE.Vector3(0, 0, -1),
  speed: 880,
  damage: 33,
  penetration: 1.0,
  dragK: 0.00119,
  maxRange: 420,
  weapon: { id: 'rifle' },
  tracer: false,
});
for (let i = 0; i < 8; i++) sim.fixedUpdate(1 / 120);
assert.equal(sim.live.length, 1, 'penetrated round continues timed flight');
assert.equal(proj.length, 1, 'initial contact damages once');
for (let i = 0; i < 240 && sim.live.length; i++) sim.fixedUpdate(1 / 120);
assert.equal(sim.live.length, 0, 'surviving round eventually reaches range');
assert.equal(proj.length, 1, `projectile events=${proj.length}`);
assert.ok(proj[0] > 28 && proj[0] < 36, `projectile amount=${proj[0]}`);

console.log('smoke-hit-damage: ok');
