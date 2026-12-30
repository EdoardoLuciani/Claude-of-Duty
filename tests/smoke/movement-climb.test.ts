import { test } from 'bun:test';
import assert from 'node:assert/strict';

import * as THREE from 'three';

import type { WorldLadder } from '../../src/core/model-metadata.ts';
import { StaticWorld } from '../../src/physics/bvh.ts';
import { CharacterController } from '../../src/physics/character.ts';
import type { PhysicsSystem } from '../../src/physics/index.ts';
import { LEDGE_NONE } from '../../src/player/mantle.ts';
import { Movement } from '../../src/player/movement.ts';
import { MOVE } from '../../src/player/tuning.ts';
import type { WorldSystem } from '../../src/world/index.ts';
import { WorldQueries } from '../../src/world/queries.ts';
import { readWorldManifest } from '../../tools/lib/model-metadata-parse.ts';
import { createTestContext } from '../lib/context.ts';
import { fixture as partialFixture } from '../lib/fixture.ts';
import { physicsFor } from '../lib/nav240/fixtures.ts';
import { boxMesh } from '../lib/static-world.ts';

const manifest = readWorldManifest(
  new URL('../../public/models/world/level.json', import.meta.url)
);
const found = manifest.volumes?.find((volume): boolean => volume.kind === 'ladder');
assert.ok(found && found.nx !== 1 && found.nz !== 0, 'exercise an authored non-+X ladder');
assert.ok(typeof found.nx === 'number' && typeof found.nz === 'number');
const authored = { ...found, nx: found.nx, nz: found.nz };
type LadderLookup = Pick<WorldQueries, 'ladderAt'>;
interface ClimbFixture {
  movement: Movement;
  character: CharacterController;
  placements(): number;
}
function fixture(
  ladder: WorldLadder | null,
  world: LadderLookup = new WorldQueries({ ...manifest, volumes: ladder ? [ladder] : [] })
): ClimbFixture {
  const providers = {
    world: partialFixture<WorldSystem>({
      ladderAt: (...at): WorldLadder | null => world.ladderAt(...at),
    }),
  };
  const ctx = createTestContext({ providers });
  const movement = new Movement(ctx);
  movement.position.set(authored.x, authored.y0, authored.z);
  let placements = 0;
  const character = new CharacterController(new StaticWorld(), { height: 1.8, stepHeight: 0.3 });
  character.setPosition = (): void => {
    placements++;
  };
  movement.character = character;
  return { movement, character, placements: (): number => placements };
}
function snapshot(f: ClimbFixture): object {
  const m = f.movement;
  return {
    climb: { ...m.climbMotion },
    position: m.position.toArray(),
    velocity: m.velocity.toArray(),
    state: m.state,
    grounded: m.grounded,
    stance: m.stance,
    stanceWant: m.stanceWant,
    sprinting: m.sprinting,
    sliding: m.sliding,
    jumpBuffer: m._jumpBuffer,
    height: f.character.height,
    stepHeight: f.character.stepHeight,
    placements: f.placements(),
  };
}
for (const ladder of [authored, { ...authored, nx: 0, nz: -1 }])
  test(`ladder exits follow the normal (${ladder.nx}, ${ladder.nz})`, (): void => {
    for (const exit of ['jump', 'top', 'bottom']) {
      const f = fixture(ladder),
        m = f.movement;
      const y =
        exit === 'top' ? ladder.y1 : exit === 'bottom' ? ladder.y0 : (ladder.y0 + ladder.y1) / 2;
      m.position.y = y;
      assert.equal(m._tryClimb(1), true);
      assert.deepEqual(
        [m.climbMotion.nx, m.climbMotion.nz],
        [ladder.nx, ladder.nz],
        'catching retains authored exit normal'
      );
      let leave: Parameters<Movement['_leaveClimb']> | undefined;
      m._leaveClimb = (...args): void => {
        leave = args;
      };
      const moveY = exit === 'top' ? 1 : exit === 'bottom' ? -1 : 0;
      m._stepClimb(1 / 120, { ...m.cmd, jump: exit === 'jump', y: moveY });
      const distance =
        exit === 'jump'
          ? MOVE.climb.jumpOff
          : exit === 'top'
            ? MOVE.climb.dismount
            : MOVE.climb.footStep;
      assert.deepEqual(
        leave,
        [
          ladder.x + ladder.nx * distance,
          y,
          ladder.z + ladder.nz * distance,
          exit === 'jump' ? ladder.nx * MOVE.climb.jumpOffSpeed : 0,
          exit === 'jump' ? MOVE.climb.jumpOffRise : 0,
          exit === 'jump' ? ladder.nz * MOVE.climb.jumpOffSpeed : 0,
        ],
        `${exit}: position and velocity follow that ladder's normal`
      );
    }
  });
