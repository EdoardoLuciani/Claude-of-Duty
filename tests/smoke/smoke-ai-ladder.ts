import assert from 'node:assert/strict';

import { BoxGeometry, Mesh, MeshBasicMaterial, Scene } from 'three';

import { INFANTRY } from '../../src/ai/capabilities.ts';
import type { LadderCursor, LadderDescriptor, LadderDirection } from '../../src/ai/ladder.ts';
import { LADDER, LadderMotor } from '../../src/ai/ladder.ts';
import type { WorldLadder } from '../../src/core/model-metadata.ts';
import { CharacterController } from '../../src/physics/character.ts';
import { checkedLadderDescriptors } from '../../tools/lib/nav-format.ts';
import {
  assertLadderRestored as restored,
  directedPoints,
  ladderController as controller,
  ladderProfiles,
  reverseCursor,
  segmentSpan,
} from '../lib/ladder-fixture.ts';
import { loadMap, physicsFor } from '../lib/nav240/fixtures.ts';

const f = await loadMap();
assert(f.meta.volumes);
const descriptors = f.ladders;
assert.equal(descriptors.length, 6);
const profiles = ladderProfiles();
const results = [],
  interruptions = [],
  boundaries = [];
function run(
  c: CharacterController,
  d: LadderDescriptor,
  direction: LadderDirection,
  dt: number,
  cursor?: LadderCursor
): {
  calls: number;
  moves: number;
  maxMove: number;
  maxError: number;
  samples: { phase: string; foot: { x: number; y: number; z: number } }[];
  final: { x: number; y: number; z: number };
  supported: boolean;
} {
  const motor = new LadderMotor(c, d, direction, cursor);
  let calls = 0,
    moves = 0,
    maxMove = 0,
    maxError = 0;
  const radius = c.radius,
    height = c.height,
    mask = c.mask;
  const samples: { phase: string; foot: { x: number; y: number; z: number } }[] = [];
  // Initialization above is the only fixture positioning. No motor teleport,
  // capsule resize or mask change can hide a failed physical passage.
  c.setPosition =
    c.teleport =
    c.setHeight =
      (): never => {
        throw new Error('relocation/resize forbidden');
      };
  const native = c.move.bind(c);
  c.move = (dx, dy, dz): number => {
    assert.equal(c.radius, radius);
    assert.equal(c.height, height);
    assert.equal(c.mask, mask);
    assert.equal(c.stepHeight, 0);
    assert.equal(c.snapDistance, 0);
    const before = { ...c.position };
    const value = native(dx, dy, dz);
    assert.equal(c.mask, mask);
    assert.equal(c.radius, radius);
    assert.equal(c.height, height);
    const distance = Math.hypot(
      c.position.x - before.x,
      c.position.y - before.y,
      c.position.z - before.z
    );
    maxMove = Math.max(maxMove, distance);
    maxError = Math.max(
      maxError,
      Math.hypot(
        c.position.x - before.x - dx,
        c.position.y - before.y - dy,
        c.position.z - before.z - dz
      )
    );
    moves++;
    samples.push({ phase: motor.phase, foot: { ...c.position } });
    return value;
  };
  while (motor.status === 'active' && calls++ < 1000) {
    const before = moves;
    motor.advance(dt);
    assert.ok(moves - before <= LADDER.maxSubsteps);
    assert.ok(maxMove <= LADDER.speed * LADDER.step + 1e-10);
    if (calls === 1) {
      if (dt === 0.25) {
        assert.equal(moves, LADDER.maxSubsteps);
        assert.ok(motor.cursor.pendingTime > 0.1);
      }
      if (dt === 1 / 120) assert.equal(moves, 0, '120Hz carries the half quantum');
      const snapshot = JSON.stringify([motor.cursor, c.position]);
      motor.advance(0);
      assert.equal(
        JSON.stringify([motor.cursor, c.position]),
        snapshot,
        'pause must preserve backlog and foot'
      );
    }
  }
  assert.equal(motor.status, 'complete', `${d.id}/${direction}/${dt}: ${motor.failure}`);
  restored(c);
  assert.equal(c.grounded, true);
  const end = d.points[direction === 'up' ? 3 : 0];
  assert.ok(Math.hypot(c.position.x - end.x, c.position.y - end.y, c.position.z - end.z) < 1e-6);
  assert.ok(Math.abs(motor.verticalTravel - (d.points[2].y - d.points[1].y)) < 1e-6);
  return {
    calls,
    moves,
    maxMove,
    maxError,
    samples,
    final: { ...c.position },
    supported: c.grounded,
  };
}
for (const d of descriptors)
  for (const profile of profiles)
    for (const direction of ['up', 'down'] as const)
      for (const dt of [1 / 30, 1 / 60, 1 / 120, 0.25]) {
        const c = controller(f.physics.staticWorld, d, direction, profile);
        const result = run(c, d, direction, dt);
        results.push({ id: d.id, profile: profile.name, direction, dt, ...result });
        // Native supported continuation beyond the landing, not just roof projection.
        const before = { ...c.position };
        c.move = CharacterController.prototype.move.bind(c);
        c.move(d.normal.x * 0.2, 0, d.normal.z * 0.2);
        assert.ok(
          Math.hypot(
            c.position.x - before.x - d.normal.x * 0.2,
            c.position.z - before.z - d.normal.z * 0.2
          ) < 1e-6
        );
        assert.ok(
          c.grounded && Math.abs(c.position.y - before.y) <= LADDER.supportDistance,
          `${d.id}/${profile.name}/${direction}: continuation ${JSON.stringify({ before, after: c.position, grounded: c.grounded })}`
        );
      }

