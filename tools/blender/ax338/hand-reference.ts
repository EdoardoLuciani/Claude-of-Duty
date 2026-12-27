#!/usr/bin/env bun
// Offline fitting inputs. Blender owns the resulting wrist/finger curves.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';

import * as THREE from 'three';
import { GLTFLoader, type GLTFLoaderPlugin } from 'three/addons/loaders/GLTFLoader.js';

import { MODEL_COOKS } from '../../../build/models.ts';
import { isRecord } from '../../../src/core/guards.ts';
import { isSkinnedMesh } from '../../../src/core/three-guards.ts';
import { Arm } from '../../../src/weapons/hands.ts';
import {
  basis,
  type GripFrame,
  type GripOptions,
  type HandPose,
  handPose,
  type HandSideReference,
  type Side,
  snapshotFingers,
} from '../hand-reference.ts';
type Pose = HandPose & {
  fingerSpread: number[];
  thumbBase: THREE.Vector3Tuple;
};
type FingerPose = Pick<Pose, 'fingers' | 'fingerSpread'>;
interface TimedPose {
  t: number;
  pose: Pose;
}
interface Reference {
  grips: Record<Side, GripFrame>;
  sides: Partial<Record<Side, Omit<HandSideReference, 'grip'> & { grip: Pose }>>;
  rightRelease?: Array<{ t: number; pose: FingerPose }>;
  rightIndexed?: Pose;
  rightUnwrap?: TimedPose[];
  rightOpen?: Pose;
  release?: Array<TimedPose & { pos: number[] }>;
  magazine?: {
    pos: THREE.Vector3Tuple;
    quaternion: THREE.QuaternionTuple;
    pose: Pose;
    open?: Pose;
    grasp?: TimedPose[];
  };
  bolt?: { pos: THREE.Vector3Tuple; quaternion: THREE.QuaternionTuple; pose: Pose };
}
interface SkinSamples {
  mesh: THREE.SkinnedMesh;
  ids: number[];
  points: THREE.Vector3[];
  faces: number[];
  distal: Uint8Array;
}
type Gap = (point: THREE.Vector3) => number;
function numbers(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.every((v: unknown): boolean => typeof v === 'number' && Number.isFinite(v))
  );
}
function validateFingerPose(value: unknown): asserts value is FingerPose {
  assert(
    isRecord(value) &&
      Array.isArray(value.fingers) &&
      value.fingers.length > 0 &&
      value.fingers.every((v: unknown): boolean => numbers(v) && v.length === 3) &&
      numbers(value.fingerSpread),
    'finger pose'
  );
}
function validatePose(value: unknown): asserts value is Pose {
  validateFingerPose(value);
  assert(
    value.fingers.length === 4 &&
      'thumb' in value &&
      numbers(value.thumb) &&
      value.thumb.length === 2 &&
      'thumbBase' in value &&
      numbers(value.thumbBase) &&
      value.thumbBase.length === 3 &&
      value.fingerSpread.length === 4,
    'complete hand pose'
  );
}
function fittedPose(arm: Arm, name: string): Pose {
  const pose = handPose(arm, name);
  validatePose(pose);
  return pose;
}
const loader = new GLTFLoader().register((): GLTFLoaderPlugin => ({
  name: 'OFFLINE_TEXTURE',
  loadTexture: (): Promise<THREE.Texture> => Promise.resolve(new THREE.Texture()),
}));
const { directory, source } = MODEL_COOKS.arms;
const bytes = readFileSync(new URL(`../../../${directory}/${source}`, import.meta.url));
const skin = await loader.parseAsync(
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  ''
);
skin.scene.updateMatrixWorld(true);
const meshes: THREE.SkinnedMesh[] = [];
skin.scene.traverse((o): void => {
  if (isSkinnedMesh(o)) meshes.push(o);
});
// Refine the initial joint-axis fit against Blender's real glove vertices.
// A finger-centre proxy alone misses the thick suede/knuckle silhouette.
function skinSamples(arm: Arm, prefix: string, distalWeight = 0.025): SkinSamples[] {
  assert(arm.skeleton, 'bound arm skeleton');
  const groups: SkinSamples[] = [];
  for (const mesh of arm.skins) {
    const indices = mesh.geometry.attributes.skinIndex,
      weights = mesh.geometry.attributes.skinWeight;
    const selected = new Uint8Array(indices.count),
      distal = new Uint8Array(indices.count);
    for (let v = 0; v < indices.count; v++)
      for (let k = 0; k < 4; k++)
        if (weights.getComponent(v, k) > 0.025) {
          const name = arm.skeleton.bones[indices.getComponent(v, k)].name;
          if (name.startsWith(prefix)) selected[v] = 1;
          if (name.startsWith('thumb_1') && weights.getComponent(v, k) > distalWeight)
            distal[v] = 1;
        }
    const faces: number[] = [],
      used = new Set<number>();
    assert(mesh.geometry.index, 'indexed arm skin');
    const index = mesh.geometry.index.array;
    for (let i = 0; i < index.length; i += 3) {
      const a = index[i],
        b = index[i + 1],
        c = index[i + 2];
      if (!selected[a] && !selected[b] && !selected[c]) continue;
      faces.push(a, b, c);
      used.add(a);
      used.add(b);
      used.add(c);
    }
    const ids = [...used],
      points: THREE.Vector3[] = [];
    for (const id of ids) points[id] = new THREE.Vector3();
    if (ids.length) groups.push({ mesh, ids, points, faces, distal });
  }
  return groups;
}
const samplePoint = new THREE.Vector3();
function skinCost(
  arm: Arm,
  groups: SkinSamples[],
  signedGap: Gap,
  contact: boolean,
  tipOnly = false,
  contactGap = signedGap,
  contactSide = 0
): number {
  arm.updateFlex();
  arm.root.updateMatrixWorld(true);
  let error = 0,
    nearest = Infinity;
  function measure(point: THREE.Vector3, distal: number | boolean): void {
    const gap = signedGap(point);
    error += Math.max(0, -0.0003 - gap) ** 2 * 1000;
    if (contact && (!tipOnly || distal) && (!contactSide || point.x * contactSide > 0.01))
      nearest = Math.min(nearest, Math.abs(contactGap(point)));
  }
  for (const g of groups) {
    for (const id of g.ids) {
      g.mesh.getVertexPosition(id, g.points[id]);
      measure(g.points[id], g.distal[id]);
    }
    // Vertices alone miss glove triangles cutting across a corner. Measure
    // actual deformed triangle centroids and all three edge midpoints too.
    for (let i = 0; i < g.faces.length; i += 3) {
      const a = g.faces[i],
        b = g.faces[i + 1],
        c = g.faces[i + 2];
      const distal = contactSide
        ? g.distal[a] && g.distal[b] && g.distal[c]
        : g.distal[a] || g.distal[b] || g.distal[c];
      measure(
        samplePoint
          .copy(g.points[a])
          .add(g.points[b])
          .add(g.points[c])
          .multiplyScalar(1 / 3),
        distal
      );
      measure(samplePoint.copy(g.points[a]).add(g.points[b]).multiplyScalar(0.5), distal);
      measure(samplePoint.copy(g.points[b]).add(g.points[c]).multiplyScalar(0.5), distal);
      measure(samplePoint.copy(g.points[c]).add(g.points[a]).multiplyScalar(0.5), distal);
    }
  }
  return error + (contact ? Math.max(0, nearest - 0.001) ** 2 * (contactSide ? 100 : 10) : 0);
}
function refineFingers(
  arm: Arm,
  pose: Pose,
  signedGap: Gap,
  contact = true,
  first = 0,
  last = 4,
  contactGap = signedGap
): void {
  for (let i = first; i < last; i++) {
    const groups = skinSamples(arm, `finger_${i}_`),
      joints = arm.fingers[i].joints;
    const cost = (): number => skinCost(arm, groups, signedGap, contact, false, contactGap);
    for (let pass = 0; pass < (last === 1 ? 8 : 6); pass++)
      for (let j = 0; j < (last === 1 ? 4 : 3); j++) {
        const rotation = j === 3 ? arm.fingers[i].root.rotation : joints[j].rotation,
          axis = j === 3 ? 'y' : 'x';
        const center = rotation[axis],
          radius = pass < 3 ? 0.3 : 0.08;
        let best = center,
          minimum = cost();
        for (let step = 0; step <= 20; step++) {
          const angle = THREE.MathUtils.clamp(
            center + (step / 10 - 1) * radius,
            j === 3 ? -0.6 : -1.95,
            j === 3 ? 0.6 : -0.025
          );
          rotation[axis] = angle;
          const value = cost();
          if (value < minimum) {
            minimum = value;
            best = angle;
          }
        }
        rotation[axis] = best;
        if (j === 3) pose.fingerSpread[i] = best;
        else pose.fingers[i][j] = -best;
      }
  }
}
function refineThumb(
  arm: Arm,
  pose: Pose,
  signedGap: Gap,
  contact = true,
  contactGap = signedGap,
  contactSide = 0
): void {
  const groups = skinSamples(arm, 'thumb_', contactSide ? 0.2 : 0.025);
  const root = arm.thumb.root.rotation,
    joints = arm.thumb.joints;
  const params: Array<[THREE.Euler, 'x' | 'y' | 'z']> = [
    [root, 'x'],
    [root, 'y'],
    [root, 'z'],
    [joints[0].rotation, 'x'],
    [joints[1].rotation, 'x'],
  ];
  const cost = (): number =>
    skinCost(arm, groups, signedGap, contact, true, contactGap, contactSide);
  for (let pass = 0; pass < 6; pass++)
    for (const [rotation, axis] of params) {
      const center = rotation[axis],
        radius = pass < 3 ? 0.25 : 0.06;
      let best = center,
        minimum = cost();
      for (let step = 0; step <= 20; step++) {
        rotation[axis] = center + (step / 10 - 1) * radius;
        const value = cost();
        if (value < minimum) {
          minimum = value;
          best = rotation[axis];
        }
      }
      rotation[axis] = best;
    }
  pose.thumbBase = [root.x, root.y, root.z];
  pose.thumb = joints.map((j): number => -j.rotation.x);
}
function boxGap(p: THREE.Vector3, low: THREE.Vector3Tuple, high: THREE.Vector3Tuple): number {
  return Math.max(
    low[0] - p.x,
    p.x - high[0],
    low[1] - p.y,
    p.y - high[1],
    low[2] - p.z,
    p.z - high[2]
  );
}
function foreendGap(p: THREE.Vector3): number {
  const x = Math.abs(p.x),
    y = p.y - 0.075;
  const tube = Math.max(
    x - 0.0205,
    -0.0205 - y,
    y - 0.022,
    (x + Math.abs(y) - 0.0315) / Math.SQRT2
  );
  // The tan cover: upright sides over sloped finger faces, its belly rising forwards.
  const bottom = 0.016 + 0.0114 * THREE.MathUtils.clamp((-p.z - 0.145) / 0.137, 0, 1);
  const cover = Math.max(
    x - 0.0229,
    bottom - p.y,
    p.y - 0.0468,
    0.8536 * (x - 0.0146) - 0.5209 * (p.y - bottom - 0.0024),
    p.z + 0.141,
    -0.286 - p.z
  );
  return Math.min(
    tube,
    cover,
    boxGap(p, [-0.022, 0.0468, -0.286], [0.022, 0.065, -0.143]),
    // The magazine housing behind the palm, and the foregrip adapter with a millimetre to spare.
    boxGap(p, [-0.0224, 0.012, -0.143], [0.0224, 0.057, -0.02]),
    boxGap(p, [-0.0116, 0.043, -0.492], [0.0116, 0.056, -0.314])
  );
}

