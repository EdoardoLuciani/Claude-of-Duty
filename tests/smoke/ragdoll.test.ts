import { test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import { Agent } from '../../src/ai/agent.ts';
import { FIXED_DT } from '../../src/core/config.ts';
import { makeAi } from '../lib/agent-fixture.ts';
import { addBox } from '../lib/static-world.ts';

const SECONDS = 6;

for (const [pose, run, crouch] of [
  ['standing', 0, false],
  ['running', 5, false],
  ['crouched', 0, true],
] as const)
  for (const from of ['front', 'back', 'side'] as const)
    test(`a ${pose} soldier shot from the ${from} falls smoothly and lies still`, (): void => {
      const ai = makeAi();
      const { ctx } = ai;
      const physics = (ai.phys = ctx.get('physics'));
      addBox(physics, [0, -0.5, 0, 40, 1, 40]);
      const soldier = new Agent(ai, {});
      soldier.crouch = crouch;
      soldier.velocity.set(0, 0, run);
      for (let i = 0; i < 40; i++) soldier.drive(1 / 60);

      const joints = (): THREE.Vector3[] =>
        soldier.bones.map((b): THREE.Vector3 =>
          new THREE.Vector3().setFromMatrixPosition(b.matrixWorld)
        );
      let before = joints();
      const shot = { front: [0, 0, -1], back: [0, 0, 1], side: [1, 0, 0] }[from];
      soldier.die(new THREE.Vector3(0, 1.3, 0), new THREE.Vector3(...shot), 45);
      ctx.time.alpha = 1;
      for (let step = 0; step < SECONDS / FIXED_DT; step++) {
        physics.fixedUpdate(FIXED_DT);
        physics.lateUpdate(FIXED_DT, ctx);
        const now = joints();
        const fastest = Math.max(...now.map((p, i): number => p.distanceTo(before[i]))) / FIXED_DT;
        // The pose carries on from the one he died in, then nothing outruns the fall.
        assert.ok(fastest < (step === 0 ? 10 : 25), `step ${step}: ${fastest.toFixed(1)} m/s`);
        before = now;
      }
      assert.ok(soldier.ragdoll?.sleeping, 'at rest');
      assert.ok(Math.min(...before.map((p): number => p.y)) > -0.05, 'on the floor');
      assert.ok(Math.max(...before.map((p): number => p.y)) < 0.8, 'lying down');
    });
