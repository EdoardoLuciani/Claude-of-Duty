/** When a rifle may fire, and how often. */
import { test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import type { Agent } from '../../src/ai/agent.ts';
import { RIFLE } from '../../src/ai/tuning.ts';
import { type AgentPatch, makeAgent } from '../lib/agent-fixture.ts';
import { brainAnimator, brainPhysics, midpointRng } from '../lib/ai-brain-fixture.ts';
import { FRAME_SOURCES } from '../lib/frame-sources.ts';

function lastShot(times: number[]): number {
  const time = times.at(-1);
  assert.ok(typeof time === 'number');
  return time;
}
const DT = 1 / 60;
const rng = midpointRng();

/** A soldier 20 m from a player in plain view, ordered to fire. */
function shooter(...over: AgentPatch[]): Agent {
  const a = makeAgent(
    {
      hasTarget: true,
      wantFire: true,
      lastKnown: new THREE.Vector3(0, 1.1, -10),
      position: new THREE.Vector3(0, 0, 10),
      yaw: Math.PI,
      targetYaw: Math.PI,
      aimWeight: 1,
      rng,
      phys: brainPhysics(),
      animator: brainAnimator({
        muzzleWorld: new THREE.Vector3(0.15, 1.42, 10),
        muzzleDir: new THREE.Vector3(0, 0, -1),
      }),
    },
    ...over
  );
  a.ai.agents = [a];
  return a;
}

function aimMuzzle(a: Agent): void {
  const o = a.animator.muzzleWorld;
  o.set(a.position.x + 0.15, a.position.y + 1.42, a.position.z);
  a.animator.muzzleDir.copy(a.lastKnown).sub(o).normalize();
}

function attachShots(a: Agent): { origin: THREE.Vector3; dir: THREE.Vector3 }[] {
  const shots: Array<{ origin: THREE.Vector3; dir: THREE.Vector3 }> = [];
  a.ai.onAgentFire = (_agent, origin, dir): number => {
    shots.push({ origin: origin.clone(), dir: dir.clone() });
    return 1;
  };
  return shots;
}

for (const reason of ['muzzle', 'alignment', 'reload', 'vault', null])
  test(`a clear shot fires${reason ? `, but not through ${reason}` : ''}`, (): void => {
    const a = shooter();
    if (reason === 'muzzle') a.phys.lineOfSight = (): boolean => false;
    if (reason === 'reload') a.animator.reloadT = 0;
    if (reason === 'vault') a.animator.vaultT = 0;
    const shots = attachShots(a);
    aimMuzzle(a);
    if (reason === 'alignment') a.animator.muzzleDir.set(1, 0, 0);
    a.rifle.update(DT);
    assert.equal(shots.length, reason ? 0 : 1);
    assert.equal(a.rifle.muzzleBlocked, reason === 'muzzle');
  });

// Issue 605. Fire eligibility is held fixed.
test('fire cadence is independent of frame rate', (): void => {
  const held = new Set<Agent>();
  const gun = (
    over: AgentPatch = {}
  ): { a: Agent; times: number[]; step: (dt: number) => number } => {
    const a = shooter(over);
    a.animator.reload = function (): void {
      this.reloadT = 0;
    };
    a.ai.emitReload = (): void => {};
    const times: number[] = [];
    let t = 0;
    a.ai.onAgentFire = (): number => {
      if (held.has(a)) return 0; // a resolved-shot friendly rejection
      times.push(t);
      return 1;
    };
    const step = (dt: number): number => {
      t += dt;
      const before = times.length;
      a.wantFire = true;
      aimMuzzle(a);
      a.rifle.update(dt);
      return times.length - before;
    };
    return { a, times, step };
  };
  // Held down, the trigger sustains the authored rate at any frame rate.
  const counts = [];
  for (const [label, nextDt] of FRAME_SOURCES) {
    const { a, times, step } = gun({ rifle: { ammo: 1e6 } });
    while (times.length < 2 || lastShot(times) - times[0] < 10) step(nextDt());
    const expected = 1 + (lastShot(times) - times[0]) * RIFLE.rate;
    assert.ok(
      Math.abs(times.length - expected) <= 1,
      `${label}: ${times.length} rounds, expected ~${expected.toFixed(1)}`
    );
    for (let i = 1; i < times.length; i++)
      assert.ok(times[i] - times[0] >= i / RIFLE.rate - 1e-9, `${label}: round ${i} early`);
    assert.equal(1e6 - a.rifle.ammo, times.length, `${label}: one cartridge per round`);
    counts.push(times.length);
  }
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, 'the rate varies with FPS');

  // Friendly holds and reloads do not bank rounds: the first clear frame fires
  // at most once and the authored interval follows.
  for (const name of ['friendly hold', 'reload']) {
    const { a, times, step } = gun({ rifle: { ammo: 1e6 } });
    for (let i = 0; i < 30; i++) step(DT);
    if (name === 'reload') a.rifle.ammo = 0;
    else held.add(a);
    const before = times.length;
    for (let i = 0; i < 60; i++) step(DT);
    assert.equal(times.length, before, `${name}: no rounds during the block`);
    assert.equal(
      a.rifle.ammo,
      name === 'reload' ? RIFLE.magazine : 1e6 - before,
      `${name}: ammo kept`
    );
    held.delete(a);
    a.animator.reloadT = -1;
    const resumed = times.length;
    assert.equal(step(DT), 1, `${name}: the clear frame fires one round`);
    while (times.length === resumed + 1) step(DT);
    assert.ok(lastShot(times) - times[resumed] >= 1 / RIFLE.rate - 1e-9, `${name}: banked round`);
  }

  // The magazine's last round does not also start the reload in its frame.
  {
    const { a, step } = gun({ rifle: { ammo: 1 } });
    assert.equal(step(DT), 1);
    assert.equal(a.rifle.ammo, 0);
    assert.equal(a.animator.reloading, false, 'reload waits for a later frame');
  }

  // Overload: a 1 s hitch fires at most RIFLE.perFrame rounds; no backlog.
  {
    const { a, step } = gun({ rifle: { ammo: 1e6 } });
    step(DT);
    assert.equal(step(1), RIFLE.perFrame, 'AI hitch catches up to the bound');
    assert.equal(step(DT), 1, 'the next frame fires one due round');
    assert.equal(step(DT), 0, 'and does not drain a backlog');
    assert.equal(1e6 - a.rifle.ammo, 2 + RIFLE.perFrame);
  }
});