// Generated from the actual curved mesh samples. Export geometry before this
// offline solve after changing the grip; runtime never evaluates it.
const manifest: unknown = JSON.parse(
  readFileSync(
    new URL('../../../.cache/blender/weapons/ax338/manifest.json', import.meta.url),
    'utf8'
  )
);
assert(isRecord(manifest) && isRecord(manifest.contactGeometry), 'AX338 contact geometry');
function parseSections(value: unknown): number[][] {
  assert(
    Array.isArray(value) &&
      value.length >= 2 &&
      value.every((row: unknown): row is number[] => numbers(row) && row.length === 4),
    'AX338 pistol grip sections'
  );
  return value;
}
const pistolSections = parseSections(manifest.contactGeometry.pistolGripSections);
function pistolGap(p: THREE.Vector3): number {
  let i = 0;
  while (i < pistolSections.length - 2 && p.y < pistolSections[i + 1][0]) i++;
  const a = pistolSections[i],
    b = pistolSections[i + 1],
    t = THREE.MathUtils.clamp((a[0] - p.y) / (a[0] - b[0]), 0, 1);
  const z = THREE.MathUtils.lerp(a[1], b[1], t),
    w = THREE.MathUtils.lerp(a[2], b[2], t),
    d = THREE.MathUtils.lerp(a[3], b[3], t);
  const wrap = p.z > z ? 0.0007 : 0;
  // The same soft-cornered section geometry.py lofts.
  const across = Math.abs(p.x) / (w + wrap),
    along = Math.abs(p.z - z) / (d + wrap);
  return Math.max(
    ((across ** 3.6 + along ** 3.6) ** (1 / 3.6) - 1) * Math.min(w, d),
    p.y - pistolSections[0][0],
    pistolSections[pistolSections.length - 1][0] - p.y
  );
}
function polygonGap(p: THREE.Vector3, poly: number[][], width: number): number {
  let inside = false,
    distance = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j],
      b = poly[i],
      dz = b[0] - a[0],
      dy = b[1] - a[1];
    const t = THREE.MathUtils.clamp(
      ((p.z - a[0]) * dz + (p.y - a[1]) * dy) / (dz * dz + dy * dy),
      0,
      1
    );
    distance = Math.min(distance, (p.z - a[0] - t * dz) ** 2 + (p.y - a[1] - t * dy) ** 2);
    if (a[1] > p.y !== b[1] > p.y && p.z < ((b[0] - a[0]) * (p.y - a[1])) / (b[1] - a[1]) + a[0])
      inside = !inside;
  }
  return Math.max((inside ? -1 : 1) * Math.sqrt(distance), Math.abs(p.x) - width / 2);
}
function roundedGap(
  p: THREE.Vector3,
  z0: number,
  z1: number,
  y0: number,
  y1: number,
  r: number
): number {
  const x = Math.abs(p.z - (z0 + z1) / 2) - (z1 - z0) / 2 + r,
    y = Math.abs(p.y - (y0 + y1) / 2) - (y1 - y0) / 2 + r;
  return Math.hypot(Math.max(x, 0), Math.max(y, 0)) + Math.min(Math.max(x, y), 0) - r;
}
const housingProfile = [
  [-0.0296, 0.037],
  [-0.021, 0.06],
  [0.1386, 0.06],
  [0.1386, 0.0256],
  [0.098, 0.0248],
  [0.0904, 0.016],
  [0.056, 0.016],
  [0.047, 0.0206],
  [-0.0254, 0.0206],
];
const guardProfile = [
  [-0.022, 0.021],
  [-0.02, -0.006],
  [-0.008, -0.0174],
  [0.028, -0.0174],
  [0.0454, -0.0114],
  [0.056, -0.007],
  [0.061, -0.009],
  [0.061, 0.021],
];
const triggerProfile = [
  [0.0126, 0.023],
  [0.0126, 0.017],
  [0.0174, 0.005],
  [0.0172, 0],
  [0.0138, -0.0078],
  [0.015, -0.0089],
  [0.0214, -0.0034],
  [0.0242, 0.008],
  [0.0274, 0.023],
];
function guardGap(p: THREE.Vector3): number {
  return Math.max(
    polygonGap(p, guardProfile, 0.0204),
    -roundedGap(p, -0.009, 0.046, -0.0135, 0.02, 0.012)
  );
}
const triggerGap = (p: THREE.Vector3): number => polygonGap(p, triggerProfile, 0.0036);
function firingClearance(p: THREE.Vector3): number {
  // Conservative broad phase: all of these obstacles fit inside these bounds.
  // Most distal samples are below the guard or lateral to the entire rifle.
  if (Math.abs(p.x) > 0.025) return 0.1;
  if (p.y < -0.018) return pistolGap(p);
  // The bolt shroud between its rails, above the housing.
  const shroud = boxGap(p, [-0.0165, 0.059, 0.0068], [0.0165, 0.0886, 0.058]);
  return Math.min(
    pistolGap(p),
    guardGap(p),
    polygonGap(p, housingProfile, 0.0392),
    shroud,
    polygonGap(p, triggerProfile, 0.0072) - 0.001
  );
}
const grips: Record<Side, GripFrame> = {
  right: { pos: [0.053, -0.022, 0.129], finger: [0.04, -0.15, -0.997], back: [1, 0.03, 0.04] },
  // Palm under the moulded cover, fingertips up its far side, thumb along its near one.
  left: {
    pos: [-0.063, 0.001, -0.152],
    finger: [0.91, -0.05, -0.41],
    back: [0, -0.985, 0.05],
  },
};
/** Close each finger in its natural curl until the glove touches, choosing the knuckle bend that
 * lays the fingertip pad flattest on the surface. */
