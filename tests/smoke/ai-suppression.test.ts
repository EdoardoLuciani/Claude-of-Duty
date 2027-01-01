/** What soldiers notice of rounds that pass, and of those that hit. */
import { test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import type { Agent } from '../../src/ai/agent.ts';
import { AiSystem } from '../../src/ai/index.ts';
import { EventBus } from '../../src/core/registry.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import { BASE_ATTACHMENTS, buildDef } from '../../src/weapons/attachment-rules.ts';
import { ProjectileSim } from '../../src/weapons/ballistics.ts';
import type { WeaponId } from '../../src/weapons/defs.ts';
import { makeAgent } from '../lib/agent-fixture.ts';
import { createTestContext } from '../lib/context.ts';

const v = (x = 0, y = 1, z = 0): THREE.Vector3 => new THREE.Vector3(x, y, z);

/** Agents wired to the bus that real simulated rounds publish on. */
function range(agents: Agent[]): { events: EventBus; sim: ProjectileSim } {
  const events = new EventBus(),
    phys = new PhysicsSystem(),
    ai = new AiSystem();
  phys.ctx = createTestContext({ events });
  ai.agents = agents;
  ai.ctx = createTestContext({ events });
  ai._wireEvents(ai.ctx);
  return {
    events,
    sim: new ProjectileSim(createTestContext({ events, providers: { physics: phys } })),
  };
}

test('a soldier notices a near miss but keeps a steady aim', (): void => {
  const near = makeAgent({ position: v(5, 1, 1) });
  const far = makeAgent({ position: v(5, 1, 9) });
  const { sim } = range([near, far]);
  sim.spawn(v(0, 2), v(1, 0), buildDef('rifle', BASE_ATTACHMENTS), 0, {});
  for (let i = 0; i < 5; i++) sim.fixedUpdate(1 / 120);
  assert.deepEqual([near.suppression, near.shotAt], [0, true]);
  assert.equal(far.shotAt, false);
  near.shotAt = false;
  sim.spawn(v(0, 2), v(1, 0), buildDef('rifle', BASE_ATTACHMENTS), 0, far);
  for (let i = 0; i < 5; i++) sim.fixedUpdate(1 / 120);
  assert.equal(near.shotAt, false, "a teammate's round is no threat");
  near.applyDamage(10, 'torso', v(5, 1, 1));
  assert.ok(near.suppression > 0, 'a hit still rattles');

  near.crouch = true;
  assert.ok(near.eye.y < far.eye.y - 0.5, 'crouching lowers what a soldier sees');
});

test('a supersonic round cracks from its path without revealing the shooter', (): void => {
  const listen = (
    id: WeaponId,
    position: THREE.Vector3,
    opts: { maxRange?: number; blast?: boolean } = {}
  ): { agent: Agent; heard: number } => {
    const agent = makeAgent({ position });
    const hear = agent.hear.bind(agent);
    let heard = 0;
    agent.hear = (pos, loudness, kind): void => {
      if (agent.position.distanceTo(pos) <= loudness) heard++;
      hear(pos, loudness, kind);
    };
    const { events, sim } = range([agent]);
    const weapon = buildDef(id, { ...BASE_ATTACHMENTS, muzzle: 'suppressor' });
    if (opts.blast) events.emit('weapon:fire', { actor: null, weapon, origin: v(), dir: v(1, 0) });
    sim.spawn(v(), v(1, 0), { ...weapon, maxRange: opts.maxRange ?? 150 }, 0, {});
    for (let i = 0; i < 60; i++) sim.fixedUpdate(1 / 120);
    return { agent, heard };
  };
  // All of these stand beyond the suppressed M4's blast.
  const downrange = listen('rifle', v(80, 0, 20));
  assert.equal(downrange.heard, 1, 'one crack per round, however many segments it flies');
  assert.equal(downrange.agent.lastKnownKind, 'crack');
  assert.ok(downrange.agent.lastKnown.x > 60, 'the crack points at the path, not the shooter');
  assert.equal(downrange.agent.hasTarget, false);
  assert.equal(listen('rifle', v(-40, 0, 5)).heard, 0, 'no crack behind the shooter');
  assert.equal(listen('rifle', v(5, 0, 40)).heard, 0, 'no crack outside the Mach cone');
  assert.equal(
    listen('rifle', v(80, 0, 20), { maxRange: 30 }).heard,
    0,
    'a stopped round is quiet'
  );
  assert.equal(listen('mcx', v(80, 0, 5)).heard, 0, 'a subsonic round is silent in flight');
  assert.equal(listen('pistol', v(20, 0, 2)).heard, 1);
  assert.equal(listen('pistol', v(100, 0, 2)).heard, 0, 'the crack ends once drag slows the round');
  const near = listen('rifle', v(15, 0, 3), { blast: true });
  assert.equal(near.heard, 2);
  assert.equal(near.agent.lastKnownKind, 'gunfire', 'the located blast outranks the crack');
  // The round that hits a soldier cracks beside him first; the hit still shows its direction.
  const hit = listen('rifle', v(80, 0, 0)).agent;
  assert.equal(hit.lastKnownKind, 'crack');
  hit.applyDamage(1, 'torso', v(80), v(1, 0));
  assert.equal(hit.lastKnownKind, 'fire', 'the hit direction replaces the crack');
  assert.ok(hit.lastKnown.x < 70, 'the hit points back toward the shooter');
  hit.hear(v(80), 80, 'crack');
  assert.equal(hit.lastKnownKind, 'fire', 'the next crack does not erase the hit direction');
});
