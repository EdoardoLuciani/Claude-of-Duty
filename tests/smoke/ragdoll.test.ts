import { test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import { Agent } from '../../src/ai/agent.ts';
import { FIXED_DT } from '../../src/core/config.ts';
import type { PhysicsSystem } from '../../src/physics/index.ts';
import { makeAi } from '../lib/agent-fixture.ts';
import { addBox } from '../lib/static-world.ts';

type Box = Parameters<typeof addBox>[1];
const SECONDS = 6;
const SHOTS = { front: [0, 0, -1], back: [0, 0, 1], side: [1, 0, 0] } as const;

interface Stage {
  physics: PhysicsSystem;
  joints(): THREE.Vector3[];
  shoot(from: keyof typeof SHOTS, height?: number): void;
  /** Let the body fall until it should be at rest, looking at its joints after every step. */
  fall(look: (now: THREE.Vector3[], step: number) => void): void;
}

/** A soldier on a floor with these boxes, and the physics they share. */
function stage(
  boxes: Box[],
  { at = [0, 0, 0], run = 0, crouch = false }: { at?: number[]; run?: number; crouch?: boolean }
): Stage {
  const ai = makeAi();
  const { ctx } = ai;
  const physics = (ai.phys = ctx.get('physics'));
  for (const box of [[0, -0.5, 0, 40, 1, 40] satisfies Box, ...boxes]) addBox(physics, box);
  const soldier = new Agent(ai, { position: new THREE.Vector3(...at) });
  soldier.crouch = crouch;
  soldier.velocity.set(0, 0, run);
  for (let i = 0; i < 40; i++) soldier.drive(1 / 60);
  ctx.time.alpha = 1;

  const joints = (): THREE.Vector3[] =>
    soldier.bones.map((b): THREE.Vector3 =>
      new THREE.Vector3().setFromMatrixPosition(b.matrixWorld)
    );
  return {
    physics,
    joints,
    shoot(from: keyof typeof SHOTS, height = 1.3): void {
      const wound = soldier.position.clone().setY(soldier.position.y + height);
      soldier.die(wound, new THREE.Vector3(...SHOTS[from]), 45);
    },
    fall(look): void {
      for (let step = 0; step < SECONDS / FIXED_DT; step++) {
        physics.fixedUpdate(FIXED_DT);
        physics.lateUpdate(FIXED_DT, ctx);
        look(joints(), step);
      }
      assert.ok(soldier.ragdoll?.sleeping, 'at rest');
    },
  };
}

for (const [pose, run, crouch] of [
  ['standing', 0, false],
  ['running', 5, false],
  ['crouched', 0, true],
] as const)
  for (const from of ['front', 'back', 'side'] as const)
    test(`a ${pose} soldier shot from the ${from} falls smoothly and lies still`, (): void => {
      const { joints, shoot, fall } = stage([], { run, crouch });
      let before = joints();
      shoot(from);
      fall((now, step): void => {
        const fastest = Math.max(...now.map((p, i): number => p.distanceTo(before[i]))) / FIXED_DT;
        // The pose carries on from the one he died in, then nothing outruns the fall.
        assert.ok(fastest < (step === 0 ? 10 : 20), `step ${step}: ${fastest.toFixed(1)} m/s`);
        before = now;
      });
      assert.ok(Math.min(...before.map((p): number => p.y)) > -0.05, 'on the floor');
      assert.ok(Math.max(...before.map((p): number => p.y)) < 0.8, 'lying down');
    });

// The air strike, the strongest blast in the game.
test('a blast cannot throw a body into a thin wall', (): void => {
  for (const from of ['front', 'back', 'side'] as const)
    for (const height of [0.5, 1.25, 1.6])
      for (const near of [-1.5, -3, -5]) {
        const { physics, shoot, fall } = stage([[0, 1.5, 2, 12, 3, 0.2]], {});
        shoot(from, height);
        const position = new THREE.Vector3(0, 0.3, near);
        physics.explode({ kind: 'bomb', shot: 1, position, radius: 20, damage: 500 });
        let last: THREE.Vector3[] = [];
        fall((now): void => {
          last = now;
        });
        for (const { x, y, z } of last)
          assert.ok(
            Math.abs(z - 2) > 0.08 || y > 2.98 || Math.abs(x) > 6,
            `${from} ${height} ${near}: joint inside the wall`
          );
      }
});

test('a limb cannot rest inside a kerb narrower than itself', (): void => {
  for (const from of ['front', 'back', 'side'] as const)
    for (const height of [0.5, 1.25, 1.6]) {
      const { joints, shoot, fall } = stage([[0, 0.1, 0.9, 8, 0.2, 0.1]], { run: 5 });
      shoot(from, height);
      fall((): void => {});
      const now = joints();
      for (const [a, b] of [
        [17, 18],
        [18, 19],
        [21, 22],
        [22, 23],
      ])
        for (let t = 0; t <= 1; t += 0.05) {
          const p = now[a].clone().lerp(now[b], t);
          const inside = p.y > 0 && p.y < 0.2 && Math.abs(p.z - 0.9) < 0.05;
          assert.ok(!inside, `${from} ${height}: leg inside the kerb`);
        }
    }
});

test('a body that slides off a roof falls freely', (): void => {
  for (const edge of [0, 0.1, 0.25, 0.4]) {
    const { joints, shoot, fall } = stage([[0, 4, 0, 6, 8, 1]], { at: [0, 8, edge] });
    let [{ y: before }] = joints(),
      fastest = 0;
    shoot('back');
    fall(([{ y }]): void => {
      fastest = Math.max(fastest, (before - y) / FIXED_DT);
      before = y;
    });
    // Falling freely from there reaches 17 m/s.
    assert.ok(fastest > 13, `from ${edge}: ${fastest.toFixed(1)} m/s`);
  }
});