function closeFingers(arm: Arm, contactGap: Gap, clearance: Gap, first = 0): void {
  const pad = new THREE.Vector3();
  arm.fingers.forEach((finger, i): void => {
    if (i < first) return;
    const groups = skinSamples(arm, `finger_${i}_`);
    const bend = (knuckle: number, curl: number): void =>
      [knuckle, curl, curl * 0.62].forEach((angle, j): void => {
        finger.joints[j].rotation.x = -angle;
      });
    // The webbing at the knuckle may already press on the surface with the hand open.
    bend(0, 0);
    const open = skinCost(arm, groups, clearance, false);
    const free = (): boolean => skinCost(arm, groups, clearance, false) < open + 1e-3;
    let best = [0.4, 0.4],
      minimum = Infinity;
    for (let knuckle = 0; knuckle <= 1.75; knuckle += 0.08) {
      let curl = 0.1;
      bend(knuckle, curl);
      while (curl < 2 && free()) bend(knuckle, (curl += 0.06));
      bend(knuckle, (curl -= 0.06));
      finger.joints[2].updateWorldMatrix(true, false);
      pad.set(0, -arm._segRadius[i][3] * 1.05, -arm._segLength[i][2] * 0.5);
      const cost =
        Math.abs(contactGap(pad.applyMatrix4(finger.joints[2].matrixWorld))) +
        0.004 * Math.abs(knuckle - 0.5);
      if (curl > 0.1 && cost < minimum) {
        minimum = cost;
        best = [knuckle, curl];
      }
    }
    bend(best[0], best[1]);
  });
}
/** Lay the index pad on the trigger. It enters the guard from the side, so a pose only has to end
 * clear rather than close clear. */
