import { test } from 'bun:test';
import assert from 'node:assert/strict';

import type { WorldLadder } from '../../src/core/model-metadata.ts';
import { StaticWorld } from '../../src/physics/bvh.ts';
import { CharacterController } from '../../src/physics/character.ts';
import { Movement } from '../../src/player/movement.ts';
import { MOVE } from '../../src/player/tuning.ts';
import type { WorldSystem } from '../../src/world/index.ts';
import { WorldQueries } from '../../src/world/queries.ts';
import { readWorldManifest } from '../../tools/lib/model-metadata-parse.ts';
import { createTestContext } from '../lib/context.ts';
import { fixture as partialFixture } from '../lib/fixture.ts';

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
