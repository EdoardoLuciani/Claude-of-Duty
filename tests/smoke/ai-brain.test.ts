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

test('the network gives orders before there is any sign of the player', (): void => {
  const { soldiers, run } = squad({ [RUN]: 50 }, [-4, -4], [4, -4]);
  run(3);
  expect(soldiers.map((a): string | null => a.combatAction)).toEqual(['run', 'run']);
  for (const [i, { position }] of soldiers.entries())
    expect(position.distanceTo(new THREE.Vector3(i ? 4 : -4, 0, -4))).toBeGreaterThan(0.5);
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

test('a sound counts once, however unevenly frames arrive, and a blast not at all', (): void => {
  const { ai, soldiers } = squad({ [STAY]: 50 }, [0, 0]);
  const [a] = soldiers;
  const note = spyOn(Belief.prototype, 'note');
  const frames = (): void => {
    for (const dt of [0.02, 0.5, 0.02, 0.5, 0.02, 0.5]) {
      ai.brain.update(dt);
      a.update(dt);
    }
  };
  a.hear(new THREE.Vector3(0, 0, 5), 40, 'blast');
  frames();
  expect(note).toHaveBeenCalledTimes(0);
  a.hear(new THREE.Vector3(0, 0, 5), 40, 'gunfire');
  frames();
  expect(note).toHaveBeenCalledTimes(1);
  note.mockRestore();
});

test('a footstep tells soldiers which floor the player is on', (): void => {
  const { ai, run } = squad({ [STAY]: 50 }, [0, 0]);
  ai._wireEvents(ai.ctx);
  const note = spyOn(Belief.prototype, 'note');
  const position = new THREE.Vector3(0, 3, 5);
  ai.ctx.events.emit('player:footstep', {
    position,
    surface: 'concrete',
    running: true,
    stance: 'stand',
  });
  run(DT);
  expect(note.mock.calls.map(([, y]): number => y)).toEqual([3]);
  note.mockRestore();
});

test('a soldier off the known places still gets orders', (): void => {
  const { soldiers, run } = squad({ [RUN]: 50 }, [12, 0]);
  run(2);
  expect(soldiers[0].combatAction).toBe('run');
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

test('a soldier whose gun a wide wall blocks moves to where it is clear', (): void => {
  const { ai, soldiers, run } = squad({ [STAY]: 50, [CROUCHED]: -50, [AIMED]: 50 }, [0, 0]);
  const [a] = soldiers;
  ai.playerPosition = (out): THREE.Vector3 => out.set(0, 1.1, 5);
  // Eyes see over the wall, and the lower gun only past its ends.
  a.phys.lineOfSight = (from, to): boolean => to.y < 1 || from.y > 1.5 || Math.abs(from.x) > 1.2;
  let furthest = 0;
  for (let i = 0; i < 40; i++) {
    run(DT);
    furthest = Math.max(furthest, Math.abs(a.position.x));
  }
  expect(furthest).toBeGreaterThan(1.2);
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
