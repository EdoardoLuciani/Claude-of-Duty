import assert from 'node:assert/strict';

import * as THREE from 'three';

import { Agent } from '../../src/ai/agent.ts';
import { INFANTRY } from '../../src/ai/capabilities.ts';
import { AiSystem } from '../../src/ai/index.ts';
import { SurfaceNav } from '../../src/ai/nav.ts';
import { type SoldierModel, VARIANT_NAMES, VARIANTS } from '../../src/ai/soldier.ts';
import { Rng } from '../../src/core/rng.ts';
import { makeHitRecord } from '../../src/physics/math.ts';
import { emptyCover, emptyNav, testSoldier } from '../lib/agent-fixture.ts';
import { createTestContext } from '../lib/context.ts';
import { fixture } from '../lib/fixture.ts';
import { addAccessCases, loadMap, synthetic } from '../lib/nav240/fixtures.ts';
import { canConnect, execute } from '../lib/nav240/harness.ts';

const f = synthetic();
const ai = fixture<AiSystem>({
  ctx: createTestContext({ providers: { physics: f.physics } }),
  root: new THREE.Group(),
  rng: new Rng(305),
  agents: [],
  grid: emptyNav(),
  cover: emptyCover(f.physics),
});
for (const name of VARIANT_NAMES) {
  const scale = VARIANTS[name];
  ai.variant = (): SoldierModel => testSoldier(scale);
  const a = new Agent(ai, { variant: name, position: new THREE.Vector3(-6, 0, -2) });
  const c = a.controller;
  assert(c);
  assert.equal(c.radius, INFANTRY.radius * scale);
  assert.equal(c.height, INFANTRY.height * scale);
  assert.ok(scale <= INFANTRY.maxScale, `${name}: update the bake profile for larger variants`);
  assert.ok(c.radius <= INFANTRY.navRadius);
  assert.equal(c.stepHeight, INFANTRY.stepHeight);
  assert.equal(c.slopeLimit, INFANTRY.slopeRadians, 'Agent must pass radians, not degrees');
  // Isolate the unit bug from size and movement tuning. 48 radians would mark
  // vertical walls as ground (cos(48) is negative).
  const hit = makeHitRecord();
  hit.surface = 0;
  hit.object = -1;
  c._classifyContact(1, 0, 0, hit);
  assert.equal(c.grounded, false, 'a vertical wall is not ground');
  assert.equal(c.touchingWall, true);
  c._classifyContact(Math.sin((47 * Math.PI) / 180), Math.cos((47 * Math.PI) / 180), 0, hit);
  assert.equal(c.grounded, true, '47 degrees is inside the infantry slope limit');
  c.grounded = false;
  c._classifyContact(Math.sin((49 * Math.PI) / 180), Math.cos((49 * Math.PI) / 180), 0, hit);
  assert.equal(c.grounded, false, '49 degrees is outside the infantry slope limit');
  a.crouch = true;
  a.locomotion.update(0);
  assert.equal(c.height, INFANTRY.crouchHeight * scale);
  a.crouch = false;
  a.locomotion.update(0);
  assert.equal(c.height, a.height);
  a.dispose();
  a.mesh.skeleton.dispose();
}

// The real controller traverses authored stairs at base and max scale.
const source = await loadMap();
addAccessCases(source);
const map = {
  ...source,
  grid: await SurfaceNav.load(source.surfaceRaw, source.physics),
};
// Straight lines only: this measures the body, not the route.
map.grid.findRoute = (_from, to, out): number => {
  map.grid.lastOutcome = 'success';
  map.grid.resolvedFloor = to.y;
  (out.points[0] ??= new THREE.Vector3()).copy(to);
  out.ladderSteps.length = 0;
  return 1;
};
for (const scale of [1, INFANTRY.maxScale])
  for (const slopeLimit of [48, INFANTRY.slopeRadians]) {
    // The old W5 approach was inside a wall shelf; don't credit depenetration
    // as a capability result. Clear approaches also cover E1's upper flights.
    for (const sample of map.cases.filter((c): boolean =>
      /^access\/(W5|W2|E1)\/flight-/.test(c.name)
    )) {
      const r = execute(map, sample, { scale, slopeLimit });
      assert.equal(
        r.arrived,
        true,
        `${sample.name} scale=${scale} slope=${slopeLimit}: ${r.status}`
      );
      assert.equal(r.recovery.length, 0);
    }
  }
// Original W4 fixture endpoints overlap facade/partition geometry. Retain those
// invalid cases, and test the actual landing between the wall and first tread.
const old = map.cases.find((c): boolean => c.name === 'W4/stairs-up');
assert(old);
const axis = old.to.clone().sub(old.from);
axis.y = 0;
axis.normalize();
const from = old.from.clone().addScaledVector(axis, 0.5),
  to = old.to.clone().addScaledVector(axis, -0.3);
for (const sample of [
  { name: 'W4/physical-landing-up', from, to },
  { name: 'W4/physical-landing-down', from: to, to: from },
]) {
  assert.equal(canConnect(map.physics, sample.from, sample.to), true);
  const r = execute(map, sample);
  assert.equal(r.arrived, true, 'descent must not finish one tread above the requested floor');
  assert.equal(r.recovery.length, 0);
}
map.grid.dispose();
console.log(
  'ok  infantry capability units, independent variants, authored stairs and floor-correct descent'
);
