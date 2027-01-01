/**
 * Enemy footsteps the player can hear.
 *
 * The player has always heard their own boots. This covers the other direction:
 * the animator marks the foot plant off its stride clock, the agent turns that
 * into `ai:footstep`, and the rate of those events is the gait's own cadence —
 * walking, sprinting and crouch-walking each sound like themselves, and an
 * actor in the air or mid-vault makes no sound at all.
 */
import { test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import type { Agent } from '../../src/ai/agent.ts';
import type { Animator } from '../../src/ai/animator.ts';
import type { FloorHit } from '../../src/ai/footwork.ts';
import type { EngineEventMap } from '../../src/core/events.ts';
import { makeAgent } from '../lib/agent-fixture.ts';
import { createTestContext } from '../lib/context.ts';
import { fixture } from '../lib/fixture.ts';

type Footstep = {
  t: number;
  surface: EngineEventMap['ai:footstep']['surface'];
  gait: EngineEventMap['ai:footstep']['gait'];
  x: number;
  y: number;
  z: number;
};
const SURFACE = 'metal';

/** Flat ground under every foot, so the rig's own IK plants them. */
function flatGround(_x: number, _z: number, _fromY: number, out: FloorHit): boolean {
  out.y = 0;
  out.nx = 0;
  out.ny = 1;
  out.nz = 0;
  return true;
}

/** Mean seconds between consecutive events. */
function meanGap(list: Footstep[]): number {
  const gaps = list.slice(1).map((e, i): number => e.t - list[i].t);
  return gaps.reduce((a, b): number => a + b, 0) / gaps.length;
}

/**
 * A soldier that exists only as far as `Animator` and `Agent.drive` care.
 * `lod` puts the actor off-screen, where animation is evaluated one frame in three.
 */
function soldier(lod = false): {
  agent: Agent;
  animator: Animator;
  run: (seconds: number, speed: number, dt?: number) => Footstep[];
} {
  const heard: Footstep[] = [];
  let elapsed = 0;

  const ctx = createTestContext();
  ctx.events.on('ai:footstep', (p): void => {
    heard.push({
      t: elapsed,
      surface: p.surface,
      gait: p.gait,
      x: p.position.x,
      y: p.position.y,
      z: p.position.z,
    });
  });
  const agent = makeAgent({
    lodIrrelevant: lod,
    controller: fixture<NonNullable<Agent['controller']>>({ groundSurfaceName: SURFACE }),
    ctx,
  });
  const { animator } = agent;
  animator.probe = flatGround;

  /** `seconds` of 60 Hz frames walking ahead at `speed`, returning what was emitted. */
  function run(seconds: number, speed: number, dt = 1 / 60): Footstep[] {
    heard.length = 0;
    for (let i = 0, n = Math.round(seconds / dt); i < n; i++) {
      agent.position.z += speed * dt;
      elapsed += dt;
      ctx.time.elapsed = elapsed;
      agent.drive(dt);
    }
    return heard;
  }

  return { agent, animator, run };
}

test('boots land once per step and stay where they land', (): void => {
  const { agent, animator, run } = soldier();
  const boots = ['ToeR', 'ToeL'].map((name) => ({
    name,
    last: new THREE.Vector3(),
    at: new THREE.Vector3(),
    planted: false,
  }));
  for (const [forward, side, speed] of [
    [1, 0, 1.4],
    [1, 0, 4.4],
    [0, 1, 2.5],
    [-1, 0, 1.7],
  ]) {
    run(1, 0);
    for (let i = 0; i < 180; i++) {
      agent.position.z += (forward * speed) / 60;
      agent.position.x += (side * speed) / 60;
      agent.drive(1 / 60);
      animator.footwork.feet.forEach((foot, k): void => {
        const boot = boots[k];
        const planted = foot.swing < 0 && foot.pitch >= 0;
        animator.bonePos(boot.name, boot.at);
        // The ball carries the boot while the heel is up, so it must not move either.
        if (i > 60 && planted && boot.planted) {
          const slide = Math.hypot(boot.at.x - boot.last.x, boot.at.z - boot.last.z);
          assert.ok(slide < 0.004, `${boot.name} slides ${slide} m in a frame at ${speed} m/s`);
        }
        assert.ok(boot.at.y > 0, `${boot.name} sinks into the floor`);
        boot.planted = planted;
        boot.last.copy(boot.at);
      });
    }
  }
  run(2, 0);
  let steps = 0;
  for (let i = 0; i < 300; i++) {
    agent.drive(1 / 60);
    if (animator.footwork.feet.some((foot): boolean => foot.swing >= 0)) steps++;
  }
  assert.equal(steps, 0, 'a settled soldier does not shuffle');
  agent.yaw += 1.5;
  run(2, 0);
  for (const foot of animator.footwork.feet)
    assert.ok(Math.abs(foot.yaw - agent.yaw) < 0.9, 'he steps round to follow his body');
});

test('turning back at a run, he brakes and keeps his boots under him', (): void => {
  const dt = 1 / 60;
  for (let delay = 0; delay < 40; delay += 2) {
    const agent = makeAgent();
    const { animator } = agent;
    animator.probe = flatGround;
    agent.ai.grid.sampleGround = (x, z, y, out): number => (out.set(x, y, z), 1);
    const { travel, position } = agent;
    const before = new THREE.Vector3(),
      velocity = new THREE.Vector3(),
      was = new THREE.Vector3();
    agent.desiredSpeed = 4.4;
    for (let i = 0; i < 180 + delay; i++) {
      travel.path[0] = new THREE.Vector3(position.x + (i < 90 + delay ? 20 : -20), 0, 0);
      travel.pathLen = 1;
      travel.pathIndex = 0;
      travel.hasMoveTarget = true;
      before.copy(position);
      agent.locomotion.update(dt);
      agent.drive(dt);
      was.copy(velocity);
      velocity.subVectors(position, before).divideScalar(dt);
      const jolt = velocity.distanceTo(was);
      assert.ok(jolt < 0.4, `his speed jumps by ${jolt} m/s in a frame`);
      for (const { ground } of animator.footwork.feet) {
        const reach = Math.hypot(ground.x - position.x, ground.z - position.z);
        assert.ok(reach < 1.2, `a boot is ${reach} m away, turning back after ${delay} frames`);
      }
    }
    assert.ok(velocity.x < -4, 'he runs back the other way');
  }
});

test('called off mid-run, he brakes to a stop if there is floor to do it on', (): void => {
  for (const floor of [true, false]) {
    const agent = makeAgent();
    agent.ai.grid.sampleGround = (x, z, y, out): number => (out.set(x, y, z), floor ? 1 : 0);
    const { travel, position } = agent;
    agent.desiredSpeed = 4.4;
    travel.path[0] = new THREE.Vector3(3, 0, 0);
    travel.path[1] = new THREE.Vector3(40, 0, 0);
    travel.pathLen = 2;
    travel.hasMoveTarget = true;
    let { speed } = agent;
    for (let i = 0; i < 90; i++) {
      agent.locomotion.update(1 / 60);
      assert.ok(agent.speed >= speed - 1e-6, 'he keeps his speed past a waypoint');
      ({ speed } = agent);
    }
    travel.stop();
    const from = position.x;
    for (let i = 0; i < 30; i++) {
      const { x } = position;
      agent.locomotion.update(1 / 60);
      const now = (position.x - x) * 60;
      if (floor) assert.ok(speed - now < 0.4, `he loses ${speed - now} m/s in a frame`);
      speed = now;
    }
    assert.equal(speed, 0);
    assert.equal(agent.speed, 0);
    const slid = position.x - from;
    assert.ok(floor ? slid > 0.3 && slid < 0.6 : slid === 0, `he runs on for ${slid} m`);
  }
});

test('he brakes into the end of a route that turns just before it', (): void => {
  const agent = makeAgent();
  agent.ai.grid.sampleGround = (x, z, y, out): number => (out.set(x, y, z), 1);
  const { travel, position } = agent;
  const goal = new THREE.Vector3(6, 0, 0.5);
  // Planned routes end in the goal on the navmesh, then the goal itself.
  [new THREE.Vector3(6, 0, 0), goal, goal].forEach((p, i): void => void (travel.path[i] = p));
  travel.pathLen = 3;
  travel.pathObjective = 'local';
  travel.hasMoveTarget = true;
  agent.desiredSpeed = 4.4;
  const was = new THREE.Vector3();
  for (let i = 0; i < 150; i++) {
    was.copy(agent.velocity);
    agent.locomotion.update(1 / 60);
    const jolt = agent.velocity.distanceTo(was);
    assert.ok(jolt < 0.4, `his velocity jumps by ${jolt} m/s in a frame`);
  }
  assert.equal(agent.speed, 0);
  assert.ok(position.distanceTo(goal) < 0.15, `he stops ${position.distanceTo(goal)} m away`);
});

test('turning back at a run with no floor ahead, he stops before he sets off', (): void => {
  const agent = makeAgent();
  agent.ai.grid.sampleGround = (): number => 0;
  const { travel, velocity } = agent;
  agent.desiredSpeed = 4.4;
  travel.stepTo(new THREE.Vector3(40, 0, 0));
  for (let i = 0; i < 90; i++) agent.locomotion.update(1 / 60);
  assert.ok(velocity.x > 4);
  // In a fight he need not turn round first.
  agent.hasTarget = true;
  travel.stepTo(new THREE.Vector3(-40, 0, 0));
  agent.locomotion.update(1 / 60);
  assert.ok(velocity.x <= 0 && velocity.x > -0.4, `he leaves at ${velocity.x} m/s`);
});

test('walking reports gait, surface and cadence', (): void => {
  const s = soldier();
  const walked = s.run(4, 1.42);
  assert.ok(walked.length >= 7 && walked.length <= 9, `walk: ~2 plants/s, got ${walked.length}`);
  for (const e of walked) {
    assert.equal(e.gait, 'walk', '1.4 m/s is a walk');
    assert.equal(e.surface, SURFACE, 'the boot lands on the surface under the actor');
    assert.ok(Math.abs(e.z - e.t * 1.42) < 1e-6, 'the sound sits on the actor, not at the origin');
    assert.equal(e.x, s.agent.position.x);
    assert.equal(e.y, s.agent.position.y);
  }
});

test('running reports gait and cadence', (): void => {
  const s = soldier();
  s.run(1, 4.2);
  const ran = s.run(4, 4.2);
  assert.ok(ran.length >= 11 && ran.length <= 13, `run: ~3 plants/s, got ${ran.length}`);
  for (const e of ran) assert.equal(e.gait, 'run', '4.2 m/s is a run');
  const runGap = meanGap(ran);
  assert.ok(Math.abs(runGap - 0.313) < 0.03, `run plants every ~0.31 s, got ${runGap.toFixed(3)}`);
});

test('crouch-walking reports a quieter gait', (): void => {
  const s = soldier();
  s.agent.crouch = true;
  const crept = s.run(3, 0.7);
  assert.ok(crept.length >= 4 && crept.length <= 6, `crouch: ~1.9 plants/s, got ${crept.length}`);
  for (const e of crept) assert.equal(e.gait, 'crouch', 'crouch-walking reports the crouch gait');
});

test('an airborne actor makes no footsteps', (): void => {
  const s = soldier();
  s.agent.grounded = false;
  assert.equal(s.run(2, 1.42).length, 0, 'walking in mid-air makes no sound');
});

test('a vault is silent', (): void => {
  const s = soldier();
  s.agent.animator.vault(0.85);
  assert.equal(s.run(0.6, 1.42).length, 0, 'a vault is silent');
});

test('standing still is silent', (): void => {
  const s = soldier();
  assert.equal(s.run(2, 0).length, 0, 'standing still is silent');
});

test('skipped off-screen animation updates keep every footstep', (): void => {
  // Off-screen actors animate one frame in three (Agent.drive), so at 10 FPS a single
  // evaluation holds most of a step, and some hold a whole swing.
  const visible = soldier().run(12, 4.6, 0.1).length;
  const offScreen = soldier(true).run(12, 4.6, 0.1).length;
  assert.ok(Math.abs(visible - 38) < 2, `full rate: ~38 plants, got ${visible}`);
  assert.ok(Math.abs(offScreen - visible) < 3, `skipped updates: ${offScreen} of ${visible}`);
});
