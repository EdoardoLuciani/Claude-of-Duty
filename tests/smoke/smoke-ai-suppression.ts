#!/usr/bin/env bun
/** Resolved rounds suppress and crack once per agent even when flight segments interleave. */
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
for (const pellets of [1, 8, 96]) {
  const events = new EventBus(),
    phys = new PhysicsSystem();
  phys.ctx = createTestContext({ events });
  let calls = 0;
  const a = makeAgent({ position: v(5, 1, 1), eyeHeight: 0, suppress: (): number => calls++ });
  const ai = new AiSystem();
  ai.agents = [a];
  ai.ctx = createTestContext({ events });
  ai._wireEvents(ai.ctx);
  const shooter = {},
    sim = new ProjectileSim(createTestContext({ events, providers: { physics: phys } }));
  const def = buildDef('shotgun', BASE_ATTACHMENTS);
  for (let i = 0; i < pellets; i++)
    sim.spawn({
      origin: v(),
      dir: v(1, 0),
      shooter,
      speed: def.muzzleVelocity,
      dragK: def.dragK,
      maxRange: def.maxRange,
    });
  for (let i = 0; i < 5; i++) sim.fixedUpdate(1 / 120);
  assert.equal(calls, pellets, `${pellets} interleaved rounds each suppress exactly once`);
  for (const off of ai._off) off();
  sim.clear();
}

{
  const events = new EventBus(),
    counts = [0, 0];
  const agents = counts.map((_, i): Agent =>
    makeAgent({ position: v(5, 1, 1), eyeHeight: 0, suppress: (): number => counts[i]++ })
  );
  const ai = new AiSystem();
  ai.agents = agents;
  ai.ctx = createTestContext({ events });
  ai._wireEvents(ai.ctx);
  const emit = (shot: number, from = v(), to = v(8), shooter = {}): void =>
    events.emit('bullet:segment', {
      shot,
      from,
      to,
      shooter,
      weapon: 'rifle',
      speed: 0,
      tracer: false,
    });
  // A, B, A, B: another round must not erase the first round's marker.
  for (const shot of [101, 102, 101, 102]) emit(shot);
  assert.deepEqual(counts, [2, 2], 'deduplication belongs to each receiver');
  emit(103, v(-10), v(-5));
  assert.deepEqual(counts, [2, 2], 'distant segments do not suppress or consume a history slot');
  emit(103);
  assert.deepEqual(counts, [3, 3], 'a later near segment of the same round still counts');
  agents[1].alive = false;
  emit(104, v(), v(8), agents[0]);
  assert.deepEqual(counts, [3, 3], 'self and dead receivers do not consume a history slot');
  agents[1].alive = true;
  emit(104);
  assert.deepEqual(counts, [4, 4]);
  for (const off of ai._off) off();
}
// A supersonic round cracks from its flight path; it never gives the shooter away.
{
  const listen = (
    id: WeaponId,
    position: THREE.Vector3,
    opts: { maxRange?: number; blast?: boolean } = {}
  ): { agent: Agent; heard: number } => {
    const events = new EventBus(),
      phys = new PhysicsSystem();
    phys.ctx = createTestContext({ events });
    const agent = makeAgent({ position });
    const hear = agent.hear.bind(agent);
    let heard = 0;
    agent.hear = (pos, loudness, kind): void => {
      if (agent.position.distanceTo(pos) <= loudness) heard++;
      hear(pos, loudness, kind);
    };
    const ai = new AiSystem();
    ai.agents = [agent];
    ai.ctx = createTestContext({ events });
    ai._wireEvents(ai.ctx);
    const weapon = buildDef(id, { ...BASE_ATTACHMENTS, muzzle: 'suppressor' });
    const sim = new ProjectileSim(createTestContext({ events, providers: { physics: phys } }));
    if (opts.blast)
      events.emit('weapon:fire', { actor: null, weapon, seed: 0, origin: v(), dir: v(1, 0) });
    sim.spawn({
      origin: v(),
      dir: v(1, 0),
      shooter: {},
      weapon,
      speed: weapon.muzzleVelocity,
      dragK: weapon.dragK,
      maxRange: opts.maxRange ?? 150,
    });
    for (let i = 0; i < 60; i++) sim.fixedUpdate(1 / 120);
    for (const off of ai._off) off();
    return { agent, heard };
  };
  // All of these stand beyond the suppressed M4's blast.
  const downrange = listen('rifle', v(80, 0, 20));
  assert.equal(downrange.heard, 1, 'one crack per round, however many segments it flies');
  assert.equal(downrange.agent.lastKnownKind, 'sound');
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
}
console.log('smoke-ai-suppression: ok');
