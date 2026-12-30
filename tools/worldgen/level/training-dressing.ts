import * as THREE from 'three';

import type { PALETTE } from '../../../src/world/palette.ts';
import type { Assembler } from '../builder.ts';
import { awning, BOX_THIN, worldOf } from '../kit.ts';
import { trs } from '../util.ts';
import { BAY_SHIFT, TRAINING_STATION } from './training-layout.ts';

type Finish = keyof typeof PALETTE;
type Masks = [number, number, number];
const matrix = new THREE.Matrix4();
const BACKWARD = Math.PI;
/** Wear, grime and occlusion. Worn enamel rusts through, so painted sheet stays nearly clean. */
const WORN: Masks = [0.72, 0.45, 0.16];
const PAINTED: Masks = [0, 0.1, 0.16];

function box(
  A: Assembler,
  key: Finish,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d: number,
  yaw = 0,
  pitch = 0,
  roll = 0,
  masks = WORN
): void {
  A.add(key, BOX_THIN(A), trs(matrix, x, y, z, yaw, w, h, d, pitch, roll), { masks });
}

function equipmentShed(A: Assembler): void {
  const x = -15.65;
  const z = 13.83;
  const pitch = 0.128;
  const roofY = 2.82;
  const roofAt = (depth: number): number => roofY - (depth - z) * Math.tan(pitch);
  const front = 12.36;
  const back = 15.26;
  const roofWidth = 8.64;
  const roofDepth = 3.46;
  box(A, 'metal_green', x, roofY, z, roofWidth, 0.055, roofDepth, 0, pitch, 0, PAINTED);
  for (let i = 0; i <= 24; i++)
    box(
      A,
      'metal_green',
      x + (i - 12) * 0.356,
      roofY + 0.035,
      z,
      0.021,
      0.025,
      roofDepth,
      0,
      pitch,
      0,
      PAINTED
    );
  for (const eave of [front, back])
    box(A, 'wood_prop_dark', x, roofAt(eave) - 0.12, eave, 8.26, 0.21, 0.16);
  for (const dx of [-4.02, 0, 4.02]) {
    box(A, 'wood_prop_dark', x + dx, roofY - 0.095, z, 0.12, 0.14, 3.24, 0, pitch);
    for (const eave of [front, back]) {
      const top = roofAt(eave) - 0.105;
      box(A, 'wood_prop', x + dx, (top + 0.115) / 2, eave, 0.168, top - 0.115, 0.168);
      box(A, 'concrete_prop', x + dx, 0.058, eave, 0.285, 0.116, 0.285);
      box(A, 'metal_dark', x + dx, 0.153, eave, 0.187, 0.077, 0.187);
    }
    // Short timber knees leave the front entirely open below the header.
    for (const side of dx === 0 ? [-1, 1] : [-Math.sign(dx)]) {
      const kneeY = roofAt(front) - 0.448;
      box(A, 'wood_prop', x + dx + side * 0.235, kneeY, front, 0.68, 0.1, 0.115, 0, 0, side * 0.62);
    }
  }
  box(A, 'metal_green', x, roofAt(12.13) - 0.071, 12.13, roofWidth, 0.16, 0.056, 0, 0, 0, PAINTED);
  // Board-and-batten back and short returns leave the front bays legible in shadow.
  box(A, 'wood_prop', x, 1.29, 15.355, 8.18, 2.51, 0.079);
  for (let i = 0; i <= 27; i++)
    box(A, 'wood_prop_dark', x + (i - 13.5) * 0.292, 1.3, 15.29, 0.042, 2.52, 0.049);
  for (const dx of [-4.075, 4.075]) {
    box(A, 'wood_prop', x + dx, 1.22, 14.47, 0.09, 2.34, 1.69);
    box(A, 'wood_prop_dark', x + dx, 2.399, 14.47, 0.135, 0.055, 1.73);
  }
  const benchX = -17.54;
  const benchZ = 14.69;
  A.put('training_bench', benchX, 0, benchZ, BACKWARD);
  A.putS('box_card_b', benchX + 0.72, 0.278, benchZ, 0.16, 1, 0.9, 0.9);
  A.putS('bucket', benchX - 0.66, 0.28, benchZ, 0, 0.8, 0.8, 0.8);
  for (const shelf of [-14.52, -12.67]) {
    A.putS('shelf', shelf, 0, 14.91, BACKWARD, 1.43, 1, 1.34);
    for (const [offset, y] of [
      [-0.36, 0.237],
      [0.28, 0.736],
      [-0.22, 1.237],
    ])
      A.put('training_tote', shelf + offset, y, 14.89, BACKWARD, 0.8);
  }
}