// Exact interrupted cursor continuation and freshly budgeted reverse return.
for (const d of descriptors)
  for (const profile of profiles)
    for (const direction of ['up', 'down'] as const) {
      const c = controller(f.physics.staticWorld, d, direction, profile);
      const motor = new LadderMotor(c, d, direction);
      while (motor.phase !== 'shaft' || motor.cursor.distance < 1.5) {
        assert.equal(motor.advance(1 / 60), 'active');
      }
      const cursor = { ...motor.cursor },
        position = { ...c.position };
      motor.cancel();
      restored(c);
      const clone = controller(f.physics.staticWorld, d, direction, profile);
      clone.setPosition(position.x, position.y, position.z); // detached oracle starts at exact cursor
      const resumed = new LadderMotor(clone, d, direction, cursor);
      while (resumed.status === 'active') resumed.advance(1 / 60);
      assert.equal(resumed.status, 'complete');
      restored(clone);
      assert.deepEqual(c.position, position);
      const reverse = reverseCursor(d, cursor);
      const returning = new LadderMotor(c, d, direction === 'up' ? 'down' : 'up', reverse);
      while (returning.status === 'active') returning.advance(1 / 60);
      assert.equal(returning.status, 'complete');
      restored(c);
      interruptions.push({
        id: d.id,
        profile: profile.name,
        direction,
        cursor,
        foot: position,
        resumed: resumed.status,
        returned: returning.status,
        resumedFoot: { ...clone.position },
        returnedFoot: { ...c.position },
      });
    }

