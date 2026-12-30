import { test } from 'bun:test';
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
import { loadMap, type NavigationCase, stairCases, synthetic } from '../lib/nav240/fixtures.ts';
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
for (const name of VARIANT_NAMES)
  test(`${name} fits the baked infantry profile`, (): void => {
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
  });

// The real controller traverses authored stairs at base and max scale.
test('the controller climbs authored stairs at base and max scale', async (): Promise<void> => {
  const source = await loadMap();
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
    for (const sample of map.meta.buildings!.flatMap(({ spec }): NavigationCase[] =>
      stairCases(map, spec.id)
    )) {
      const r = execute(map, sample, { scale });
      assert.equal(r.arrived, true, `${sample.name} scale=${scale}: ${r.status}`);
      assert.equal(r.recovery.length, 0);
    }
  for (const sample of stairCases(map, 'W4').slice(0, 2)) {
    assert.equal(canConnect(map.physics, sample.from, sample.to), true);
    const r = execute(map, sample);
    assert.equal(r.arrived, true, 'descent must not finish one tread above the requested floor');
    assert.equal(r.recovery.length, 0);
  }
  map.grid.dispose();
});