function supplyLanding(A: Assembler): void {
  // Palletized returns and spare cord: one tidy load, not isolated cover props.
  const frame = new THREE.Matrix4();
  for (const { x, z, yaw, stacks } of [
    { x: 13.04 + BAY_SHIFT, z: 14.61, yaw: -0.12, stacks: [2, 1] },
    { x: 14.31 + BAY_SHIFT, z: 14.72, yaw: 0.04, stacks: [2, 2] },
  ]) {
    A.putS('pallet', x, 0.017, z, yaw, 1, 1, 1);
    trs(frame, x, 0, z, yaw);
    for (const [i, count] of stacks.entries()) {
      const [loadX, , loadZ] = worldOf(frame, (i * 2 - 1) * 0.285, 0, 0);
      for (let row = 0; row < count; row++)
        A.put('training_tote', loadX, 0.114 + row * 0.288, loadZ, BACKWARD + yaw);
    }
  }
  A.putS('pallet', 15.68 + BAY_SHIFT, 0.017, 14.72, 0.09, 1, 1, 1);
  A.putS('crate_c', 15.68 + BAY_SHIFT, 0.114, 14.72, 0.09, 1, 1, 1);
  const reels = [
    [17.48 + BAY_SHIFT, 14.12, 1, 0.24],
    [18.71 + BAY_SHIFT, 14.5, 0.76, -0.4],
    [19.73 + BAY_SHIFT, 13.66, 0.61, 0.87],
  ];
  for (const [x, z, scale, yaw] of reels) A.put('training_reel', x, 0, z, yaw, scale);
}

function markerPocket(A: Assembler, x: number, z: number, side: -1 | 1): void {
  A.put('training_flag_stand', x, 0, z);
  const yaw = side < 0 ? 0.36 : BACKWARD - 0.36;
  const frame = trs(matrix, x, 0, z, yaw);
  A.put(
    side < 0 ? 'training_yard_flag' : 'training_bay_flag',
    ...worldOf(frame, 0.318, 1.455, 0),
    yaw
  );
  for (const [dx, dz] of [
    [0.12, 1.02],
    [-0.22, -0.93],
    [0.4, -1.77],
  ]) {
    A.put('training_cone', x + dx, 0, z + dz);
  }
}

export function dressTraining(A: Assembler): void {
  const { x: counterX, z: counterZ } = TRAINING_STATION;
  // The public side looks toward spawn; the chair sits on the far side of the counter.
  const counterYaw = (105 * Math.PI) / 180;
  A.put('training_counter', counterX, 0, counterZ, counterYaw);
  const counter = trs(new THREE.Matrix4(), counterX, 0, counterZ, counterYaw);
  A.put('chair', ...worldOf(counter, 0.07, 0, -0.72), counterYaw - 0.26);
  equipmentShed(A);
  supplyLanding(A);
  markerPocket(A, -9.05, -1.5, -1);
  markerPocket(A, 9.2 + BAY_SHIFT, -3.2, 1);

  // Trackside tyre course and a shaded water stop, outside the marked routes.
  for (let i = 0; i < 5; i++)
    A.put('tyre', -17.7 - (i % 2) * 0.65, 0, -10.4 - i * 0.74, i * 0.57, 1.16);
  for (const [x, z, yaw, cloth] of [
    [-21.26, -5.2, -Math.PI / 2, 'fabric_teal'],
    [21.26 + BAY_SHIFT, -7.5, Math.PI / 2, 'fabric_red'],
  ] as const) {
    const wall = new THREE.Matrix4().makeRotationY(yaw).setPosition(x, 0, z);
    awning(A, wall, 0, 2.41, 5.4, null, { depth: 1.95, keys: [cloth, cloth], legs: true });
    const inside = x - Math.sign(x) * 1.04;
    A.put('table', inside, 0, z, yaw);
    A.put('chair', inside, 0, z + 1.37, 0.18);
  }
  A.put('water_tank', 17.2 + BAY_SHIFT, 0, -10.9, 0.1);
  // High pennants give the two side yards a silhouette from the arrival apron.
  for (const [x, z, flag] of [
    [-8.15, -8, 'training_yard_flag'],
    [8.15 + BAY_SHIFT, -11, 'training_bay_flag'],
  ] as const) {
    A.putS('training_post', x, 0, z, 0, 0.9, 4.18, 0.9);
    A.putS(flag, x + 0.64, 3.78, z - 0.13, 0.2, 2, 2.1, 1);
  }
}
