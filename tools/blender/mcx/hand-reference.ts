#!/usr/bin/env bun
// Explicit offline calibration for Blender-authored wrists/fingers, not a build stage.
import { HAND_POSES } from '../../../src/weapons/hand-poses.ts';
import {
  armAt,
  fitGrip,
  fitToCylinder,
  type GripFrame,
  type GripOptions,
  handPose,
  type HandSideReference,
  type Side,
  writeReference,
} from '../hand-reference.ts';

const grips: Record<Side, GripFrame> = {
  right: { pos: [0.0351, -0.012, 0.083], finger: [0.15, 0.35, -0.92], back: [1, 0.03, 0.04] },
  left: { pos: [-0.073, 0.034, -0.243], finger: [0.7, -0.1, -0.71], back: [-0.14, -0.985, 0.001] },
};
const sides: Partial<Record<Side, HandSideReference>> = {};
for (const side of ['right', 'left'] as const) {
  // Fit the curl at the bare handguard; the authored wrist sits lower to clear the rail.
  const arm = armAt(
    side,
    side === 'left' ? { ...grips.left, pos: [-0.073, 0.048, -0.243] } : grips.right
  );
  arm.setPose(side === 'right' ? 'gripRifle' : 'clamp');
  if (side === 'left') {
    fitToCylinder(arm, 'clamp', [0, 0.078, 0], [0, 0, 1], 0.026, 0.001);
  }
  // Thumb centres sit one glove radius off the surface; the trigger contact is the palmar pad.
  const options: GripOptions =
    side === 'right'
      ? { thumb: [-0.024, 0.04, 0.022], index: [0, 0.019, -0.066], spread: [0, 0.6, 0.62, 0.64] }
      : { thumb: [-0.022, 0.104, -0.302], thumbPole: [-0.5, 0.42, -0.76] };
  fitGrip(arm, 'mcx', options);
  sides[side] = {
    quaternion: arm.hand.quaternion.toArray(),
    grip: structuredClone(handPose(arm, 'mcx')),
  };
}
writeReference('mcx-virtus', { grips, sides, pinch: HAND_POSES.pinch, open: HAND_POSES.open });
