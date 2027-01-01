/** The trained network's orders, with stand-in weights that prefer chosen options. */
import { expect, test } from 'bun:test';

import * as THREE from 'three';

import type { Agent } from '../../src/ai/agent.ts';
import type { AiSystem } from '../../src/ai/index.ts';
import type { RigidBody } from '../../src/physics/rigidbody.ts';
import { WeaponSystem } from '../../src/weapons/index.ts';
import { giveBrain, makeAgent, makeAi } from '../lib/agent-fixture.ts';
import { brainAnimator, brainPhysics } from '../lib/ai-brain-fixture.ts';
import { createTestContext } from '../lib/context.ts';
import { fixture } from '../lib/fixture.ts';
import { openField } from '../lib/squad-map-fixture.ts';
import { testNav } from '../lib/test-nav.ts';

const ground = await testNav([[0, 0, 0, 16, 16]]);
const DT = 1 / 20;
/** Inputs of an option, in the order `SquadBrain` describes them. */
const STAY = 0,
  RUN = 2,
  CROUCHED = 6,
  SECONDS = 7,
  BLAST = 26,
  AIMED = 31;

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

test('soldiers keep to their patrol until one of them has a sign of the player', (): void => {
  const { ai, soldiers, run } = squad({ [RUN]: 50 }, [-4, -4], [4, -4]);
  run(5);
  expect(soldiers.map((a): string => a.state)).toEqual(['idle', 'idle']);
  soldiers[0].hear(new THREE.Vector3(0, 0, 5), 40, 'gunfire');
  run(3);
  expect(soldiers.map((a): string => a.state)).toEqual(['combat', 'combat']);
  expect(soldiers.map((a): string | null => a.combatAction)).toEqual(['run', 'run']);
  for (const [i, { position }] of soldiers.entries())
    expect(position.distanceTo(new THREE.Vector3(i ? 4 : -4, 0, -4))).toBeGreaterThan(0.5);

  run(70);
  expect(ai.brain.engaged).toBe(true); // they do not give up
  for (const a of soldiers) a.alive = false;
  run(DT);
  expect(ai.brain.engaged).toBe(false);
});

test('the network picks the option it scores highest', (): void => {
  const { ai, soldiers, run } = squad({ [STAY]: 50, [CROUCHED]: 50, [AIMED]: 50 }, [0, -4]);
  const [a] = soldiers;
  ai.playerPosition = (out): THREE.Vector3 => out.set(0, 1.1, 5);
  run(4);
  expect(a.hasTarget).toBe(true);
  expect([a.combatAction, a.crouch, a.wantFire]).toEqual(['stay', true, true]);
  expect(a.rifle.style.burstMax).toBe(2);
  expect(a.position.z).toBe(-4);

  a.targetVisible = false;
  a.phys = brainPhysics(false);
  run(0.1);
  expect(a.wantFire).toBe(false); // aimed shots need the player in view
});

test('a grenade landing beside a soldier makes them move at once', (): void => {
  const { ai, soldiers, run } = squad({ [BLAST]: -50, [SECONDS]: -5 }, [0, 0]);
  const [a] = soldiers;
  a.hear(new THREE.Vector3(0, 0, 5), 40, 'gunfire');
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
