/** Issue #356: height-aware lob, cooked 3D arc clearance and live launch parity. */
import { test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import { AiSystem } from '../../src/ai/index.ts';
import { THROW_POINT } from '../../src/ai/poses.ts';
import { Squad } from '../../src/ai/squad.ts';
import { GRENADE } from '../../src/ai/tuning.ts';
import type { EngineEventMap } from '../../src/core/events.ts';
import { GRENADE_BODY, GRENADE_FUSE, updateGrenades } from '../../src/core/grenades.ts';
import { Rng } from '../../src/core/rng.ts';
import { PhysicsSystem } from '../../src/physics/index.ts';
import { WeaponSystem } from '../../src/weapons/index.ts';
import { WorldSystem } from '../../src/world/index.ts';
import { makeAgent } from '../lib/agent-fixture.ts';
import { createTestContext } from '../lib/context.ts';
import { addBox } from '../lib/static-world.ts';

function fixture(): {
  ai: AiSystem;
  phys: PhysicsSystem;
} {
  const phys = new PhysicsSystem(),
    ai = new AiSystem();
  ai.phys = phys;
  const weapons = new WeaponSystem();
  weapons.createGrenade = (): THREE.Mesh => new THREE.Mesh();
  const world = new WorldSystem();
  world.groundHeight = (): number => 0;
  ai.ctx = createTestContext({ providers: { weapons, world } });
  addBox(phys, [0, -0.1, 0, 100, 0.2, 100]);
  return { ai, phys };
}

/** Where a soldier stands for the grenade to leave his hand at `from`. */
const thrower = (from: THREE.Vector3): THREE.Vector3 =>
  new THREE.Vector3(...THROW_POINT).negate().add(from);

test('throws clear ceilings, walls and allies at any elevation and land as planned', (): void => {
  function measureFlight(
    phys: PhysicsSystem,
    body: ReturnType<PhysicsSystem['addRigidBody']>,
    land: THREE.Vector3,
    duration = GRENADE_FUSE
  ): { closest: number; airborneImpacts: number } {
    let closest = Infinity,
      airborneImpacts = 0;
    body.onImpact = (_body, _x, y): void => {
      if (y > 1) airborneImpacts++;
    };
    for (let i = 0; i < Math.ceil(duration * 120); i++) {
      phys.bodies.step(1 / 120);
      closest = Math.min(closest, body.position.distanceTo(land));
    }
    return { closest, airborneImpacts };
  }
  const from = new THREE.Vector3(0, 1.5, 0),
    target = new THREE.Vector3(12, 1.2, 0);
  const land = new THREE.Vector3();
  const f = fixture();
  assert.equal(f.ai.predictGrenadeLand(from, target, land), 12);
  assert(
    Math.abs(land.y - GRENADE_BODY.radius) < 1e-5,
    'aim at the floor, not the remembered eye height'
  );
  const flat = { ...f.ai._grenadeLob(from, target) };
  function endpoint(arc: AiSystem['_grenadeArc'], origin: THREE.Vector3): void {
    const t = arc.tAir;
    assert(Math.abs(origin.y + arc.vy * t + 0.5 * f.phys.gravity * t * t - arc.y) < 1e-6);
    assert(Math.abs(arc.vh * t - arc.dist) < 1e-6);
  }
  endpoint(flat, from);

  // The landing floor must be selected at the target's height, even above the
  // old thrower-relative ground probe. Same horizontal coordinates, different arc.
  addBox(f.phys, [12, 3.9, 0, 4, 0.2, 8]);
  const upstairs = new THREE.Vector3(12, 5.2, 0);
  assert.equal(f.ai.predictGrenadeLand(from, upstairs, land), 12);
  assert(Math.abs(land.y - 4 - GRENADE_BODY.radius) < 1e-5);
  const raised = { ...f.ai._grenadeLob(from, upstairs) };
  endpoint(raised, from);
  assert(raised.vy > flat.vy, 'an upstairs target changes the vertical launch');

  // A descending throw also solves the actual target floor, not launch elevation.
  const highFrom = new THREE.Vector3(0, 7.5, 0),
    downstairs = new THREE.Vector3(-12, 1.2, 0);
  assert.equal(f.ai.predictGrenadeLand(highFrom, downstairs, land), 12);
  assert(Math.abs(land.y - GRENADE_BODY.radius) < 1e-5);
  endpoint(f.ai._grenadeLob(highFrom, downstairs), highFrom);
  assert.equal(
    f.ai.predictGrenadeLand(from, new THREE.Vector3(100, 1.2, 0), land),
    -1,
    'out of range'
  );
  addBox(f.phys, [12, 39.9, 0, 4, 0.2, 8]);
  assert.equal(
    f.ai.predictGrenadeLand(from, new THREE.Vector3(12, 41.2, 0), land),
    -1,
    'unreachable height'
  );

  // Real cooked collision, not a straight LOS test: an open sightline under a
  // thin ceiling still has an obstructed lob. A high wall is also refused.
  for (const obstruction of ['ceiling', 'wall']) {
    const blocked = fixture();
    if (obstruction === 'ceiling') addBox(blocked.phys, [6, 2.3, 0, 16, 0.02, 8]);
    else addBox(blocked.phys, [6, 3, 0, 0.02, 6, 8]);
    if (obstruction === 'ceiling') assert(blocked.phys.lineOfSight(from, target));
    assert.equal(blocked.ai.predictGrenadeLand(from, target, land), -1, obstruction);
    const agent = makeAgent({
      ai: blocked.ai,
      position: thrower(from),
    });
    assert(agent.grenade.unsafe(target), 'unsafe arc holds the grenade');
  }
  const lowWall = fixture();
  addBox(lowWall.phys, [6, 0.4, 0, 0.1, 0.8, 8]);
  assert.equal(
    lowWall.ai.predictGrenadeLand(from, target, land),
    12,
    'clear arc over low cover is allowed'
  );

  const live = fixture();
  assert.equal(live.ai.predictGrenadeLand(from, target, land), 12);
  const arc = { ...live.ai._grenadeArc };
  const source = makeAgent();
  assert(live.ai.throwGrenade(source, from, target));
  const { body, mesh } = live.ai._grenades[0];
  assert(mesh.position.equals(from), 'show the launch origin before sync');
  assert(Math.abs(body.linearVelocity.y - arc.vy) < 1e-6);
  assert(Math.abs(body.linearVelocity.x - arc.vh) < 1e-6);
  const { closest } = measureFlight(live.phys, body, land, arc.tAir + 0.1);
  assert(closest < GRENADE.landingTolerance, `live landing agrees with safety arc: ${closest} m`);
  const detonations: EngineEventMap['explosion'][] = [];
  live.ai.ctx.events.on('explosion', (payload): number => detonations.push(payload));
  updateGrenades(live.ai._grenades, GRENADE_FUSE, live.ai.ctx, live.phys);
  assert.equal(detonations.length, 1);
  assert.equal(detonations[0].kind, 'grenade', 'AI grenade selects the recorded grenade bank');
  assert.equal(detonations[0].source, source, 'the blast is credited to the thrower');
  assert(
    !live.phys.bodies.bodies.includes(body) && mesh.parent === null,
    'detonation removes both'
  );

  // Grazing sides: a 60 mm gap clears a 50 mm sphere, but a 40 mm gap blocks it.
  for (const gap of [0.06, 0.04]) {
    const side = fixture();
    addBox(side.phys, [6, 4, gap + 0.1, 1, 8, 0.2]);
    const blocked = gap < GRENADE_BODY.radius;
    assert.equal(side.ai.predictGrenadeLand(from, target, land), blocked ? -1 : 12);
    const agent = makeAgent({
      ai: side.ai,
      position: thrower(from),
    });
    assert.equal(agent.grenade.unsafe(target), blocked);
    side.ai.throwGrenade(makeAgent(), from, target);
    const grenade = side.ai._grenades[0].body;
    const result = measureFlight(side.phys, grenade, land);
    assert.equal(result.airborneImpacts > 0, blocked, 'side clearance agrees with live collisions');
    assert.equal(
      result.closest < GRENADE.landingTolerance,
      !blocked,
      'side clearance agrees with live landing'
    );
  }
  // This wall clears the continuous parabola by 75 mm, but not the lower
  // semi-implicit 120 Hz trajectory. It must be held before the airborne impact.
  const top = fixture(),
    topArc = top.ai._grenadeLob(from, target),
    midpoint = 6 / topArc.vh;
  const height = from.y + topArc.vy * midpoint + 0.5 * top.phys.gravity * midpoint ** 2 - 0.075;
  addBox(top.phys, [6, height / 2, 0, 0.02, height, 8]);
  assert.equal(top.ai.predictGrenadeLand(from, target, land), -1, 'near-clearance wall top');
  assert(
    makeAgent({
      ai: top.ai,
      position: thrower(from),
    }).grenade.unsafe(target)
  );
  top.ai.throwGrenade(makeAgent(), from, target);
  const result = measureFlight(top.phys, top.ai._grenades[0].body, land);
  assert(
    result.airborneImpacts > 0 && result.closest > GRENADE.landingTolerance,
    'live wall-top collision confirms the hold'
  );
});

test('a throw he has to call off is given back to the squad', (): void => {
  const a = makeAgent({
    hasTarget: true,
    lastKnownKind: 'visual',
    lastKnownAge: 0,
    grenade: { cooldown: 0 },
  });
  const squad = new Squad(a.ai, new Rng(1));
  squad.add(a);
  squad.grenadeCooldown = 0;
  squad.wantFlush = true;
  let clear = true;
  a.grenade.unsafe = (): boolean => !clear;
  const target = new THREE.Vector3(0, 0, 12);
  a.grenade.tryThrow(target, 12);
  assert.ok(squad.flushUsed && squad.grenadeCooldown > 0, 'the throw is claimed');
  clear = false;
  for (let i = 0; i < 40; i++) a.grenade.update(1 / 60);
  assert.ok(a.grenade.held);
  assert.equal(squad.flushUsed, false);
  assert.equal(squad.flushFails, 1);
  assert.ok(squad.grenadeCooldown <= 0, 'another may be tried at once');
});
