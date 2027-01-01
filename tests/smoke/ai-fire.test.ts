/** When a rifle may fire, and how often. */
import { test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import { STATE } from '../../src/ai/agent-state.ts';
import type { Agent } from '../../src/ai/agent.ts';
import { COMBAT } from '../../src/ai/tuning.ts';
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
      state: STATE.COMBAT,
      hasTarget: true,
      targetVisible: true,
      wantFire: true,
      lastKnownKind: 'visual',
      lastKnown: new THREE.Vector3(0, 1.1, -10),
      lastKnownAge: 0,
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
      rifle: { spread: 0, burstCooldown: 0 },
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
  a.ai.onAgentFire = (_agent, origin, dir): boolean => {
    shots.push({ origin: origin.clone(), dir: dir.clone() });
    return true;
  };
  return shots;
}

for (const reason of ['muzzle', 'alignment', 'friendly', 'reload', 'vault', null])
  test(`a clear shot fires${reason ? `, but not through ${reason}` : ''}`, (): void => {
    const a = shooter();
    if (reason === 'muzzle') a.phys.lineOfSight = (from): boolean => from.y >= 1.55; // eyes only
    if (reason === 'friendly')
      a.ai.agents.push(makeAgent({ id: 2, position: new THREE.Vector3(0, 0, 5) }));
    if (reason === 'reload') a.animator.reloadT = 0;
    if (reason === 'vault') a.animator.vaultT = 0;
    const shots = attachShots(a);
    aimMuzzle(a);
    if (reason === 'alignment') a.animator.muzzleDir.set(1, 0, 0);
    a.rifle.update(DT);
    a.rifle.updateFireBlock();
    assert.equal(shots.length, reason ? 0 : 1);
    if (reason !== 'vault')
      assert.equal(a.rifle.fireBlock, reason === 'alignment' ? 'muzzle' : reason);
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
    a.ai.onAgentFire = (): boolean => {
      if (held.has(a)) return false; // a resolved-shot friendly rejection
      times.push(t);
      return true;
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
  const endless = midpointRng();
  endless.int = (): number => 1e6;

  // A continuous burst sustains the authored fire rate at any frame rate.
  for (const fireRate of [COMBAT.fireRate, COMBAT.fireRateIrregular]) {
    const counts = [];
    for (const [label, nextDt] of FRAME_SOURCES) {
      const { a, times, step } = gun({
        rng: endless,
        rifle: { fireRate, ammo: 1e6, magSize: 1e6 },
      });
      while (times.length < 2 || lastShot(times) - times[0] < 10) step(nextDt());
      const expected = 1 + (lastShot(times) - times[0]) * fireRate;
      assert.ok(
        Math.abs(times.length - expected) <= 1,
        `AI ${fireRate}/s @ ${label}: ${times.length} rounds, expected ~${expected.toFixed(1)}`
      );
      for (let i = 1; i < times.length; i++) {
        assert.ok(times[i] - times[0] >= i / fireRate - 1e-9, `AI @ ${label}: round ${i} early`);
      }
      assert.equal(1e6 - a.rifle.ammo, times.length, `AI @ ${label}: one cartridge per round`);
      counts.push(times.length);
    }
    assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, 'AI cadence varies with FPS');
  }

  // Intentional burst gaps survive: each burst is burstMin rounds at the fire
  // rate, and the next burst starts no sooner than the gap after the last.
  const gap = (COMBAT.burstGapMin + COMBAT.burstGapMax) * 0.5;
  for (const [label, nextDt] of FRAME_SOURCES) {
    const { times, step } = gun({ rifle: { ammo: 1e6, magSize: 1e6 } });
    let maxDt = 0;
    while (times.length < 10 * COMBAT.burstMin) step((maxDt = Math.max(maxDt, nextDt())));
    for (let b = 0; b < 10; b++) {
      const first = times[b * COMBAT.burstMin];
      const last = times[(b + 1) * COMBAT.burstMin - 1];
      const span = (COMBAT.burstMin - 1) / COMBAT.fireRate;
      assert.ok(last - first >= span - 1e-9, `AI burst @ ${label}: early round`);
      assert.ok(last - first < span + maxDt + 1e-9, `AI burst @ ${label}: late round`);
      if (b > 0) {
        const prev = times[(b - 1) * COMBAT.burstMin];
        assert.ok(first - prev >= gap - 1e-9, `AI burst @ ${label}: gap skipped`);
      }
    }
  }

  // Friendly holds and reloads do not bank rounds: the first clear frame fires
  // at most once and the authored interval follows.
  for (const name of ['friendly hold', 'reload']) {
    const { a, times, step } = gun({ rng: endless, rifle: { ammo: 1e6, magSize: 1e6 } });
    for (let i = 0; i < 30; i++) step(DT);
    if (name === 'reload') a.rifle.ammo = 0;
    else held.add(a);
    const before = times.length;
    for (let i = 0; i < 60; i++) step(DT);
    assert.equal(times.length, before, `${name}: no rounds during the block`);
    assert.equal(
      a.rifle.ammo,
      name === 'reload' ? a.rifle.magSize : 1e6 - before,
      `${name}: ammo kept`
    );
    held.delete(a);
    a.animator.reloadT = -1;
    const resumed = times.length;
    assert.equal(step(DT), 1, `${name}: the clear frame fires one round`);
    while (times.length === resumed + 1) step(DT);
    assert.ok(
      lastShot(times) - times[resumed] >= 1 / COMBAT.fireRate - 1e-9,
      `${name}: banked round`
    );
  }

  // The magazine's last round does not also start the reload in its frame.
  {
    const { a, step } = gun({ rng: endless, rifle: { ammo: 1 } });
    assert.equal(step(DT), 1);
    assert.equal(a.rifle.ammo, 0);
    assert.equal(a.animator.reloading, false, 'reload waits for a later frame');
  }

  // Overload: a 1 s hitch fires at most maxShotsPerFrame rounds; no backlog.
  {
    const { a, step } = gun({ rng: endless, rifle: { ammo: 1e6, magSize: 1e6 } });
    step(DT);
    assert.equal(step(1), COMBAT.maxShotsPerFrame, 'AI hitch catches up to the bound');
    assert.equal(step(DT), 1, 'the next frame fires one due round');
    assert.equal(step(DT), 0, 'and does not drain a backlog');
    assert.equal(1e6 - a.rifle.ammo, 2 + COMBAT.maxShotsPerFrame);
  }
});

/** A soldier whose real animator holds the rifle, facing +Z on open ground. */
function rifleman(over: AgentPatch = {}): Agent {
  const a = makeAgent(
    {
      phys: brainPhysics(),
      state: STATE.COMBAT,
      hasTarget: true,
      targetVisible: true,
      wantFire: true,
      aimWeight: 1,
      health: 100,
      lastKnownAge: 0,
      rifle: { burstCooldown: 0 },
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
      a.rifle.burstLeft = 5;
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

test('ducking from near misses does not put his muzzle behind the cover he fires over', (): void => {
  const a = rifleman({ suppression: 1.1 });
  a.lastKnown.set(0, 1.3, 10);
  a.aimTarget.copy(a.lastKnown);
  for (let i = 0; i < 60; i++) {
    a.drive(DT);
    assert.ok(a.animator.muzzlePlanned.y > 1.27, `muzzle at ${a.animator.muzzlePlanned.y} m`);
  }
  assert.ok(a.animator.muzzlePlanned.equals(a.animator.muzzleWorld), 'lanes use the raised muzzle');
});