// Exact phase boundaries differ from the existing inside-shaft interrupts.
for (const descriptor of descriptors)
  for (const profile of profiles)
    for (const direction of ['up', 'down'] as const) {
      for (const segment of [0, 1, 2])
        for (const mode of segment === 2 ? ['resume'] : ['resume', 'reverse']) {
          const c = controller(f.physics.staticWorld, descriptor, direction, profile);
          let nativeMoves = 0;
          const nativeMove = c.move.bind(c);
          c.move = (...args): number => {
            nativeMoves++;
            assert.ok(args.every(Number.isFinite));
            return nativeMove(...args);
          };
          c.setPosition =
            c.teleport =
            c.setHeight =
              (): never => {
                throw new Error('boundary relocation/resize forbidden');
              };
          const original = new LadderMotor(c, descriptor, direction);
          for (
            let calls = 0;
            original.status === 'active' && (segment === 2 || original.cursor.segment <= segment);
            calls++
          ) {
            assert.ok(calls < 1000);
            original.advance(1 / 60);
          }
          assert.equal(original.status, segment === 2 ? 'complete' : 'active');
          const foot = { ...c.position },
            spent = original.cursor.moves;
          original.cancel();
          restored(c);
          const selectedDirection =
            mode === 'resume' ? direction : direction === 'up' ? 'down' : 'up';
          const selectedSegment = mode === 'resume' ? segment : 1 - segment;
          const cursor = {
            segment: selectedSegment,
            distance: segmentSpan(descriptor, selectedDirection, selectedSegment),
            pendingTime: 0,
            moves: mode === 'resume' ? spent : 0,
          };
          const m = new LadderMotor(c, descriptor, selectedDirection, cursor);
          assert.equal(m.status, 'active');
          const paused = JSON.stringify([m.cursor, c.position]);
          m.advance(0);
          assert.equal(JSON.stringify([m.cursor, c.position]), paused);
          const before = nativeMoves;
          m.advance(1 / 120); // Normalize without spending even a half-quantum.
          assert.equal(nativeMoves, before);
          assert.deepEqual(c.position, foot);
          assert.equal(m.cursor.moves, cursor.moves);
          assert.equal(m.cursor.pendingTime, 1 / 120);
          assert.equal(m.status, selectedSegment === 2 ? 'complete' : 'active');
          if (selectedSegment !== 2) {
            assert.equal(m.cursor.segment, selectedSegment + 1);
            assert.equal(m.cursor.distance, 0);
          }
          const normalized = { cursor: { ...m.cursor }, foot: { ...c.position }, status: m.status };
          for (let calls = 0; m.status === 'active'; calls++) {
            assert.ok(calls < 1000);
            const previousMoves = nativeMoves;
            m.advance(0.25);
            assert.ok(nativeMoves - previousMoves <= LADDER.maxSubsteps);
          }
          assert.equal(m.status, 'complete');
          restored(c);
          assert.equal(c.grounded, true);
          assert.equal(
            m.cursor.moves,
            cursor.moves + nativeMoves - before,
            'spent budget must survive normalization'
          );
          const target = directedPoints(descriptor, selectedDirection)[3];
          assert.ok(
            Math.hypot(c.position.x - target.x, c.position.y - target.y, c.position.z - target.z) <
              1e-6
          );
          boundaries.push({
            id: descriptor.id,
            profile: profile.name,
            direction,
            segment,
            mode,
            cursor,
            foot,
            normalized,
            finalCursor: { ...m.cursor },
            finalFoot: { ...c.position },
            nativeMoves: nativeMoves - before,
          });
        }
    }

