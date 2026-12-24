import assert from 'node:assert/strict';

import * as THREE from 'three';

/**
 * Deterministic accuracy / reaction baselines for issue 276.
 *
 *   bun test ./tests/smoke/smoke-ai-accuracy.ts
 */
import { STATE } from '../../src/ai/agent-state.ts';
import type { Agent } from '../../src/ai/agent.ts';
import { Animator } from '../../src/ai/animator.ts';
import { AiSystem } from '../../src/ai/index.ts';
import { RIG } from '../../src/ai/rig.ts';
import { acquireSeconds, COMBAT } from '../../src/ai/tuning.ts';
import { EventBus } from '../../src/core/registry.ts';
import { Rng } from '../../src/core/rng.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import { type AgentPatch, makeAgent } from '../lib/agent-fixture.ts';
import { brainAi, brainAnimator, BrainPlayer } from '../lib/ai-brain-fixture.ts';
import { createTestContext } from '../lib/context.ts';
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
const HEIGHT = { stand: 1.78, crouch: 1.12, prone: 0.7 };

const events = new EventBus();
const phys = new PhysicsSystem();
phys.ctx = createTestContext({ events });

function inRange(name: string, value: number, [lo, hi]: readonly [number, number]): void {
  assert.ok(value >= lo && value <= hi, `${name}=${value.toFixed(3)} outside [${lo}, ${hi}]`);
}

function mean(xs: number[]): number {
  return xs.reduce((s, x): number => s + x, 0) / xs.length;
}

function makePlayer(stance: BrainPlayer['testStance'] = 'stand', world = phys): BrainPlayer {
  const player = new BrainPlayer(world, HEIGHT[stance]);
  player.testStance = stance;
  player.fitHitbox();
  return player;
}

