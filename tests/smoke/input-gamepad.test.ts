import { test } from 'bun:test';

import { createTestContext, createTestInput } from '../lib/context.ts';
import { flatWorld, initializePlayer } from '../lib/player-fixture.ts';
// Disabled native input must not leak held or stale axes into actual Player consumers.
import assert from 'node:assert/strict';

test('disabled gamepad input leaks no stick axes', (): void => {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let polls = 0;
  const pads = [{ axes: [1, -1, 1, -1] }];
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      getGamepads(): typeof pads {
        polls++;
        return pads;
      },
    },
  });
  try {
    const input = createTestInput();
    const ctx = createTestContext({ input, providers: { world: flatWorld() } });
    ctx.time.dt = 1 / 60;
    const player = initializePlayer(ctx);
    const movement = player.movement;
    const neutral = { moveX: 0, moveY: 0, lookX: 0, lookY: 0 };
    const held = { moveX: 1, moveY: -1, lookX: 1, lookY: -1 };
    function frame(enabled: boolean): void {
      input.enabled = enabled;
      ctx.time.frame++;
      ctx.time.elapsed += ctx.time.dt;
      input.beginFrame();
      // Actual Player fixed phase consumes look and latches commands; no physics
      // character is needed to test the input contract, so motor stepping is inert.
      player.fixedUpdate(1 / 120, ctx);
      const yaw = movement.yaw,
        pitch = movement.pitch;
      player.fixedUpdate(1 / 120, ctx);
      assert.equal(movement.yaw, yaw, 'look is consumed once per frame');
      assert.equal(movement.pitch, pitch);
      input.endFrame();
    }
    function assertNeutral(yaw: number, pitch: number, expectedPolls: number): void {
      assert.equal(polls, expectedPolls, 'native polling respects the enabled state');
      assert.deepEqual(input.stick, neutral, 'all four axes, including stale values, are cleared');
      assert.equal(movement.cmd.x, 0);
      assert.equal(movement.cmd.y, 0);
      assert.equal(movement.cmd.sprintHeld, false);
      assert.equal(movement.yaw, yaw);
      assert.equal(movement.pitch, pitch);
      assert(movement.yawRate === 0);
    }
    input.stick = { ...held }; // stale values must also clear on first disabled frame
    frame(false);
    assertNeutral(0, 0, 0);
    frame(false);
    assertNeutral(0, 0, 0);
    frame(true);
    assert.equal(polls, 1);
    assert.deepEqual(input.stick, held);
    assert.equal(movement.cmd.x, 1 / Math.sqrt(2));
    assert.equal(movement.cmd.y, 1 / Math.sqrt(2));
    assert.equal(movement.cmd.sprintHeld, true);
    assert.equal(movement.yaw, -3.1 / 60);
    assert.equal(movement.pitch, 3.1 / 60);
    const yaw = movement.yaw,
      pitch = movement.pitch;
    frame(false); // pad is still held and the previous frame's axes are nonzero
    assertNeutral(yaw, pitch, 1);
    frame(false);
    assertNeutral(yaw, pitch, 1);
    frame(true);
    assert.equal(polls, 2, 'native controls resume on re-enable');
    assert.deepEqual(input.stick, held);
    assert(movement.yaw < yaw && movement.pitch > pitch);
    pads.length = 0;
    const disconnectedYaw = movement.yaw,
      disconnectedPitch = movement.pitch;
    frame(true);
    assertNeutral(disconnectedYaw, disconnectedPitch, 3);
  } finally {
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
    else Reflect.deleteProperty(globalThis, 'navigator');
  }
});
