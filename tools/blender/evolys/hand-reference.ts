#!/usr/bin/env bun
// Offline input for Blender controls. Runtime uses these exact fitted poses.
import { writeFileSync } from 'node:fs';

import { Arm } from '../../../src/weapons/hands.ts';
import {
  basis,
  handPose,
  type GripFrame,
  type Side,
  type HandSideReference,
  type HandContact,
  type GripOptions,
} from '../hand-reference.ts';

const grips: Record<Side, GripFrame> = {
  right: { pos: [0.034, -0.085, 0.132], finger: [0.15, 0.458, -0.871], back: [1, 0.025, 0.043] },
  left: { pos: [-0.089, 0.006, -0.269], finger: [0.98, -0.1, -0.15], back: [-0.14, -0.985, 0.001] },
};
const sides: Partial<Record<Side, HandSideReference>> = {};
const contacts: Partial<Record<'pouch' | 'feed' | 'charging', HandContact>> = {};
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
          thumb: [-0.022, 0.007, 0.038],
          fingers: [
            [0.406, 0.178, 0.664],
            [0, 1.323, 1.301],
            [0.612, 1.449, 1.073],
            [1.058, 1.401, 0.666],
          ],
          spread: [0.43, 0.193, 0.256, 0.043],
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
for (const [name, g, pose, target] of [
  [
    'pouch',
    { pos: [-0.094, -0.195, -0.1], finger: [0.1, 0.98, -0.15], back: [-1, 0, 0] },
    'wrap',
    { thumb: [-0.075, -0.099, -0.115], thumbPole: [0, 0, 1] },
  ],
  [
    'feed',
    { pos: [-0.132, 0.086, -0.13], finger: [0.9, 0, -0.436], back: [0, 1, 0] },
    'pinch',
    { index: [-0.043, 0.058, -0.175], thumb: [-0.047, 0.046, -0.18], thumbPole: [-1, 0, 0] },
  ],
  [
    'charging',
    { pos: [0.123, 0.135, -0.068], finger: [-0.9, 0, -0.436], back: [0, 1, 0] },
    'pinch',
    { index: [0.045, 0.073, -0.075], thumb: [0.049, 0.064, -0.081], thumbPole: [1, 0, 0] },
  ],
] satisfies Array<['pouch' | 'feed' | 'charging', GripFrame, string, GripOptions]>) {
  const arm = new Arm(-1, { scale: 0.97 });
  arm.hand.position.fromArray(g.pos);
  arm.hand.quaternion.copy(basis(g.finger, g.back));
  arm.setPose(pose);
  arm.fitGrip(name, target);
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
