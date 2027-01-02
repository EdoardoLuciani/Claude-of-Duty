/** The trained network's orders, with stand-in weights that prefer chosen options. */
import { expect, spyOn, test } from 'bun:test';

import * as THREE from 'three';

import type { Agent } from '../../src/ai/agent.ts';
import type { AiSystem } from '../../src/ai/index.ts';
import { Belief } from '../../src/ai/squad-belief.ts';
import type { RigidBody } from '../../src/physics/rigidbody.ts';
import { WeaponSystem } from '../../src/weapons/index.ts';
import { giveBrain, makeAgent, makeAi } from '../lib/agent-fixture.ts';
import { brainAnimator, brainPhysics } from '../lib/ai-brain-fixture.ts';
import { createTestContext } from '../lib/context.ts';
import { fixture } from '../lib/fixture.ts';
import { openField } from '../lib/squad-map-fixture.ts';
import { testNav } from '../lib/test-nav.ts';

const ground = await testNav([[0, 0, 0, 32, 32]]);
const DT = 1 / 20;
/** Inputs of an option, in the order of `Options.describe`. */
const STAY = 0,
  DIRECT = 2,
  CROUCHED = 5,
  SHOOT = 6,
  BLAST = 26;

/** Soldiers on an open field. */
function squad(
  prefer: Readonly<Record<number, number>>,
  ...at: [x: number, z: number][]
): { ai: AiSystem; soldiers: Agent[]; run: (seconds: number) => void } {
  const ai = makeAi(ground);
  const player = ai.ctx.get('player');
  ai.ctx = createTestContext({ providers: { player, weapons: new WeaponSystem() } });
  giveBrain(ai, openField(prefer));
  for (const [x, z] of at)
    ai.agents.push(
      makeAgent({
        ai,
        ctx: ai.ctx,
        phys: brainPhysics(),
        animator: brainAnimator(),
        position: new THREE.Vector3(x, 0, z),
      })
    );
  ai.onAgentFire = (): number => 1;
  ai.playerPosition = (out): THREE.Vector3 => out.set(0, 1.1, 1e3); // out of range
  return {
    ai,
    soldiers: [...ai.agents],
    run(seconds): void {
      for (let t = 0; t < seconds; t += DT) {
        ai._pathBudget = ai.pathsPerFrame;
        ai.brain.update(DT);
        for (const a of ai.agents) a.update(DT);
      }
    },
  };
}

test('the network gives orders before there is any sign of the player', (): void => {
  const { soldiers, run } = squad({ [DIRECT]: 50 }, [-4, -4], [4, -4]);
  run(3);
  expect(soldiers.map((a): string | null => a.combatAction)).toEqual(['direct', 'direct']);
  for (const [i, { position }] of soldiers.entries())
    expect(position.distanceTo(new THREE.Vector3(i ? 4 : -4, 0, -4))).toBeGreaterThan(0.5);
});

test('the network picks the option it scores highest', (): void => {
  const { ai, soldiers, run } = squad({ [STAY]: 50, [CROUCHED]: 50, [SHOOT]: 50 }, [0, -4]);
  const [a] = soldiers;
  ai.playerPosition = (out): THREE.Vector3 => out.set(0, 1.1, 5);
  run(4);
  expect(a.hasTarget).toBe(true);
  expect([a.combatAction, a.crouch, a.wantFire]).toEqual(['stay', true, true]);
  expect(a.position.z).toBe(-4);

  a.phys = brainPhysics(false);
  run(0.1);
  expect(a.wantFire).toBe(false); // not without the player in view
});

test('a grenade landing beside a soldier makes them move', (): void => {
  const { ai, soldiers, run } = squad({ [STAY]: 10, [BLAST]: -200 }, [0, 0]);
  const [a] = soldiers;
  a.grenade.held = false;
  run(3);
  expect(a.position.length()).toBeLessThan(1);
  const position = new THREE.Vector3(0.5, 0, 0);
  ai._grenades.push(
    fixture<AiSystem['_grenades'][number]>({ fuse: 4, body: fixture<RigidBody>({ position }) })
  );
  run(0.5);
  expect(a.travel.hasMoveTarget).toBe(true);
  run(6); // not every decision happens to weigh a safe place
  expect(a.position.distanceTo(position)).toBeGreaterThan(5);
});

test('soldiers hear the player, more precisely the closer one of them is', (): void => {
  const { ai } = squad({ [STAY]: 50 }, [0, 0], [6, 0]);
  ai._wireEvents(ai.ctx);
  const hear = spyOn(Belief.prototype, 'hear');
  const step = (x: number, running: boolean): void =>
    void ai.ctx.events.emit('player:footstep', {
      position: new THREE.Vector3(x, 3, 4),
      surface: 'concrete',
      running,
      stance: 'stand',
    });
  step(0, true);
  step(0, false);
  step(6, true);
  const [loud, quiet, other] = hear.mock.calls;
  expect(loud.slice(0, 3)).toEqual([0, 3, 4]); // the floor they walk on
  expect(quiet[3]).toBeGreaterThan(loud[3]);
  expect(other[3]).toBe(loud[3]);
  step(60, true);
  expect(hear).toHaveBeenCalledTimes(3);
  hear.mockRestore();
});

test('a bullet gives the shooter away, and a blast does not', (): void => {
  const { ai, soldiers } = squad({ [STAY]: 50 }, [0, 0]);
  ai._wireEvents(ai.ctx);
  const hear = spyOn(Belief.prototype, 'hear');
  const hit = { target: soldiers[0], amount: 1 };
  ai.ctx.events.emit('damage:dealt', hit);
  expect(hear).toHaveBeenCalledTimes(0);
  ai.ctx.events.emit('damage:dealt', { ...hit, from: new THREE.Vector3(0, 1, 40) });
  expect(hear).toHaveBeenCalledTimes(1);
  hear.mockRestore();
});

test('a soldier off the known places still gets orders', (): void => {
  const { soldiers, run } = squad({ [DIRECT]: 50 }, [12, 0]);
  run(2);
  expect(soldiers[0].combatAction).toBe('direct');
  expect(soldiers[0].position.x).toBeLessThan(11);
});

test('a soldier told to stay forgets the route that failed', (): void => {
  const { soldiers, run } = squad({ [STAY]: 50 }, [0, 0]);
  const [a] = soldiers;
  a.travel.goTo(new THREE.Vector3(4, 0, 0));
  a.travel.failExecution();
  run(6);
  expect(a.recovery.attempts).toBe(0);
  expect(a.position.length()).toBeLessThan(0.1);
});

test('a new wave knows nothing of what the last one saw', (): void => {
  const { ai, soldiers, run } = squad({ [STAY]: 50 }, [0, 0], [3, 0]);
  const [a, next] = soldiers;
  ai.agents.pop();
  ai.playerPosition = (out): THREE.Vector3 => out.set(0, 1.1, 5);
  const sight = spyOn(Belief.prototype, 'sight');
  while (!sight.mock.calls.length) run(DT);
  run(DT); // seen again, after the squad last took stock
  a.alive = false;
  run(DT);
  sight.mockClear();
  next.phys = brainPhysics(false);
  ai.agents.push(next);
  run(2);
  expect(sight).toHaveBeenCalledTimes(0);
  sight.mockRestore();
});