function fitTrigger(arm: Arm): void {
  const [index] = arm.fingers,
    groups = skinSamples(arm, 'finger_0_'),
    pad = new THREE.Vector3();
  const set = (spread: number, knuckle: number, curl: number): void => {
    index.root.rotation.y = spread;
    [knuckle, curl, curl * 0.62].forEach((angle, j): void => {
      index.joints[j].rotation.x = -angle;
    });
  };
  let best = [0, 0.8, 0.8],
    minimum = Infinity;
  for (let spread = -0.4; spread <= 0.41; spread += 0.1)
    for (let knuckle = 0; knuckle <= 1.4; knuckle += 0.1)
      for (let curl = 0.1; curl <= 1.7; curl += 0.1) {
        set(spread, knuckle, curl);
        index.joints[2].updateWorldMatrix(true, false);
        pad.set(0, -arm._segRadius[0][3] * 1.05, -arm._segLength[0][2] * 0.5);
        const reach = Math.abs(triggerGap(pad.applyMatrix4(index.joints[2].matrixWorld)));
        if (reach + 0.004 * Math.abs(spread) >= minimum) continue;
        const cost =
          reach + 0.004 * Math.abs(spread) + 0.3 * skinCost(arm, groups, firingClearance, false);
        if (cost < minimum) {
          minimum = cost;
          best = [spread, knuckle, curl];
        }
      }
  set(best[0], best[1], best[2]);
}
/** Cradle a bar from below: fingers up its far wall, the thumb along the near one. */
function cradle(
  arm: Arm,
  name: string,
  g: GripFrame,
  thumb: THREE.Vector3Tuple,
  contactGap: Gap,
  clearance = contactGap
): void {
  arm.hand.position.fromArray(g.pos);
  arm.hand.quaternion.copy(basis(g.finger, g.back));
  arm.setPose('clamp');
  arm.fitGrip(name, { thumb, thumbPole: [-0.7, 0.25, -0.67] });
  arm.setPose(name);
  closeFingers(arm, contactGap, clearance);
  const pose = Object.assign(fittedPose(arm, name), snapshotFingers(arm));
  refineThumb(arm, pose, clearance, true, contactGap);
}
const result: Reference = { grips, sides: {} };
for (const side of ['right', 'left'] as const) {
  const g = grips[side];
  const arm = new Arm(side === 'left' ? -1 : 1, { scale: side === 'left' ? 0.97 : 1 });
  arm.attachAsset({ meshes });
  if (side === 'left') cradle(arm, 'ax338', g, [-0.024, 0.052, -0.235], foreendGap);
  if (side === 'right') {
    arm.hand.position.fromArray(g.pos);
    arm.hand.quaternion.copy(basis(g.finger, g.back));
    arm.setPose('gripRifle');
    arm.fitGrip('ax338', {
      thumb: [-0.02, 0.002, 0.078],
      spread: [0, 0, 0, 0],
    });
    arm.setPose('ax338');
    fitTrigger(arm);
    closeFingers(arm, pistolGap, firingClearance, 1);
    Object.assign(fittedPose(arm, 'ax338'), snapshotFingers(arm));
    refineThumb(arm, fittedPose(arm, 'ax338'), firingClearance, true, pistolGap, -1);
  }
  result.sides[side] = {
    quaternion: arm.hand.quaternion.toArray(),
    grip: structuredClone(fittedPose(arm, 'ax338')),
  };
  if (side === 'right') {
    // Unhook at MCP first, then unfold the distal joints. Independent linear
    // curl blends sweep the fingertip through the shallow guard's front wall.
    result.rightRelease = [];
    const start = structuredClone(fittedPose(arm, 'ax338')),
      indexSamples = skinSamples(arm, 'finger_0_');
    for (let step = 0; step <= 20; step++) {
      const t = step / 20,
        pose = structuredClone(start),
        first = THREE.MathUtils.clamp(t * 2, 0, 1),
        second = THREE.MathUtils.clamp(t * 2 - 1, 0, 1);
      pose.fingers[0][0] = THREE.MathUtils.lerp(start.fingers[0][0], 0.025, first);
      for (let j = 1; j < 3; j++)
        pose.fingers[0][j] = THREE.MathUtils.lerp(
          start.fingers[0][j],
          j === 1 ? 0.1 : 0.15,
          second
        );
      pose.fingerSpread[0] = THREE.MathUtils.lerp(start.fingerSpread[0], 0.22, t);
      arm.poses.indexRelease = pose;
      arm.setPose('indexRelease');
      if (step > 0 && skinCost(arm, indexSamples, firingClearance, false) > 1e-8)
        refineFingers(arm, pose, firingClearance, false, 0, 1);
      result.rightRelease.push({ t, pose });
    }
    const finalRelease = result.rightRelease.at(-1);
    assert(finalRelease);
    validatePose(finalRelease.pose);
    result.rightIndexed = structuredClone(finalRelease.pose);
    result.rightUnwrap = [];
    const held = structuredClone(result.rightIndexed),
      holdingSamples = skinSamples(arm, '');
    for (let step = 0; step <= 12; step++) {
      const t = step / 12,
        pose = structuredClone(held),
        first = THREE.MathUtils.clamp(t * 2, 0, 1),
        second = THREE.MathUtils.clamp(t * 2 - 1, 0, 1);
      for (let i = 1; i < 4; i++)
        for (let j = 0; j < 3; j++)
          pose.fingers[i][j] = THREE.MathUtils.lerp(
            held.fingers[i][j],
            j === 0 ? 0.15 : 0.2,
            j === 0 ? first : second
          );
      pose.thumb = held.thumb.map((v): number => THREE.MathUtils.lerp(v, 0.15, t));
      arm.poses.unwrap = pose;
      arm.setPose('unwrap');
      if (step > 0 && skinCost(arm, holdingSamples, firingClearance, false) > 1e-8) {
        refineFingers(arm, pose, firingClearance, false, 1);
        refineThumb(arm, pose, firingClearance, false);
      }
      result.rightUnwrap.push({ t, pose });
    }
    const finalUnwrap = result.rightUnwrap.at(-1);
    assert(finalUnwrap);
    result.rightOpen = structuredClone(finalUnwrap.pose);
  }
  if (side === 'left') {
    result.release = [];
    const start = structuredClone(fittedPose(arm, 'ax338')),
      end = structuredClone(start);
    end.fingers = [
      [0.15, 0.25, 0.18],
      [0.2, 0.3, 0.2],
      [0.25, 0.32, 0.24],
      [0.32, 0.36, 0.27],
    ];
    end.thumb = [0.12, 0.2];
    for (let step = 0; step <= 16; step++) {
      const t = step / 16,
        pose = structuredClone(start);
      for (let i = 0; i < 4; i++)
        for (let j = 0; j < 3; j++)
          pose.fingers[i][j] = THREE.MathUtils.lerp(start.fingers[i][j], end.fingers[i][j], t);
      for (let j = 0; j < 2; j++)
        pose.thumb[j] = THREE.MathUtils.lerp(start.thumb[j], end.thumb[j], t);
      arm.poses.release = pose;
      arm.setPose('release');
      const pos = g.pos.map((v, i): number => v + (i < 2 ? -0.06 * t : 0));
      arm.hand.position.fromArray(pos);
      refineFingers(arm, pose, foreendGap, false);
      refineThumb(arm, pose, foreendGap, false);
      result.release.push({ t, pos, pose });
    }
  }
}
function contact(
  side: Side,
  pos: THREE.Vector3Tuple,
  finger: THREE.Vector3Tuple,
  back: THREE.Vector3Tuple,
  target: GripOptions,
  name: string
): NonNullable<Reference['bolt']> {
  const arm = new Arm(side === 'left' ? -1 : 1, { scale: side === 'left' ? 0.97 : 1 });
  arm.hand.position.fromArray(pos);
  arm.hand.quaternion.copy(basis(finger, back));
  arm.setPose('wrap');
  arm.fitGrip(name, target);
  return {
    pos,
    quaternion: arm.hand.quaternion.toArray(),
    pose: structuredClone(fittedPose(arm, name)),
  };
}
// The magazine is caught from below like the forend, so the hand pulls it out and pushes it home.
const magGrip: GripFrame = {
  pos: [-0.078, -0.064, -0.05],
  finger: [0.95, -0.05, -0.31],
  back: [0, -0.985, 0.05],
};
const magArm = new Arm(-1, { scale: 0.97 });
magArm.attachAsset({ meshes });
const magGap = (p: THREE.Vector3): number =>
  Math.min(
    boxGap(p, [-0.017, -0.034, -0.128], [0.017, 0.0614, -0.03]),
    boxGap(p, [-0.018, -0.0384, -0.129], [0.018, -0.034, -0.029])
  );
