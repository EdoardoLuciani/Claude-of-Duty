#!/usr/bin/env bun
// Offline input for Blender controls. Runtime uses these exact fitted poses.
import { writeFileSync } from 'node:fs';

import { Arm } from '../../../src/weapons/hands.ts';
import {
  basis,
  fitFinger,
  type GripFrame,
  type GripOptions,
  type HandContact,
  handPose,
  type HandSideReference,
  type Side,
  snapshotFingers,
} from '../hand-reference.ts';

const grips: Record<Side, GripFrame> = {
  right: {
    pos: [0.0325, -0.08617, 0.12604],
    finger: [0.15261, 0.45427, -0.8777],
    back: [0.98598, -0.00929, 0.16662],
  },
  left: { pos: [-0.089, 0.006, -0.269], finger: [0.98, -0.1, -0.15], back: [-0.14, -0.985, 0.001] },
};
const sides: Partial<Record<Side, HandSideReference>> = {};
const contacts: Partial<Record<'pouch' | 'feed' | 'cover' | 'charging', HandContact>> = {};
const result = { grips, sides };
for (const side of ['right', 'left'] as const) {
  const g = grips[side];
  const arm = new Arm(side === 'left' ? -1 : 1, { scale: side === 'left' ? 0.97 : 1 });
  arm.hand.position.fromArray(g.pos);
  arm.hand.quaternion.copy(basis(g.finger, g.back));
  arm.setPose(side === 'right' ? 'gripLmg' : 'clamp');
  if (side === 'left')
    arm.fitToCylinder(arm.hand.position, arm.hand.quaternion, [0, 0.046, 0], [0, 0, 1], 0.04, {
      clearance: 0.0015,
      poseName: 'evolys',
    });
  arm.fitGrip(
    'evolys',
    side === 'right'
      ? {
          // Seat the index pad inside the guard and wrap the other fingers
          // around the grip rather than splaying them through the guard.
          thumb: [-0.01269, -0.00319, 0.05648],
          fingers: [
            [0.3987, 0.389, 0.3988],
            [0.0445, 1.2872, 1.4023],
            [0.7736, 1.5084, 1.0921],
            [1.2994, 1.3987, 0.5555],
          ],
          spread: [0.3724, 0.195, 0.2537, 0.0071],
        }
      : {
          thumb: [-0.028, 0.083, -0.295],
          thumbPole: [0, 0, -1],
          // Actual glove pads seated on the molded cover; MCP joints retain the wrap.
          fingers: [
            [0.43958333333333344, 1.2572669717467817, 0.653756570215048],
            [0.58125, 1.2292782105865987, 1.4092133249936407],
            [0.6166666666666667, 1.1931026791286827, 1.2199692257351586],
            [0.6166666666666667, 1.1820840291368757, 0.36712387667080193],
          ],
        }
  );
  result.sides[side] = {
    quaternion: arm.hand.quaternion.toArray(),
    grip: structuredClone(handPose(arm, 'evolys')),
  };
}
for (const [name, side, g, pose, target, pads] of [
  [
    // Cupped under the pouch from outboard, as the hand holds the handguard.
    'pouch',
    'left',
    { pos: [-0.108, -0.13, -0.104], finger: [0.99, 0.08, 0], back: [0.08, -0.99, 0] },
    'open',
    { thumb: [-0.086, -0.072, -0.128], thumbPole: [0, 0, -1] },
    [
      [0.06, -0.1045, -0.137],
      [0.068, -0.1045, -0.115],
      [0.062, -0.1045, -0.093],
      [0.045, -0.1045, -0.071],
    ],
  ],
  [
    'feed',
    'left',
    { pos: [-0.132, 0.086, -0.0675], finger: [0.9, 0, -0.436], back: [0, 1, 0] },
    'pinch',
    { index: [-0.043, 0.058, -0.1125], thumb: [-0.047, 0.046, -0.1175], thumbPole: [-1, 0, 0] },
    [],
  ],
  [
    // Finger pads flat on the closed cover's outer face.
    'cover',
    'left',
    { pos: [-0.15, 0.08, 0.01], finger: [0.55, 0.08, -0.83], back: [-0.83, 0.05, -0.55] },
    'open',
    { thumb: [-0.075, 0.125, -0.055], thumbPole: [0, 1, 0] },
    [
      [-0.0485, 0.102, -0.118],
      [-0.0485, 0.09, -0.126],
      [-0.0485, 0.078, -0.118],
      [-0.0485, 0.068, -0.1],
    ],
  ],
  [
    // Two fingers hooked over the knob from outboard, clear of the optics.
    'charging',
    'right',
    { pos: [0.088, 0.082, -0.04], finger: [-0.1, 0.32, -0.94], back: [0.3, 0.9, 0.25] },
    'pinch',
    { thumb: [0.05, 0.075, -0.155], thumbPole: [0, -1, 0] },
    [
      [0.041, 0.083, -0.1815],
      [0.058, 0.083, -0.1815],
    ],
  ],
] satisfies Array<
  [
    'pouch' | 'feed' | 'cover' | 'charging',
    Side,
    GripFrame,
    string,
    GripOptions,
    GripFrame['pos'][],
  ]
>) {
  const arm = new Arm(side === 'left' ? -1 : 1, { scale: side === 'left' ? 0.97 : 1 });
  arm.hand.position.fromArray(g.pos);
  arm.hand.quaternion.copy(basis(g.finger, g.back));
  arm.setPose(pose);
  pads.forEach((pad, i): void => fitFinger(arm, i, pad, `EVOLYS ${name}`));
  arm.fitGrip(
    name,
    pads.length
      ? {
          ...target,
          fingers: snapshotFingers(arm).fingers,
          spread: snapshotFingers(arm).fingerSpread,
        }
      : target
  );
  contacts[name] = {
    pos: g.pos,
    quaternion: arm.hand.quaternion.toArray(),
    pose: handPose(arm, name),
  };
}
writeFileSync(
  new URL('../../../src/weapons/authored/fn-evolys-762/hand-reference.json', import.meta.url),
  JSON.stringify({ ...result, ...contacts }, null, 2) + '\n'
);
console.log('EVOLYS hand reference written; rebuild Blender actions after edits.');