function makeAi(player: BrainPlayer, world = phys): AiSystem {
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
      viewRange: COMBAT.viewRange,
      viewCos: Math.cos((COMBAT.viewConeDeg * Math.PI) / 180 / 2),
      suppression: 0,
      health: 100,
      aimTarget: new THREE.Vector3(0, 1.1, dist - 12),
      aimWeight: 1,
      wantFire: false,
      crouch: false,
      role: 'pin',
      cover: null,
      squad: null,
      rng,
      ai,
      ctx: ai.ctx,
      phys: ai.phys,
      variantName: 'vanguard',
      animator: brainAnimator({
        muzzleWorld: new THREE.Vector3(0.15, 1.42, dist),
        muzzleDir: new THREE.Vector3(0, 0, -1),
      }),
      rifle: {
        range: COMBAT.viewRange,
        fireRate: COMBAT.fireRate,
        spread: COMBAT.spread,
        damage: COMBAT.damage,
        magSize: COMBAT.magSize,
        ammo: 200,
        burstLeft: 0,
        fireCooldown: 0,
        burstCooldown: 0,
      },
      grenade: { held: false, cooldown: 99 },
      combat: { wrapWait: 0, wrapDone: true },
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

function recordShots(ai: AiSystem, world = phys): boolean[] {
  const shots: boolean[] = [];
  ai.onAgentFire = (_a, origin, dir): boolean => {
    const wall = world.raycast(
      origin.x,
      origin.y,
      origin.z,
      dir.x,
      dir.y,
      dir.z,
      200,
      world.MASK.WORLD
    );
    const cap = wall.hit ? wall.distance : 200;
    const hit = world.raycast(
      origin.x,
      origin.y,
      origin.z,
      dir.x,
      dir.y,
      dir.z,
      cap,
      world.LAYER.PLAYER
    );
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
  a.rifle.fireCooldown -= dt;
  a.rifle.burstCooldown -= dt;
  if (a.lastKnownAge < 1e6) a.lastKnownAge += dt;
  a.sense(dt);
  a.think(dt);
  a.locomotion.update(dt);
}

/** One aim lerp per frame, then the barrel follows — same order as update/_drive. */
function tickFire(a: Agent, dt: number): void {
  a.rifle.update(dt);
  alignMuzzle(a);
}

function hitRate(shots: boolean[]): number {
  return shots.length ? shots.filter(Boolean).length / shots.length : 0;
}

/* 1. acquisition */
let acquire10 = 0;
for (const dist of [10, 25, 50] as const) {
  const player = makePlayer();
  const ai = makeAi(player);
  const a = makeShooter(ai, dist, new Rng(1), { alertness: 1 });
  let t = 0;
  while (t < 2.5 && !a.hasTarget) {
    tickSenseThink(a, DT);
    t += DT;
  }
  phys.removeCollider(player.hitbox);
  assert.ok(a.hasTarget, `acquire ${dist}m never locked`);
  assert.ok(Math.abs(t - acquireSeconds(dist, 1)) <= 4 * DT, `acquire ${dist}m t=${t.toFixed(3)}`);
  inRange(`acquire ${dist}m`, t, BASELINE.acquire[dist]);
  if (dist === 10) acquire10 = t;
}

// Automatic-fire hearing must not reset stronger visual acquisition progress.
{
  const player = makePlayer();
  const ai = makeAi(player);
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
  phys.removeCollider(player.hitbox);
}

/* 2. dispersion */
function spreadRate(
  dist: number,
  stance: BrainPlayer['testStance'],
  seed: number,
  { n = 220, ...over }: AgentPatch & { n?: number } = {}
): number {
  const player = makePlayer(stance);
  const ai = makeAi(player);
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
  phys.removeCollider(player.hitbox);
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

/* 3. aimed fire (lerp + wobble + spread) */
function runEncounter(
  dist: number,
  stance: BrainPlayer['testStance'],
  move: boolean,
  seed: number,
  over: AgentPatch = {}
): { ttfs: number | null; shots: number; hits: number; rate: number } {
  const player = makePlayer(stance);
  const ai = makeAi(player);
  const rng = new Rng(seed);
  const a = makeShooter(ai, dist, rng, { rifle: { burstCooldown: 0 } }, over);
  const shots = recordShots(ai);
  alignMuzzle(a);
  let t = 0,
    first = null;
  const vx = move ? 4.57 : 0;
  while (t < 2.4) {
    if (vx) {
      player.position.x += vx * DT;
      player.fitHitbox();
    }
    tickSenseThink(a, DT);
    tickFire(a, DT);
    t += DT;
    if (first == null && shots.length) first = t;
  }
  phys.removeCollider(player.hitbox);
  const hits = shots.filter(Boolean).length;
  return { ttfs: first, shots: shots.length, hits, rate: hitRate(shots) };
}

let aimedStand10 = 0;
let ttfs10 = 0;
for (const dist of [10, 25] as const) {
  const runs = SEEDS.map((s): { ttfs: number | null; shots: number; hits: number; rate: number } =>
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
    const r = runEncounter(10, 'stand', false, s, { rifle: { burstCooldown: gap } });
    assert.ok(r.ttfs != null, 'spawn burst never fired');
    return r.ttfs;
  })
);
inRange('ttfs 10m with firstBurst', spawnTtfs, BASELINE.ttfsSpawn[10]);

/* 4. animated bore residual */
{
  const { bones, root } = RIG.createSkeleton();
  const group = new THREE.Group();
  group.add(root);
  group.position.set(0, 0, 10);
  group.rotation.y = Math.PI;
  group.updateMatrixWorld(true);
  const an = new Animator(RIG, bones);
  const target = new THREE.Vector3(0, 1.1, 0);
  an.setState({ clip: 'idle', aimTarget: target, lookTarget: target, aimWeight: 1 });
  for (let i = 0; i < 36; i++) {
    group.updateMatrixWorld(true);
    an.update(DT, i * DT);
  }
  const to = target.clone().sub(an.muzzleWorld);
  assert.ok(to.length() > 1, 'muzzle did not leave the shooter');
  to.normalize();
  const deg = (Math.acos(Math.max(-1, Math.min(1, an.muzzleDir.dot(to)))) * 180) / Math.PI;
  assert.ok(deg < 1, `aim IK 10m is ${deg.toFixed(2)} deg off`);
}

/* 5. world occlusion */
{
  const world = new PhysicsSystem();
  addTriangles(
    world.staticWorld,
    [-2, 0, 5, 2, 0, 5, 2, 2.4, 5, -2, 0, 5, 2, 2.4, 5, -2, 2.4, 5],
    'concrete'
  );
  world.staticWorld.build();
  const player = makePlayer('stand', world);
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
  const shots = recordShots(ai, world);
  dumpShots(a, 30);
  assert.equal(shots.filter(Boolean).length, 0, 'rounds must not pass the wall');
  world.removeCollider(player.hitbox);
}

assert.equal(COMBAT.damage, 17, 'do not inflate damage');
assert.ok(
  COMBAT.spread >= 0.018 && COMBAT.spread <= 0.04,
  `spread ${COMBAT.spread} is laser or shotgun`
);

console.log(
  `ok  smoke-ai-accuracy  acquire10=${acquire10.toFixed(3)} ttfs=${ttfs10.toFixed(3)} ` +
    `spawnTtfs=${spawnTtfs.toFixed(3)} spread10=${stand10.toFixed(3)} ` +
    `aimed10=${aimedStand10.toFixed(3)} move10=${moving.toFixed(3)}`
);