/** A soldier whose real animator holds the rifle, facing +Z on open ground. */
function rifleman(over: AgentPatch = {}): Agent {
  const a = makeAgent(
    {
      phys: brainPhysics(),
      hasTarget: true,
      wantFire: true,
      aimWeight: 1,
      health: 100,
    },
    over
  );
  a.animator.probe = undefined;
  a.ai.agents = [a];
  return a;
}

test('he fires once his rifle is up, even at a player circling close or through a hit', (): void => {
  for (const distance of [2, 3, 10]) {
    const a = rifleman({ aimWeight: 0 });
    const shots = attachShots(a);
    const step = (angle: number): void => {
      a.lastKnown.set(Math.sin(angle) * distance, 1.3, Math.cos(angle) * distance);
      a.targetYaw = angle;
      a.turnBody(3.4, DT);
      a.rifle.ammo = 30;
      a.rifle.update(DT);
      a.drive(DT);
    };
    for (let i = 0; i < 30; i++) step(0);
    assert.equal(shots.length, 0, 'a lowered rifle does not fire');
    a.aimWeight = 1;
    for (let i = 0; i < 30; i++) step(0);
    const raised = shots.length;
    assert.ok(raised > 0, 'a raised one does');
    a.animator.hit('torso', 0, -1);
    for (let i = 1; i <= 60; i++) step((6 / distance) * i * DT);
    assert.ok(shots.length > raised + 5, `${shots.length - raised} shots at ${distance} m`);
  }
});
