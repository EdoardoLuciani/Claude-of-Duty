import assert from 'node:assert/strict';

import { Vector3 } from 'three';

import { STATE } from '../../src/ai/agent-state.ts';
import { SurfaceNav } from '../../src/ai/nav.ts';
import { Rng } from '../../src/core/rng.ts';
import { addFollowupCases, loadMap, vec } from '../lib/nav240/fixtures.ts';
import { execute, makeWalker } from '../lib/nav240/harness.ts';

const source = await loadMap(),
  baseCount = source.cases.length;
addFollowupCases(source);
const f = {
  ...source,
  grid: await SurfaceNav.load(source.surfaceRaw, source.physics),
};
const candidate = {
  query(
    from: Vector3,
    to: Vector3
  ): { points: Vector3[]; outcome: SurfaceNav['lastOutcome']; reason?: string | null } {
    const points: Vector3[] = [],
      n = f.grid.findPath(from, to, points);
    return { points: points.slice(0, n), outcome: f.grid.lastOutcome, reason: f.grid.lastReason };
  },
};
for (const c of f.cases.slice(baseCount)) {
  for (const options of [{ speed: 1.5 }, { speed: 4.3, dt: 1 / 30 }]) {
    const r = execute(f, candidate, c, options);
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
const c = f.cases[baseCount],
  a = makeWalker(f, candidate, c.from, 7);
Object.assign(a, {
  state: STATE.ALERT,
  stateTime: 0,
  lastKnown: c.to.clone(),
  lastKnownAge: 0,
  lastKnownKind: 'sound',
  rng: new Rng(17),
  searchPoint: new Vector3(),
  _searchCand: [new Vector3(), new Vector3(), new Vector3()],
  _searchUntil: 0,
  patrolPoints: null,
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
f.physics.removeCharacter(a.controller);

// The recorded hop strands soldier 1 on a three-polygon prop island.
assert.equal(
  f.grid.canVault(
    vec([-2.431, 0.151, -12.384]),
    vec([-2.0395839327, 0.96740094275, -10.93596910866]),
    vec([0, 0.1, -8])
  ),
  false
);
const stranded = makeWalker(f, candidate, vec([-2.431, 0.151, -12.384]), 1);
stranded.yaw = 0.264;
stranded.travel.stepTo(vec([0, 0.1, -8]));
stranded.vault.tryStart();
assert.equal(stranded.vault.t, -1, 'real agent must reject the recorded stranded hop');
assert.equal(stranded.vault.outcome, 'rejected');
assert.equal(stranded.recoveries.length, 0);
f.physics.removeCharacter(stranded.controller);
f.grid.dispose();
console.log(
  'ok  captured upstairs routes at walk/run speeds, terrace access, search continuity and stranded-vault rejection'
);
