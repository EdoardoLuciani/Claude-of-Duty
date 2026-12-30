#!/usr/bin/env bun
// Offline contact authoring seed. Blender owns the resulting action curves;
// this does not run in the game or modify the shared arm asset.
import { writeFileSync } from 'node:fs';

import { Arm } from '../../../src/weapons/hands.ts';
import {
  basis,
  fitGrip,
  fitToCylinder,
  type GripFrame,
  type HandPose,
  handPose,
  type Side,
} from '../hand-reference.ts';

const grips: Record<Side, GripFrame> = {
  right: {
    pos: [0.01135, -0.04614, 0.10615],
    finger: [0.2077, 0.207, -0.9561],
    back: [0.9733, 0.0544, 0.2232],
  },
  left: {
    pos: [-0.06817, -0.01281, 0.06782],
    finger: [0.2883, -0.3006, -0.9091],
    back: [-0.9549, -0.0197, -0.2963],
  },
};
// Thumbs-forward hold solved on the skinned glove: the web sits under the tang, the support
// fingers stack on the firing hand below the guard, and both thumbs clear the slide's travel.
const rightGrip = {
  fingers: [
    [-0.119, 1.3912, 0.2345],
    [0.3076, 1.5982, 0.7927],
    [0.6359, 1.8427, 0.3597],
    [0.8736, 1.62, 0.0044],
  ],
  thumb: [0.3036, 0.6165],
  thumbBase: [-0.893, -0.1942, -1.7335],
  fingerSpread: [0.3391, 0.5114, 0.453, 0.3963],
} satisfies HandPose;
const leftGrip = {
  fingers: [
    [0.3101, 1.0415, 0.5118],
    [0.2945, 1.2704, 0.5906],
    [0.4666, 1.1335, 0.7884],
    [0.609, 1.0051, 0.6231],
  ],
  thumb: [0.0912, 0.1479],
  thumbBase: [-0.0242, -0.4757, -1.525],
  fingerSpread: [0.1596, 0.0935, 0.0651, 0.016],
} satisfies HandPose;
const sides = {
  right: {
    quaternion: basis(grips.right.finger, grips.right.back).toArray(),
    grip: rightGrip,
    // Trigger finger laid along the frame above the guard.
    indexed: {
      ...rightGrip,
      fingers: [[-0.341, 0.832, 0.585], ...rightGrip.fingers.slice(1)],
      fingerSpread: [0.099, ...rightGrip.fingerSpread.slice(1)],
    },
    // Trigger finger lifted off the blade, still curled, on its way to and from `indexed`.
    curled: { ...rightGrip, fingers: [[-0.6, 1.3912, 0.2345], ...rightGrip.fingers.slice(1)] },
  },
  left: {
    quaternion: basis(grips.left.finger, grips.left.back).toArray(),
    grip: leftGrip,
    // Support thumb lifted onto the slide catch.
    release: { ...leftGrip, thumb: [-0.082, 1.2], thumbBase: [-0.2423, -0.6131, -1.9751] },
  },
};
// Retained/fresh magazine contact in the magazine's local frame. Blender
// keys this contact against the magazine trajectory, not a free-floating path.
const support = new Arm(-1, { scale: 0.97 });
const magGrip: GripFrame = {
  pos: [-0.032, -0.146, 0.035],
  finger: [0.08, 0.96, -0.26],
  back: [-1, 0, 0],
};
support.hand.position.fromArray(magGrip.pos);
support.hand.quaternion.copy(basis(magGrip.finger, magGrip.back));
support.setPose('wrap');
fitToCylinder(
  support,
  support.hand.position,
  support.hand.quaternion,
  [0, -0.04, 0.014],
  [0, 1, -0.22],
  0.016,
  { clearance: 0.0015, poseName: 'magazine' }
);
fitGrip(support, 'magazine', { thumb: [0.012, -0.065, 0.025], thumbPole: [0, 0, 1] });
const magazine = {
  pos: magGrip.pos,
  quaternion: support.hand.quaternion.toArray(),
  pose: handPose(support, 'magazine'),
};
writeFileSync(
  new URL('../../../src/weapons/authored/p320-full-size/hand-reference.json', import.meta.url),
  JSON.stringify({ grips, sides, magazine }, null, 2) + '\n'
);
console.log('P320 contact seed written; rebuild Blender actions after changing this file.');
