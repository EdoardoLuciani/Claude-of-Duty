import { test } from 'bun:test';
import assert from 'node:assert/strict';

import { Vector3 } from 'three';

import { STATE } from '../../src/ai/agent-state.ts';
import { SurfaceNav } from '../../src/ai/nav.ts';
import { Rng } from '../../src/core/rng.ts';
import { loadMap, type NavigationCase, stairCases, vec } from '../lib/nav240/fixtures.ts';
import { execute, makeWalker } from '../lib/nav240/harness.ts';

test('captured upstairs routes complete, and a stranded vault is rejected', async (): Promise<void> => {
  const source = await loadMap();
  // September 26 capture: exact world-space upstairs objectives plus the occupied
  // W2 setback terrace. Testing only the stair landing missed its facade barrier.
  const [stairs] = stairCases(source, 'W2');
  const terrace = vec([-4.057, 3.455, 7.614]);
  const cases: NavigationCase[] = [
    {
      name: 'capture/7-W2',
      from: vec([-21.916, 0.372, -31.429]),
      to: vec([-6.602, 3.484, 10.324]),
    },
    { name: 'capture/9-W2', from: vec([-10.564, 0.1, -14.756]), to: vec([-7.589, 3.473, 6.279]) },
    { name: 'capture/7-W5', from: vec([-9.431, -0.118, 24.247]), to: vec([2.301, 3.473, 31.815]) },
    { name: 'W2/apartment-to-terrace', from: stairs.to, to: terrace },
    { name: 'W2/terrace-to-apartment', from: terrace, to: stairs.to },
    { name: 'W2/street-to-terrace', from: stairs.from, to: terrace },
  ];
  const f = {
    ...source,
    grid: await SurfaceNav.load(source.surfaceRaw, source.physics),
  };
  for (const c of cases) {
    for (const options of [{ speed: 1.5 }, { speed: 4.3, dt: 1 / 30 }]) {
      const r = execute(f, c, options);
      assert.ok(
        r.arrived,
        `${c.name} at ${options.speed}: ${r.status}, ${r.horizontalError}/${r.floorError}`
      );
      assert.equal(r.recovery.length, 0, 'never credit teleporting');
      assert.equal(r.recoveryAttempts, 0, 'these routes must not require local recovery either');
    }
  }

  // Real search timing + real controller, with the long captured W2 route. Nearby
  // noisy sound evidence must not destroy the route before the stair is reached.
  const [c] = cases,
    a = makeWalker(f, c.from, 7);
  Object.assign(a, {
    state: STATE.ALERT,
    stateTime: 0,
    lastKnown: c.to.clone(),
    lastKnownAge: 0,
    lastKnownKind: 'sound',
    rng: new Rng(17),
    wantFire: false,
  });
  a.search.begin();
  const investigationSeconds = a.search.until;
  assert.ok(investigationSeconds > 0);
  const initialGoal = a.travel.moveTarget.clone(),
    deadline = a.search.travelUntil;
  assert.ok(deadline > investigationSeconds * 3 && deadline <= 90);
  assert.equal(a.search.reached, false, 'a solved path is not arrival');
  for (let frame = 0; frame < 6000 && !a.search.reached; frame++) {
    const dt = 1 / 60;
    a.ai._pathBudget = 2;
    if (frame % 120 === 60)
      a.noteEvidence(c.to.clone().add(new Vector3(frame % 240 ? 3 : -3, 0, 0)), 'sound', 0);
    a.update(dt);
    assert.equal(a.state, STATE.ALERT, 'search must survive real travel time');
    assert.ok(
      a.travel.moveTarget.distanceTo(initialGoal) < 1e-6,
      'nearby noise must preserve the active destination'
    );
    assert.equal(
      a.search.travelUntil,
      deadline,
      'noise must not indefinitely renew the travel budget'
    );
  }
  assert.equal(a.search.reached, true);
  assert.ok(a.position.distanceTo(initialGoal) < 0.5);
  assert.ok(Math.abs(a.position.y - c.to.y) <= 0.18);
  assert.ok(a.stateTime > investigationSeconds, 'fixture must exceed the old search deadline');
  assert.ok(
    a.search.until >= a.stateTime + investigationSeconds - 0.02,
    'arrival gets investigation time'
  );
  assert.equal(a.recoveries.length, 0);

  // The recorded hop strands soldier 1 on a three-polygon prop island.
  assert.equal(
    f.grid.canVault(
      vec([-2.431, 0.151, -12.384]),
      vec([-2.0395839327, 0.96740094275, -10.93596910866]),
      vec([0, 0.1, -8])
    ),
    false
  );
  const stranded = makeWalker(f, vec([-2.431, 0.151, -12.384]), 1);
  stranded.yaw = 0.264;
  stranded.travel.stepTo(vec([0, 0.1, -8]));
  stranded.vault.tryStart();
  assert.equal(stranded.vault.t, -1, 'real agent must reject the recorded stranded hop');
  assert.equal(stranded.vault.outcome, 'rejected');
  assert.equal(stranded.recoveries.length, 0);
  f.grid.dispose();
});