const volume: WorldLadder = {
  kind: 'ladder',
  x: 0,
  z: 0,
  y0: 0,
  y1: 3,
  radius: 0.42,
  nx: 1,
  nz: 0,
};
// The offline bake rejects invalid authored ladder geometry.
for (const change of [{ nx: 2 }, { y1: 0 }, { radius: -1 }]) {
  assert.throws((): unknown => checkedLadderDescriptors([{ ...volume, ...change }]));
}
const d = checkedLadderDescriptors([volume])[0];
function box(
  scene: Scene,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  depth: number
): Mesh<BoxGeometry, MeshBasicMaterial> {
  const mesh = new Mesh(new BoxGeometry(w, h, depth), new MeshBasicMaterial());
  mesh.position.set(x, y, z);
  scene.add(mesh);
  return mesh;
}
function fixture(extra?: (scene: Scene) => void): {
  physics: ReturnType<typeof physicsFor>;
  c: CharacterController;
} {
  const scene = new Scene();
  box(scene, 0, -0.2, 0, 8, 0.4, 8);
  box(scene, 2.75, 2.8, 0, 4.5, 0.4, 8);
  extra?.(scene);
  const physics = physicsFor(scene),
    c = controller(physics.staticWorld, d, 'up', profiles[0]);
  return { physics, c };
}
for (const direction of ['up', 'down'] as const) {
  const { physics } = fixture(),
    target = directedPoints(d, direction)[3];
  const supportY = direction === 'up' ? 2.8 : -0.2;
  const support = physics.staticWorld.objects.find(
    (o): boolean => o?.mesh?.position.y === supportY
  );
  assert(support);
  physics.removeStatic(support.id);
  physics.rebuildStatic();
  const c = new CharacterController(physics.staticWorld, {
    radius: profiles[0].radius,
    height: profiles[0].height,
    position: target,
    stepHeight: INFANTRY.stepHeight,
    snapDistance: 0.32,
  });
  const m = new LadderMotor(c, d, direction, {
    segment: 2,
    distance: segmentSpan(d, direction, 2),
    moves: 1,
    pendingTime: 0,
  });
  let moves = 0;
  const nativeMove = c.move.bind(c);
  c.move = (...args): number => {
    moves++;
    return nativeMove(...args);
  };
  assert.equal(m.status, 'active');
  m.advance(1 / 120);
  assert.equal(m.status, 'failed');
  assert.equal(m.failure, 'support');
  assert.equal(moves, 0);
  assert.deepEqual(c.position, target);
  restored(c);
}
{
  const { c } = fixture((scene): Mesh<BoxGeometry, MeshBasicMaterial> =>
    box(scene, 0.605, 1, 0, 0.2, 2, 2)
  );
  const before = { ...c.position },
    m = new LadderMotor(c, d, 'up');
  assert.equal(m.failure, 'overlap');
  assert.deepEqual(c.position, before);
  restored(c);
}
{
  const { c } = fixture((scene): Mesh<BoxGeometry, MeshBasicMaterial> =>
    box(scene, 0, 2.2, 0, 0.3, 0.15, 2)
  );
  const m = new LadderMotor(c, d, 'up');
  for (let i = 0; i < 200 && m.status === 'active'; i++) m.advance(1 / 60);
  assert.equal(m.status, 'failed');
  assert.equal(m.failure, 'trajectory');
  restored(c);
}
for (const reason of ['support', 'trajectory', 'entry', 'revision', 'initial-support'] as const) {
  const { physics, c } = fixture();
  if (reason === 'initial-support') {
    const floor = physics.staticWorld.objects.find((o): boolean => o?.mesh?.position.y === -0.2);
    assert(floor);
    physics.removeStatic(floor.id);
    physics.rebuildStatic();
  }
  if (reason === 'support') {
    // Supported entry but missing upper platform: no projected-roof success.
    const top = physics.staticWorld.objects.find((o): boolean => o?.mesh?.position.y === 2.8);
    assert(top);
    physics.removeStatic(top.id);
    physics.rebuildStatic();
  }
  if (reason === 'entry') c.position.x += 0.01;
  const m = new LadderMotor(c, d, 'up');
  if (reason === 'trajectory') c.position.z += 0.01;
  if (reason === 'revision') physics.rebuildStatic();
  for (let i = 0; i < 300 && m.status === 'active'; i++) m.advance(1 / 60);
  const expected =
    reason === 'initial-support' ? 'support' : reason === 'revision' ? 'controller' : reason;
  assert.equal(m.status, 'failed');
  assert.equal(m.failure, expected);
  restored(c);
}
console.log(
  `ok  ladder native BVH: ${results.length} complete six-ladder/profile/direction/frame proofs; ${interruptions.length} exact cursor continuations/returns; ${boundaries.length} boundary proofs`
);
