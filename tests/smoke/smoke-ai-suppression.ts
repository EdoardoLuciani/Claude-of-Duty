#!/usr/bin/env bun
/** Resolved rounds suppress once per agent even when flight segments interleave. */
import assert from 'node:assert/strict';

import * as THREE from 'three';

import type { Agent } from '../../src/ai/agent.ts';
import { AiSystem } from '../../src/ai/index.ts';
import { EventBus } from '../../src/core/registry.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import { BASE_ATTACHMENTS, buildDef } from '../../src/weapons/attachment-rules.ts';
import { ProjectileSim } from '../../src/weapons/ballistics.ts';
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
console.log('smoke-ai-suppression: ok');