// The magazine housing, whose belly rises forwards, and the grip housing behind it.
const magClearance = (p: THREE.Vector3): number =>
  Math.min(
    magGap(p),
    Math.max(
      boxGap(p, [-0.0224, -0.002, -0.1434], [0.0224, 0.057, -0.02]),
      -0.0015 - 0.1473 * (p.z + 0.0232) - p.y
    ),
    boxGap(p, [-0.0196, -0.0174, -0.0225], [0.0196, 0.06, 0.061])
  );
cradle(magArm, 'magazine', magGrip, [-0.018, -0.008, -0.112], magGap, magClearance);
result.magazine = {
  pos: magGrip.pos,
  quaternion: magArm.hand.quaternion.toArray(),
  pose: structuredClone(fittedPose(magArm, 'magazine')),
};
magArm.setPose('magazine');
magArm.fitGrip('magazineOpen', {
  fingers: [
    [0.05, 0.1, 0.12],
    [0.05, 0.1, 0.12],
    [0.08, 0.12, 0.15],
    [0.12, 0.16, 0.18],
  ],
  thumb: [-0.045, -0.008, -0.112],
  thumbPole: [-0.7, 0.25, -0.67],
});
magArm.setPose('magazineOpen');
refineFingers(magArm, fittedPose(magArm, 'magazineOpen'), magClearance, false);
refineThumb(magArm, fittedPose(magArm, 'magazineOpen'), magClearance, false);
result.magazine.open = structuredClone(fittedPose(magArm, 'magazineOpen'));
result.magazine.grasp = [];
const open = result.magazine.open,
  closed = result.magazine.pose;
const openQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(...open.thumbBase));
const closedQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(...closed.thumbBase));
for (let step = 0; step <= 16; step++) {
  const t = step / 16,
    pose = structuredClone(open);
  for (let i = 0; i < 4; i++)
    for (let j = 0; j < 3; j++)
      pose.fingers[i][j] = THREE.MathUtils.lerp(open.fingers[i][j], closed.fingers[i][j], t);
  const rotation = new THREE.Euler().setFromQuaternion(openQ.clone().slerp(closedQ, t));
  pose.thumbBase = [rotation.x, rotation.y, rotation.z];
  for (let j = 0; j < 2; j++)
    pose.thumb[j] = THREE.MathUtils.lerp(open.thumb[j], closed.thumb[j], t);
  magArm.poses.squeeze = pose;
  magArm.setPose('squeeze');
  refineFingers(magArm, pose, magClearance, false);
  refineThumb(magArm, pose, magClearance, false);
  result.magazine.grasp.push({ t, pose });
}
result.bolt = contact(
  'right',
  [0.1315, 0.004, 0.067],
  [-0.3, 0.5, -0.81],
  [0.9, 0.25, -0.18],
  { index: [0.06, 0.0355, 0.035], thumb: [0.046, 0.0465, 0.034] },
  'bolt'
);
// release_right() keys only the index finger.
for (const row of result.rightRelease ?? [])
  row.pose = { fingers: [row.pose.fingers[0]], fingerSpread: [row.pose.fingerSpread[0]] };
writeFileSync(
  new URL('../../../src/weapons/authored/ax338/hand-reference.json', import.meta.url),
  JSON.stringify(result, null, 2) + '\n'
);
console.log('AX338 hand reference written; regenerate Blender actions after changes.');
