/** Deterministic accuracy / reaction baselines for issue 276. */
import { test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import { STATE } from '../../src/ai/agent-state.ts';
import type { Agent } from '../../src/ai/agent.ts';
import { Animator } from '../../src/ai/animator.ts';
import { AiSystem } from '../../src/ai/index.ts';
import { RIG } from '../../src/ai/rig.ts';
import { acquireSeconds, COMBAT } from '../../src/ai/tuning.ts';
import { EventBus } from '../../src/core/registry.ts';
import { Rng } from '../../src/core/rng.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import type { PlayerStance } from '../../src/player/tuning.ts';
import { type AgentPatch, makeAgent } from '../lib/agent-fixture.ts';
import { brainAi, brainAnimator, BrainPlayer, eventPhysics } from '../lib/ai-brain-fixture.ts';
import { addTriangles } from '../lib/static-world.ts';

/** Seconds to recognise a player in plain view, and share of settled aimed shots that hit. */
const BASELINE = {
  acquire: { 10: [0.35, 0.47], 25: [0.45, 0.57], 50: [0.63, 0.79] },
  settled: [
    ['stand', 10, [0.97, 1]],
    ['stand', 25, [0.93, 1]],
    ['stand', 50, [0.75, 0.92]],
    ['crouch', 10, [0.97, 1]],
    ['prone', 10, [0.9, 1]],
  ],
} as const;

const DT = 1 / 60;
const SEEDS = [0x51eed01, 0xa11e5, 0xc0ffee];

const events = new EventBus();

function inRange(name: string, value: number, [lo, hi]: readonly [number, number]): void {
  assert.ok(value >= lo && value <= hi, `${name}=${value.toFixed(3)} outside [${lo}, ${hi}]`);
}

function makeAi(player: BrainPlayer, world: PhysicsSystem): AiSystem {
  const ai = brainAi(world, player, events);
  ai.emitReload = (): void => {};
  return ai;
}

function makeShooter(ai: AiSystem, dist: number, rng: Rng, ...over: AgentPatch[]): Agent {
  const a = makeAgent(
    {
      id: 7,
      position: new THREE.Vector3(0, 0, dist),
      yaw: Math.PI,
      targetYaw: Math.PI,
      eyeHeight: 1.62,
      aimTarget: new THREE.Vector3(0, 1.1, dist - 12),
      aimWeight: 1,
      rng,
      ai,
      ctx: ai.ctx,
      phys: ai.phys,
      animator: brainAnimator({
        muzzleWorld: new THREE.Vector3(0.15, 1.42, dist),
        muzzleDir: new THREE.Vector3(0, 0, -1),
      }),
      rifle: { ammo: 200, burstCooldown: 0 },
    },
    ...over
  );
  ai.agents.push(a);
  return a;
}

function alignMuzzle(a: Agent): void {
  const o = a.animator.muzzleWorld;
  o.set(a.position.x + 0.15, a.position.y + 1.42, a.position.z);
  a.animator.muzzleDir.copy(a.aimTarget).sub(o);
  if (a.animator.muzzleDir.lengthSq() < 1e-8) a.animator.muzzleDir.set(0, 0, -1);
  else a.animator.muzzleDir.normalize();
}

function aimAt(a: Agent): void {
  const p = a.ai.playerPosition(new THREE.Vector3());
  a.aimTarget.set(p.x, p.y + COMBAT.aimChest, p.z);
  alignMuzzle(a);
}

function recordShots(ai: AiSystem): boolean[] {
  const world = ai.phys;
  const shots: boolean[] = [];
  ai.onAgentFire = (_a, origin, dir): boolean => {
    const wall = world.raycast(origin, dir, 200, world.MASK.WORLD);
    const cap = wall.hit ? wall.distance : 200;
    const hit = world.raycast(origin, dir, cap, world.LAYER.PLAYER);
    shots.push(hit.hit);
    return true;
  };
  return shots;
}

function dumpShots(a: Agent, n: number): void {
  aimAt(a);
  for (let i = 0; i < n; i++) {
    a.rifle.fireCooldown = 0;
    a.rifle.update(0);
  }
}

function hitRate(shots: boolean[]): number {
  return shots.length ? shots.filter(Boolean).length / shots.length : 0;
}

test('automatic-fire hearing does not reset visual acquisition', (): void => {
  const phys = eventPhysics(events);
  const player = new BrainPlayer(phys);
  const ai = makeAi(player, phys);
  const a = makeShooter(ai, 70, new Rng(1));
  const origin = ai.playerPosition(new THREE.Vector3());
  for (let i = 0; i < 20; i++) a.hear(origin, 180, 'gunfire');
  assert.equal(a.awareness, 0.85, 'hearing alone is capped below acquisition');
  assert.equal(a.hasTarget, false);
  for (let t = 0; t < 0.5; t += DT) {
    a.sense(DT);
    const before: number = a.awareness;
    a.hear(origin, 180, 'gunfire');
    assert.ok(a.awareness >= before, 'gunfire cannot lower awareness');
  }
  assert.equal(a.hasTarget, true, 'interleaved sight and automatic fire still acquire');
});

test('the player is recognised after a moment that grows with distance', (): void => {
  for (const dist of [10, 25, 50] as const) {
    const phys = eventPhysics(events);
    const a = makeShooter(makeAi(new BrainPlayer(phys), phys), dist, new Rng(1), { alertness: 1 });
    let t = 0;
    for (; t < 2.5 && !a.hasTarget; t += DT) a.sense(DT);
    assert.ok(Math.abs(t - acquireSeconds(dist, 1)) <= 4 * DT, `acquire ${dist}m t=${t}`);
    inRange(`acquire ${dist}m`, t, BASELINE.acquire[dist]);
  }
});

/** A soldier firing at a player in the open. */
function range(
  dist: number,
  stance: PlayerStance = 'stand'
): { a: Agent; shots: boolean[]; rateAt: (speed: number, sustained?: boolean) => number } {
  const phys = eventPhysics(events);
  const ai = makeAi(new BrainPlayer(phys, stance), phys);
  const a = makeShooter(ai, dist, new Rng(SEEDS[0]), {
    state: STATE.COMBAT,
    hasTarget: true,
    wantFire: true,
    rifle: { burstLeft: 2000, ammo: 2000 },
  });
  ai.playerPosition(a.lastKnown);
  const shots = recordShots(ai);
  /** Hit rate while moving at `speed`, letting the recoil of a long spray build up or not. */
  const rateAt = (speed: number, sustained = false): number => {
    a.speed = speed;
    shots.length = 0;
    for (let i = 0; i < 220; i++) {
      if (!sustained) a.rifle.kick = 0;
      dumpShots(a, 1);
      a.rifle.kick = Math.min(a.rifle.kick, 6);
    }
    return hitRate(shots);
  };
  return { a, shots, rateAt };
}

test('a settled soldier hits what shows of the player', (): void => {
  for (const [stance, dist, window] of BASELINE.settled)
    inRange(`settled ${stance} ${dist}m`, range(dist, stance).rateAt(0), window);
});

test('moving, a long spray and being hit spoil the aim', (): void => {
  const { a, rateAt } = range(10);
  const running = rateAt(3);
  a.suppression = 1;
  const pinned = rateAt(3);
  a.suppression = 0;
  a.rifle.fireCooldown = 1;
  a.speed = 0;
  a.rifle.update(COMBAT.settleTime);
  const settled = rateAt(0);
  assert.ok(running < settled * 0.8, `running ${running.toFixed(3)} vs ${settled.toFixed(3)}`);
  assert.ok(
    pinned < running && pinned > running * 0.45,
    `suppression adds to movement, not multiplies: ${pinned.toFixed(3)} vs ${running.toFixed(3)}`
  );
  const far = range(50);
  const aimed = far.rateAt(0),
    spraying = far.rateAt(0, true);
  assert.ok(spraying < aimed * 0.8, `spray ${spraying.toFixed(3)} vs ${aimed.toFixed(3)}`);

  // The first sight of the player spoils the aim less than moving does, and passes sooner.
  a.wantFire = false;
  a.targetVisible = false;
  a.rifle.update(COMBAT.resight + 0.1);
  a.targetVisible = true;
  a.rifle.update(0.01);
  assert.ok(a.rifle.unsteady > 0 && a.rifle.unsteady < 1, `first sight ${a.rifle.unsteady}`);
  a.rifle.update(COMBAT.settleTime * COMBAT.firstSight);
  assert.equal(a.rifle.unsteady, 0, 'a soldier standing still settles within a moment');
});

test('the gun follows the player at once, but fires only when it points at them', (): void => {
  const { a, shots } = range(10);
  a.animator.muzzleDir.set(0.2, 0, -1).normalize();
  a.rifle.update(DT);
  assert.equal(shots.length, 0, 'the gun is still swinging round');
  assert.ok(a.aimTarget.distanceTo(a.lastKnown) < 0.1, 'aims where the player is now');

  // The eyes see the chest over a wall that blocks the lower gun: it aims at the head instead.
  a.targetVisible = true;
  a.targetSample = 0;
  const chest = a.lastKnown.y;
  a.rifle.muzzleClear = (target): boolean => target.y > chest + 0.2;
  a.rifle.update(DT);
  assert.ok(a.aimTarget.y > chest + 0.2, `aims at ${a.aimTarget.y}, chest ${chest}`);
});

test('aim IK leaves only a small bore residual', (): void => {
  const { bones, root } = RIG.createSkeleton();
  const group = new THREE.Group();
  group.add(root);
  group.position.set(0, 0, 10);
  group.rotation.y = Math.PI;
  group.updateMatrixWorld(true);
  const an = new Animator(RIG, bones);
  const target = new THREE.Vector3(0, 1.1, 0);
  an.setState({ aimTarget: target, lookTarget: target, aimWeight: 1 });
  for (let i = 0; i < 36; i++) {
    group.updateMatrixWorld(true);
    an.update(DT);
  }
  const to = target.clone().sub(an.muzzleWorld);
  assert.ok(to.length() > 1, 'muzzle did not leave the shooter');
  to.normalize();
  const deg = (Math.acos(Math.max(-1, Math.min(1, an.muzzleDir.dot(to)))) * 180) / Math.PI;
  assert.ok(deg < 1, `aim IK 10m is ${deg.toFixed(2)} deg off`);
});

test('walls block acquisition and rounds', (): void => {
  const world = new PhysicsSystem();
  addTriangles(
    world.staticWorld,
    [-2, 0, 5, 2, 0, 5, 2, 2.4, 5, -2, 0, 5, 2, 2.4, 5, -2, 2.4, 5],
    'concrete'
  );
  world.staticWorld.build();
  const player = new BrainPlayer(world);
  const ai = makeAi(player, world);
  const a = makeShooter(ai, 10, new Rng(3));
  let t = 0;
  while (t < 1.2 && !a.hasTarget) {
    a.sense(DT);
    t += DT;
  }
  assert.equal(a.hasTarget, false, 'must not acquire through a wall');
  a.hasTarget = true;
  a.state = STATE.COMBAT;
  a.wantFire = true;
  a.rifle.burstLeft = 40;
  const shots = recordShots(ai);
  dumpShots(a, 30);
  assert.equal(shots.filter(Boolean).length, 0, 'rounds must not pass the wall');
});