// A later catch must replace the previous ladder's direction, not retain it.
test('a later catch replaces the ladder direction', (): void => {
  let current = authored;
  const { movement: m } = fixture(null, { ladderAt: (): typeof current => current });
  assert.equal(m._tryClimb(1), true);
  m.climbMotion.active = false;
  current = { ...authored, nx: 0, nz: -1 };
  assert.equal(m._tryClimb(1), true);
  assert.deepEqual([m.climbMotion.nx, m.climbMotion.nz], [0, -1]);
});
test('no ladder in reach leaves the state unchanged', (): void => {
  const f = fixture(null, { ladderAt: (): null => null }),
    before = snapshot(f);
  assert.equal(f.movement._tryClimb(1), false, 'no ladder in reach');
  assert.deepEqual(snapshot(f), before);
});
test('the ladder lookup returns the authored volume', (): void => {
  assert.equal(
    new WorldQueries(manifest).ladderAt(authored.x, authored.y0, authored.z),
    found,
    'typed lookup borrows the validated ladder without hot-path allocations'
  );
});

// A window a crouched body fits is climbed however it is met: square or at an angle, off centre,
// over a plinth, onto a floor behind it or, above a long drop, onto its own sill.
test('a window is climbed at any angle, offset and drop', (): void => {
  const sill = 0.95;
  const head = 2.43;
  const half = 0.6;
  const window = (beyond: number, plinth: boolean): PhysicsSystem => {
    const scene = new THREE.Scene();
    scene.add(boxMesh(-3, -0.1, 0, 6, 0.2, 8)); // the floor inside, up to the wall at x 0
    scene.add(boxMesh(3.34, beyond - 0.1, 0, 6, 0.2, 8));
    scene.add(boxMesh(0.17, (sill - 4) / 2, 0, 0.34, sill + 4, 8));
    scene.add(boxMesh(0.17, (head + 4) / 2, 0, 0.34, 4 - head, 8));
    for (const side of [-1, 1]) scene.add(boxMesh(0.17, 1.7, side * (half + 1.7), 0.34, 1.6, 3.4));
    scene.add(boxMesh(0.42, sill - 0.05, 0, 0.16, 0.1, 1.5)); // the proud outer sill
    scene.add(boxMesh(0.21, sill + 0.03, 0, 0.08, 0.06, 2 * half)); // the frame on it
    // An open shutter, whose top is in reach of the sill but only through the lintel.
    scene.add(boxMesh(0.72, (sill + head) / 2, half + 0.05, 0.6, head - sill, 0.05));
    if (plinth) scene.add(boxMesh(-0.05, 0.25, 0, 0.1, 0.5, 8));
    return physicsFor(scene);
  };
  for (const beyond of [0, -3.3])
    for (const plinth of [false, true]) {
      const physics = window(beyond, plinth);
      for (const angle of [-25, 0, 25])
        for (const z of [-0.3, 0, 0.3]) {
          const m = fixture(null, { ladderAt: (): null => null }).movement;
          m.init(physics, new THREE.Vector3(-1, 0.02, z));
          m.yaw = -Math.PI / 2 + THREE.MathUtils.degToRad(angle);
          Object.assign(m.cmd, { y: 1, jumpHeld: true });
          const label = `drop ${beyond}, plinth ${plinth}, ${angle} degrees, ${z} m off centre`;
          for (let i = 0; i < 90 && !m.mantleEvent; i++) m.step(1 / 60);
          assert.ok(m.mantleEvent, `${label}: no climb`);
          m.cmd.jumpHeld = false;
          while (m.mantleMotion.active) m.step(1 / 60);
          if (beyond < 0) {
            assert.ok(m.position.y > sill, `${label}: not on the sill`);
            assert.equal(m.stance, 'crouch', label);
            m.character.teleport(0.4, sill + 0.07, 0); // at its outer edge
            const up = m.probe.probe(m.character, Math.SQRT1_2, Math.SQRT1_2, true);
            assert.equal(up, LEDGE_NONE, `${label}: climbs the shutter through the lintel`);
          }
          m.yaw = -Math.PI / 2;
          for (let i = 0; i < 90; i++) m.step(1 / 60);
          assert.ok(m.position.x > 0.8, `${label}: never got out`);
          assert.equal(m.stance, 'stand', `${label}: still crouched outside`);
        }
    }
});
