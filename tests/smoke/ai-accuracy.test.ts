/** Deterministic accuracy / reaction baselines for issue 276. */
import { test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import { STATE } from '../../src/ai/agent-state.ts';
import type { Agent } from '../../src/ai/agent.ts';
import { Animator } from '../../src/ai/animator.ts';
import { AiSystem } from '../../src/ai/index.ts';
import { RIG } from '../../src/ai/rig.ts';
import type { SquadBrain } from '../../src/ai/squad-brain.ts';
import type { Squad } from '../../src/ai/squad.ts';
import { acquireSeconds, COMBAT } from '../../src/ai/tuning.ts';
import { EventBus } from '../../src/core/registry.ts';
import { Rng } from '../../src/core/rng.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import type { PlayerStance } from '../../src/player/tuning.ts';
import { type AgentPatch, makeAgent } from '../lib/agent-fixture.ts';
import { brainAi, brainAnimator, BrainPlayer, eventPhysics } from '../lib/ai-brain-fixture.ts';
import { fixture } from '../lib/fixture.ts';
import { addTriangles } from '../lib/static-world.ts';

/**
 * Unsuppressed, exposed, head-on, clear-LOS windows (hits/shots).
 * 50 m open combat relocates above LONG_RANGE — dispersion + acquire only.
 */
const BASELINE = {
  acquire: { 10: [0.2, 0.32], 25: [0.3, 0.42], 50: [0.48, 0.64] },
  ttfs: { 10: [0.22, 0.36], 25: [0.32, 0.48] },
  /** Ready-weapon TTFS above; this includes constructor firstBurstMin/Max. */
  ttfsSpawn: { 10: [0.5, 1.7] },
  spread: {
    stand: { 10: [0.56, 0.78], 25: [0.16, 0.32], 50: [0.04, 0.14] },
    crouch: { 10: [0.48, 0.7] },
    prone: { 10: [0.34, 0.56] },
  },
  aimed: {
    standStill: { 10: [0.52, 0.78], 25: [0.1, 0.3] },
    crouchStill: { 10: [0.38, 0.66] },
    proneStill: { 10: [0.28, 0.56] },
    standMove: { 10: [0.08, 0.28] },
  },
} as const;

const DT = 1 / 60;
const SEEDS = [0x51eed01, 0xa11e5, 0xc0ffee];

const events = new EventBus();

function inRange(name: string, value: number, [lo, hi]: readonly [number, number]): void {
  assert.ok(value >= lo && value <= hi, `${name}=${value.toFixed(3)} outside [${lo}, ${hi}]`);
}

function mean(xs: number[]): number {
  return xs.reduce((s, x): number => s + x, 0) / xs.length;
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
      grenade: { held: false, cooldown: 99 },
      combat: { wrapDone: true },
      travel: { repathTimer: 5 },
      peek: { timer: 9 },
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

function tickSenseThink(a: Agent, dt: number): void {
  a.ctx.time.elapsed += dt;
  a.ctx.time.frame++;
  if (a.lastKnownAge < 1e6) a.lastKnownAge += dt;
  a.sense(dt);
  a.think(dt);
  a.locomotion.update(dt);
}

/** One aim lerp per frame, then the barrel follows — same order as update/drive. */
function tickFire(a: Agent, dt: number): void {
  a.rifle.update(dt);
  alignMuzzle(a);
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

test('acquisition, spread and hit rates stay inside the tuned windows', (): void => {
  let acquire10 = 0;
  for (const dist of [10, 25, 50] as const) {
    const phys = eventPhysics(events);
    const player = new BrainPlayer(phys);
    const ai = makeAi(player, phys);
    const a = makeShooter(ai, dist, new Rng(1), { alertness: 1 });
    let t = 0;
    while (t < 2.5 && !a.hasTarget) {
      tickSenseThink(a, DT);
      t += DT;
    }
    assert.ok(a.hasTarget, `acquire ${dist}m never locked`);
    assert.ok(
      Math.abs(t - acquireSeconds(dist, 1)) <= 4 * DT,
      `acquire ${dist}m t=${t.toFixed(3)}`
    );
    inRange(`acquire ${dist}m`, t, BASELINE.acquire[dist]);
    if (dist === 10) acquire10 = t;
  }

  /* dispersion */
  function spreadRate(
    dist: number,
    stance: PlayerStance,
    seed: number,
    { n = 220, ...over }: AgentPatch & { n?: number } = {}
  ): number {
    const phys = eventPhysics(events);
    const player = new BrainPlayer(phys, stance);
    const ai = makeAi(player, phys);
    const a = makeShooter(
      ai,
      dist,
      new Rng(seed),
      {
        state: STATE.COMBAT,
        hasTarget: true,
        wantFire: true,
        rifle: { burstLeft: n + 2, ammo: n + 10 },
      },
      over
    );
    const shots = recordShots(ai);
    dumpShots(a, n);
    assert.equal(shots.length, n, `spread ${dist}m ${stance} fired ${shots.length}/${n}`);
    return hitRate(shots);
  }

  const stand10 = mean(SEEDS.map((s): number => spreadRate(10, 'stand', s)));
  inRange('spread stand 10m', stand10, BASELINE.spread.stand[10]);
  inRange(
    'spread stand 25m',
    mean(SEEDS.map((s): number => spreadRate(25, 'stand', s))),
    BASELINE.spread.stand[25]
  );
  inRange(
    'spread stand 50m',
    mean(SEEDS.map((s): number => spreadRate(50, 'stand', s))),
    BASELINE.spread.stand[50]
  );
  const crouch10 = mean(SEEDS.map((s): number => spreadRate(10, 'crouch', s)));
  const prone10 = mean(SEEDS.map((s): number => spreadRate(10, 'prone', s)));
  inRange('spread crouch 10m', crouch10, BASELINE.spread.crouch[10]);
  inRange('spread prone 10m', prone10, BASELINE.spread.prone[10]);
  assert.ok(prone10 < stand10, `prone ${prone10.toFixed(3)} !< stand ${stand10.toFixed(3)}`);
  assert.ok(
    spreadRate(10, 'stand', SEEDS[0], { suppression: 1 }) < stand10 - 0.04,
    'suppression must widen dispersion'
  );

  /* learned squads are deadly once still, and shoot wide on the move or in a long spray */
  {
    const phys = eventPhysics(events);
    const ai = makeAi(new BrainPlayer(phys), phys);
    const a = makeShooter(ai, 10, new Rng(SEEDS[0]), {
      state: STATE.COMBAT,
      hasTarget: true,
      wantFire: true,
      squad: fixture<Squad>({ brain: fixture<SquadBrain>({}), elevated: null }),
      rifle: { burstLeft: 2000, ammo: 2000 },
    });
    ai.playerPosition(a.lastKnown);
    const shots = recordShots(ai);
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
    assert.ok(settled > BASELINE.spread.stand[10][1], 'an aimed shot beats the usual AI');
    a.position.z = 50;
    const far = rateAt(0);
    const spraying = rateAt(0, true);
    assert.ok(far > 0.75, `an aimed shot hits at 50 m: ${far.toFixed(3)}`);
    assert.ok(spraying < far * 0.8, `spray ${spraying.toFixed(3)} vs ${far.toFixed(3)}`);
    a.position.z = 10;

    // the gun never trails the player, and holds fire until it points at them
    shots.length = 0;
    a.animator.muzzleDir.set(0.2, 0, -1).normalize();
    a.rifle.fireCooldown = 0;
    a.rifle.update(DT);
    assert.equal(shots.length, 0, 'the gun is still swinging round');
    assert.ok(a.aimTarget.distanceTo(a.lastKnown) < 0.1, 'aims where the player is now');

    // the first sight of the player spoils the aim less than moving does, and passes sooner
    a.wantFire = false;
    a.targetVisible = false;
    a.rifle.update(COMBAT.resight + 0.1);
    a.targetVisible = true;
    a.rifle.update(0.01);
    assert.ok(a.rifle.unsteady > 0 && a.rifle.unsteady < 1, `first sight ${a.rifle.unsteady}`);
    a.rifle.update(COMBAT.settleTime * COMBAT.firstSight);
    assert.equal(a.rifle.unsteady, 0, 'a soldier standing still settles within a moment');

    // the eyes see the chest over a wall that blocks the lower gun: it aims at the head instead
    a.targetSample = 0;
    ai.playerPosition(a.lastKnown);
    const chest = a.lastKnown.y;
    a.rifle.muzzleClear = (target): boolean => target.y > chest + 0.2;
    for (let i = 0; i < 120; i++) a.rifle.update(DT);
    assert.ok(a.aimTarget.y > chest + 0.2, `aims at ${a.aimTarget.y}, chest ${chest}`);
  }

  /* aimed fire (lerp + wobble + spread) */
  function runEncounter(
    dist: number,
    stance: PlayerStance,
    move: boolean,
    seed: number,
    over: AgentPatch = {}
  ): { ttfs: number | null; shots: number; rate: number } {
    const phys = eventPhysics(events);
    const player = new BrainPlayer(phys, stance);
    const ai = makeAi(player, phys);
    const rng = new Rng(seed);
    const a = makeShooter(ai, dist, rng, over);
    const shots = recordShots(ai);
    alignMuzzle(a);
    let t = 0,
      first = null;
    const vx = move ? 4.57 : 0;
    while (t < 2.4) {
      if (vx) {
        player.position.x += vx * DT;
        player._syncHitbox();
      }
      tickSenseThink(a, DT);
      tickFire(a, DT);
      t += DT;
      if (first == null && shots.length) first = t;
    }
    return { ttfs: first, shots: shots.length, rate: hitRate(shots) };
  }

  let aimedStand10 = 0;
  let ttfs10 = 0;
  for (const dist of [10, 25] as const) {
    const runs = SEEDS.map((s): { ttfs: number | null; shots: number; rate: number } =>
      runEncounter(dist, 'stand', false, s)
    );
    for (const r of runs) {
      assert.ok(r.ttfs != null, `no shot at ${dist}m`);
      assert.ok(r.shots >= 8, `${dist}m only ${r.shots} shots`);
    }
    const ttfs = mean(
      runs.map((r): number => {
        assert.ok(r.ttfs != null);
        return r.ttfs;
      })
    );
    const rate = mean(runs.map((r): number => r.rate));
    inRange(`ttfs ${dist}m`, ttfs, BASELINE.ttfs[dist]);
    inRange(`aimed stand still ${dist}m`, rate, BASELINE.aimed.standStill[dist]);
    if (dist === 10) {
      aimedStand10 = rate;
      ttfs10 = ttfs;
    }
  }
  inRange(
    'aimed crouch 10m',
    mean(SEEDS.map((s): number => runEncounter(10, 'crouch', false, s).rate)),
    BASELINE.aimed.crouchStill[10]
  );
  inRange(
    'aimed prone 10m',
    mean(SEEDS.map((s): number => runEncounter(10, 'prone', false, s).rate)),
    BASELINE.aimed.proneStill[10]
  );
  const moving = mean(SEEDS.map((s): number => runEncounter(10, 'stand', true, s).rate));
  inRange('aimed stand move 10m', moving, BASELINE.aimed.standMove[10]);
  assert.ok(moving < aimedStand10 - 0.08, 'relocation must cut the hit rate');
  assert.ok(ttfs10 - acquire10 <= 0.12, 'ready-weapon decision-to-fire is a beat, not a stall');

  const spawnTtfs = mean(
    SEEDS.map((s): number => {
      const gap = new Rng(s).range(COMBAT.firstBurstMin, COMBAT.firstBurstMax);
      const r = runEncounter(10, 'stand', false, s, {
        rifle: { burstCooldown: gap },
      });
      assert.ok(r.ttfs != null, 'spawn burst never fired');
      return r.ttfs;
    })
  );
  inRange('ttfs 10m with firstBurst', spawnTtfs, BASELINE.ttfsSpawn[10]);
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
    tickSenseThink(a, DT);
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
