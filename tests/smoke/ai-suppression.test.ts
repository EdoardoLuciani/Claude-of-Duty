/** Resolved rounds suppress and crack once per agent even when flight segments interleave. */
import { test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import { STATE } from '../../src/ai/agent-state.ts';
import type { Agent } from '../../src/ai/agent.ts';
import { AiSystem } from '../../src/ai/index.ts';
import type { SquadBrain } from '../../src/ai/squad-brain.ts';
import type { Squad } from '../../src/ai/squad.ts';
import { EventBus } from '../../src/core/registry.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import { BASE_ATTACHMENTS, buildDef } from '../../src/weapons/attachment-rules.ts';
import { ProjectileSim } from '../../src/weapons/ballistics.ts';
import type { WeaponId } from '../../src/weapons/defs.ts';
import { makeAgent } from '../lib/agent-fixture.ts';
import { createTestContext } from '../lib/context.ts';
import { fixture } from '../lib/fixture.ts';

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

for (const pellets of [1, 8, 96])
  test(`${pellets} interleaved rounds each suppress once`, (): void => {
    let calls = 0;
    const a = makeAgent({ position: v(5, 1, 1), eyeHeight: 0, suppress: (): number => calls++ });
    const shooter = {},
      { sim } = range([a]);
    const def = buildDef('shotgun', BASE_ATTACHMENTS);
    for (let i = 0; i < pellets; i++) sim.spawn(v(), v(1, 0), def, 0, shooter);
    for (let i = 0; i < 5; i++) sim.fixedUpdate(1 / 120);
    assert.equal(calls, pellets, `${pellets} interleaved rounds each suppress exactly once`);
    sim.clear();
  });

test('the pellets of one shell suppress as one shot', (): void => {
  let calls = 0;
  const a = makeAgent({ position: v(5, 1, 1), eyeHeight: 0, suppress: (): number => calls++ });
  const { sim } = range([a]);
  const def = buildDef('shotgun', BASE_ATTACHMENTS);
  for (let blast = 1; blast <= 2; blast++) {
    for (let i = 0; i < 8; i++) sim.spawn(v(), v(1, 0), def, i, {});
    for (let i = 0; i < 5; i++) sim.fixedUpdate(1 / 120);
    assert.equal(calls, blast);
    sim.clear();
  }
});

test('suppression deduplicates per round and receiver', (): void => {
  const counts = [0, 0];
  const agents = counts.map((_, i): Agent =>
    makeAgent({ position: v(5, 1, 1), eyeHeight: 0, suppress: (): number => counts[i]++ })
  );
  const { events } = range(agents);
  const emit = (shot: number, from = v(), to = v(8), shooter = {}): void =>
    events.emit('bullet:segment', {
      shot,
      from,
      to,
      shooter,
      weapon: 'rifle',
      speed: 0,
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
});

test('a learned soldier notices a near miss but keeps a steady aim', (): void => {
  const squad = fixture<Squad>({ brain: fixture<SquadBrain>({}) });
  const learned = makeAgent({ position: v(5, 1, 1), state: STATE.COMBAT, squad });
  const scripted = makeAgent({ position: v(5, 1, -1) });
  const { sim } = range([learned, scripted]);
  sim.spawn(v(0, 2), v(1, 0), buildDef('rifle', BASE_ATTACHMENTS), 0, {});
  for (let i = 0; i < 5; i++) sim.fixedUpdate(1 / 120);
  assert.ok(scripted.suppression > 0);
  assert.deepEqual([learned.suppression, learned.shotAt], [0, true]);
  learned.applyDamage(10, 'torso', v(5, 1, 1));
  assert.ok(learned.suppression > 0, 'a hit still rattles');

  assert.equal(learned.eye.y, scripted.eye.y);
  learned.crouch = scripted.crouch = true;
  assert.ok(learned.eye.y < scripted.eye.y - 0.5, 'crouching lowers what a learned soldier sees');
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
  assert.equal(
    downrange.agent.noteEvidence(v(), 'report', 0),
    true,
    'a squad report replaces a crack'
  );
});
