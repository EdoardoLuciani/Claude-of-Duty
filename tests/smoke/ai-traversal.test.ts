import { test } from 'bun:test';
import assert from 'node:assert/strict';

import { SurfaceNav } from '../../src/ai/nav.ts';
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
