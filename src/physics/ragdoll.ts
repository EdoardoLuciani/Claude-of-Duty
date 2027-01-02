/** Soldier ragdolls: weighted points at the joints, held together by distance links and angular
 * limits and kept out of the world by spheres at and between them (position-based dynamics). Between steps the
 * skeleton follows the points: the torso as two rigid halves, every limb bone aimed at its far
 * joint, so bones never stretch and keep the roll they had in life.
 */

import * as THREE from 'three';

import { clamp, DEG } from '../core/math.ts';
import { makeHitRecord } from './math.ts';
import type { StaticWorld } from './static-world.ts';
import { MASK, SURFACE_PROPS } from './surfaces.ts';

/** The bone at each point, its contact radius in metres and its weight in kilograms. */
const POINTS: [bone: string, radius: number, mass: number][] = [
  ['Spine1', 0.12, 16],
  ['UpLegL', 0.1, 10],
  ['UpLegR', 0.1, 10],
  ['UpperArmL', 0.1, 9],
  ['UpperArmR', 0.1, 9],
  ['HeadTop', 0.1, 6],
  ['ForearmL', 0.055, 3],
  ['ForearmR', 0.055, 3],
  ['FingersL', 0.05, 2],
  ['FingersR', 0.05, 2],
  ['LegL', 0.07, 5],
  ['LegR', 0.07, 5],
  ['FootL', 0.06, 3],
  ['FootR', 0.06, 3],
  ['ToeL', 0.04, 1.5],
  ['ToeR', 0.04, 1.5],
];
const index = (bone: string): number => POINTS.findIndex(([name]): boolean => name === bone);
const sides = <T>(of: (side: 'L' | 'R') => T[]): T[] => [...of('L'), ...of('R')];

/**
 * The segment `from`-`to` stays within `spread` of its parent's direction turned by `bend`, both
 * in degrees. The parent is a torso half's up, the pelvis's left or the segment from another joint.
 * Bends turn about the half's left: positive ones forward from up, backward from down.
 */
type LimitSpec = [
  from: string,
  to: string,
  half: 'pelvis' | 'chest',
  parent: string,
  bend: number,
  spread: number,
];
/** The limb bones in parent-first order, each from its own joint to the next. */
const LIMBS = sides((s): LimitSpec[] => [
  [`UpperArm${s}`, `Forearm${s}`, 'chest', 'up', 120, 100],
  [`Forearm${s}`, `Fingers${s}`, 'chest', `UpperArm${s}`, -70, 72],
  [`UpLeg${s}`, `Leg${s}`, 'pelvis', 'up', 140, 62],
  [`Leg${s}`, `Foot${s}`, 'pelvis', `UpLeg${s}`, 68, 70],
  [`Foot${s}`, `Toe${s}`, 'pelvis', `Leg${s}`, -60, 35],
]);
const LIMITS: LimitSpec[] = [
  ['UpperArmR', 'UpperArmL', 'pelvis', 'left', 0, 35],
  ['Spine1', 'HeadTop', 'chest', 'up', 8, 22],
  ...LIMBS,
];

/** Bones aimed at the point at their far end, parents first. */
const AIMED = [['Neck', 'HeadTop'], ...LIMBS];

/** Points that keep their distance: the torso halves, the head and the limb bones. */
const RIGID = [
  ['UpLegL', 'UpLegR'],
  ['UpperArmL', 'UpperArmR'],
  ...sides((s): string[][] => [
    ['Spine1', `UpLeg${s}`],
    ['Spine1', `UpperArm${s}`],
    ['HeadTop', `UpperArm${s}`],
  ]),
  ...LIMBS,
];

/** Hips and shoulders, which draw together as the spine folds, to this share of their distance. */
const FOLDING = sides((s): string[][] => [
  [`UpLeg${s}`, 'UpperArmL'],
  [`UpLeg${s}`, 'UpperArmR'],
]);
const SPINE_FOLD = 0.9;

/** Where a body also touches the world, halfway between two joints. */
const BETWEEN = [
  ['UpperArmL', 'UpperArmR'],
  ['UpperArmL', 'HeadTop'],
  ['UpperArmR', 'HeadTop'],
  ...LIMBS,
];

/** Whether one of the pairs joins these two bones. */
const joins = (pairs: (string | number)[][], a: string, b: string): boolean =>
  pairs.some(([m, n]): boolean => (m === a && n === b) || (m === b && n === a));

const ITERATIONS = 8;
/** Radians a limit may turn a limb in one iteration; more and limbs crack like whips. */
const MAX_TURN = 0.02;
/** Radians per second at which a limit closes on a pose that began beyond it. */
const EASE = 2;
/** m/s, about what a fall from the highest roof reaches. */
const MAX_SPEED = 20;
/** Share of speed lost per second in the air, and how much more for each second on the ground. */
const AIR_DRAG = 0.4,
  GROUND_DRAG = 4;
/** Metres in front of a surface where a sphere that passed it is put back. */
const SKIN = 0.001;
/** A body slower than this, in m/s, for this many seconds is at rest. */
const REST_SPEED = 0.15,
  REST_TIME = 0.25;

interface Point {
  /** Where the last step left it, and the step before. */
  position: THREE.Vector3;
  previous: THREE.Vector3;
  /** Where it is drawn, between the two. */
  drawn: THREE.Vector3;
  velocity: THREE.Vector3;
  /** Which way the world pushed it this step; zero in the air. */
  contact: THREE.Vector3;
  radius: number;
  mass: number;
}
/** A sphere halfway between two joints, or at one joint given twice. */
interface Contact {
  a: Point;
  b: Point;
  radius: number;
}
interface Link {
  a: Point;
  b: Point;
  min: number;
  max: number;
}
interface Limit {
  segment: [from: Point, to: Point];
  /** Turns the other way, so that limits never set a body spinning. */
  half: TorsoHalf;
  /** The parent's direction, or the joint it starts from. */
  parent: THREE.Vector3 | Point;
  bendCos: number;
  bendSin: number;
  /** Radians. A pose beyond the limit at death starts there and eases back. */
  spread: number;
  least: number;
}
/** A body part a bullet can strike. */
interface RagdollCapsule {
  part: string;
  a: THREE.Vector3;
  b: THREE.Vector3;
  radius: number;
}
/** One rigid half of the torso. */
interface TorsoHalf {
  bone: THREE.Bone;
  points: [spine: Point, left: Point, right: Point];
  /** Between the two hips, or the two shoulders. */
  middle: THREE.Vector3;
  left: THREE.Vector3;
  up: THREE.Vector3;
  /** The bone as seen from the half's own frame. */
  rest: THREE.Matrix4;
}

const _v = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _centre = new THREE.Vector3();
const _push = new THREE.Vector3();
const _out = new THREE.Vector3();
const _from = new THREE.Vector3();
const _at = new THREE.Vector3();
const _hit = makeHitRecord();
const _scale = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _inverse = new THREE.Matrix4();

export class Ragdoll {
  readonly capsules: RagdollCapsule[];
  private readonly points: Point[];
  private readonly links: Link[] = [];
  private readonly limits: Limit[];
  private readonly contacts: Contact[];
  private readonly pelvis: TorsoHalf;
  private readonly chest: TorsoHalf;
  private readonly aims: { bone: THREE.Bone; tip: THREE.Vector3; target: THREE.Vector3 }[];
  /** Seconds on the ground and seconds at rest, without a break. */
  private grounded = 0;
  private resting = 0;
  /** The skeleton already shows the body at rest. */
  private settled = false;

  /** Take over a soldier's skeleton in its current pose. */
  constructor(
    private readonly world: StaticWorld,
    private readonly gravity: number,
    readonly actor: unknown,
    skeleton: THREE.Skeleton,
    scale: number,
    velocity: THREE.Vector3
  ) {
    const bone = (name: string): THREE.Bone => skeleton.getBoneByName(name)!;
    const points = (this.points = POINTS.map(([name, radius, mass]): Point => {
      const position = new THREE.Vector3().setFromMatrixPosition(bone(name).matrixWorld);
      return {
        position,
        previous: position.clone(),
        drawn: position.clone(),
        velocity: velocity.clone(),
        contact: new THREE.Vector3(),
        radius: radius * scale,
        mass,
      };
    }));

    for (let i = 0; i < points.length; i++)
      for (let j = i + 1; j < points.length; j++) {
        const a = points[i],
          b = points[j],
          names = [POINTS[i][0], POINTS[j][0]] as const;
        const rest = a.position.distanceTo(b.position);
        const rigid = joins(RIGID, ...names);
        // Points that are not joined only keep out of each other.
        const apart = joins(FOLDING, ...names) ? rest * SPINE_FOLD : a.radius + b.radius;
        this.links.push({
          a,
          b,
          min: rigid ? rest : Math.min(rest, apart),
          max: rigid ? rest : Infinity,
        });
      }

    const point = (name: string): Point => points[index(name)];
    // Joints come last, so that none is left inside a surface.
    this.contacts = [
      ...BETWEEN.map(([m, n]): Contact => {
        const a = point(m),
          b = point(n);
        return { a, b, radius: (a.radius + b.radius) / 2 };
      }),
      ...points.map((p): Contact => ({ a: p, b: p, radius: p.radius })),
    ];

    const half = (name: string, left: string, right: string): TorsoHalf => ({
      bone: bone(name),
      points: [point('Spine1'), point(left), point(right)],
      middle: new THREE.Vector3(),
      left: new THREE.Vector3(),
      up: new THREE.Vector3(),
      rest: new THREE.Matrix4(),
    });
    const pelvis = (this.pelvis = half('Hips', 'UpLegL', 'UpLegR'));
    const chest = (this.chest = half('Spine1', 'UpperArmL', 'UpperArmR'));
    this.orient('position');
    for (const h of [pelvis, chest]) h.rest.copy(frame(h)).invert().multiply(h.bone.matrixWorld);

    const halves = { pelvis, chest };
    this.limits = LIMITS.map(([from, to, side, parent, bend, spread]): Limit => {
      const limit: Limit = {
        segment: [point(from), point(to)],
        half: halves[side],
        parent: parent === 'up' || parent === 'left' ? halves[side][parent] : point(parent),
        bendCos: Math.cos(bend * DEG),
        bendSin: Math.sin(bend * DEG),
        spread: 0,
        least: spread * DEG,
      };
      limit.spread = Math.max(limit.least, bendAngle(limit));
      return limit;
    });
    this.aims = AIMED.map(([name, tip]): Ragdoll['aims'][number] => ({
      bone: bone(name),
      tip: bone(name).worldToLocal(point(tip).position.clone()),
      target: point(tip).drawn,
    }));

    const capsule = (
      part: string,
      a: THREE.Vector3,
      b: THREE.Vector3,
      radius: number
    ): RagdollCapsule => ({ part, a, b, radius: radius * scale });
    const at = (name: string): THREE.Vector3 => point(name).drawn;
    this.capsules = [
      capsule('head', chest.middle, at('HeadTop'), 0.1),
      capsule('torso', chest.middle, at('Spine1'), 0.18),
      capsule('torso', pelvis.middle, at('Spine1'), 0.17),
      ...sides((s): RagdollCapsule[] => [
        capsule('arm', at(`UpperArm${s}`), at(`Forearm${s}`), 0.07),
        capsule('arm', at(`Forearm${s}`), at(`Fingers${s}`), 0.06),
        capsule('leg', at(`UpLeg${s}`), at(`Leg${s}`), 0.1),
        capsule('leg', at(`Leg${s}`), at(`Foot${s}`), 0.07),
        capsule('leg', at(`Foot${s}`), at(`Toe${s}`), 0.05),
      ]),
    ];
  }

  /** The middle of the body. */
  get center(): THREE.Vector3 {
    return this.pelvis.points[0].position;
  }

  get sleeping(): boolean {
    return this.resting >= REST_TIME;
  }

  /** Change the speed of whatever is near a world point, in m/s, fading over `radius` metres. */
  kick(at: THREE.Vector3, velocity: THREE.Vector3, radius: number): void {
    for (const p of this.points) {
      const near = 1 / (1 + p.position.distanceToSquared(at) / (radius * radius));
      p.velocity.addScaledVector(velocity, near);
    }
    this.settled = false;
    this.grounded = this.resting = 0;
  }

  step(dt: number): void {
    if (this.sleeping) return;
    for (const p of this.points) {
      p.velocity.y += this.gravity * dt;
      p.velocity.clampLength(0, MAX_SPEED);
      p.previous.copy(p.position);
      p.position.addScaledVector(p.velocity, dt);
      p.contact.set(0, 0, 0);
    }
    for (const limit of this.limits) limit.spread = Math.max(limit.least, limit.spread - EASE * dt);
    for (let i = 0; i < ITERATIONS; i++) {
      for (const link of this.links) solveLink(link);
      this.orient('position');
      for (const limit of this.limits) solveLimit(limit);
      for (const contact of this.contacts) this.solveContact(contact);
    }

    let fastest = 0,
      touching = false;
    const keep = Math.exp(-(AIR_DRAG + GROUND_DRAG * this.grounded) * dt);
    for (const p of this.points) {
      const { velocity, contact } = p;
      velocity.subVectors(p.position, p.previous).divideScalar(dt);
      if (contact.lengthSq() > 0) {
        touching = true;
        // Being pushed out of the ground is not a bounce.
        if (velocity.dot(contact) > 0) velocity.projectOnPlane(contact);
      }
      velocity.multiplyScalar(keep);
      fastest = Math.max(fastest, velocity.length());
    }
    this.grounded = touching ? this.grounded + dt : 0;
    this.resting = fastest < REST_SPEED ? this.resting + dt : 0;
    if (this.sleeping) for (const p of this.points) p.velocity.set(0, 0, 0);
  }

  /** Pose the skeleton `alpha` of the way from the previous step to the last one. */
  writeToSkeleton(alpha: number): void {
    if (this.settled) return;
    this.settled = this.sleeping;
    for (const p of this.points)
      p.drawn.lerpVectors(p.previous, p.position, this.sleeping ? 1 : alpha);
    this.orient('drawn');

    const { pelvis, chest, aims } = this;
    const hips = pelvis.bone;
    toParent(pelvis).decompose(hips.position, hips.quaternion, _scale);
    hips.updateMatrix();
    hips.updateMatrixWorld(true);
    // The chest turns on the spine; only the pelvis carries the body.
    toParent(chest).decompose(_v, chest.bone.quaternion, _scale);
    chest.bone.updateMatrix();
    chest.bone.updateMatrixWorld(true);

    for (const { bone, tip, target } of aims) {
      // The smallest turn from where the bone points now keeps its roll steady.
      _v.copy(target).applyMatrix4(_inverse.copy(bone.parent!.matrixWorld).invert());
      _v.sub(bone.position).normalize();
      _axis.copy(tip).applyQuaternion(bone.quaternion).normalize();
      bone.quaternion.premultiply(_q.setFromUnitVectors(_axis, _v)).normalize();
      bone.updateMatrix();
      bone.updateMatrixWorld(true);
    }
  }

  /** Find which way each half of the torso faces. */
  private orient(at: 'position' | 'drawn'): void {
    const { pelvis, chest } = this;
    span(pelvis, at);
    pelvis.up.subVectors(pelvis.points[0][at], pelvis.middle).normalize();
    span(chest, at);
    chest.up.subVectors(chest.middle, chest.points[0][at]).normalize();
  }

  /** Push a sphere out of the world, with friction in proportion to the push. */
  private solveContact({ a, b, radius }: Contact): void {
    const { world } = this;
    const from = _from.addVectors(a.previous, b.previous).multiplyScalar(0.5);
    const at = _at.addVectors(a.position, b.position).multiplyScalar(0.5);
    _push.set(0, 0, 0);
    // A fast sphere can pass a surface within one step: bring it back to where it went in.
    const moved = _v.subVectors(at, from).length();
    if (moved > radius / 2) {
      _v.divideScalar(moved);
      world.raycast(from.x, from.y, from.z, _v.x, _v.y, _v.z, moved, MASK.DEBRIS, _hit);
      if (_hit.hit && _hit.frontFace)
        _push
          .copy(from)
          .addScaledVector(_v, _hit.t - SKIN)
          .sub(at);
    }
    at.add(_push);

    const count = world.overlapCapsule(at.x, at.y, at.z, at.x, at.y, at.z, radius, MASK.DEBRIS);
    if (count === 0) return;
    const { nx, ny, nz, depth, tri } = world.contacts;
    let friction = 0;
    _out.set(0, 0, 0);
    for (let i = 0; i < count; i++) {
      // Neighbouring triangles of one surface share a push instead of adding theirs up.
      _axis.set(nx[i], ny[i], nz[i]);
      _out.addScaledVector(_axis, Math.max(0, depth[i] - _out.dot(_axis)));
      friction = Math.max(friction, SURFACE_PROPS[world.surface[tri[i]]].friction);
    }
    const pushed = _out.length();
    if (pushed === 0) return;
    at.add(_out);
    const slide = _v.subVectors(at, from).projectOnPlane(_out);
    const slid = slide.length();
    _push.add(_out);
    if (slid > 0) _push.addScaledVector(slide, -Math.min(1, (friction * pushed) / slid));
    a.position.add(_push);
    a.contact.add(_out);
    if (a === b) return;
    b.position.add(_push);
    b.contact.add(_out);
  }
}

function span({ points, middle, left }: TorsoHalf, at: 'position' | 'drawn'): void {
  const [, l, r] = points;
  middle.addVectors(l[at], r[at]).multiplyScalar(0.5);
  left.subVectors(l[at], r[at]).normalize();
}

/** A torso half's world frame: X left, Y up, Z forward. */
function frame({ middle, left, up }: TorsoHalf): THREE.Matrix4 {
  const forward = _v.crossVectors(left, up).normalize();
  return _m.makeBasis(_axis.crossVectors(up, forward), up, forward).setPosition(middle);
}

/** A torso half's bone, relative to the bone's parent. */
function toParent(half: TorsoHalf): THREE.Matrix4 {
  return frame(half)
    .multiply(half.rest)
    .premultiply(_inverse.copy(half.bone.parent!.matrixWorld).invert());
}

/** Bring two points back within their distances, the lighter one moving more. */
function solveLink({ a, b, min, max }: Link): void {
  _v.subVectors(b.position, a.position);
  const distance = _v.length();
  const error = distance - clamp(distance, min, max);
  if (error === 0 || distance < 1e-6) return;
  _v.multiplyScalar(error / (distance * (a.mass + b.mass)));
  a.position.addScaledVector(_v, b.mass);
  b.position.addScaledVector(_v, -a.mass);
}

/** The angle between a segment and the middle of its cone; leaves them in `_v` and `_axis`. */
function bendAngle({ segment: [from, to], half, parent, bendCos, bendSin }: Limit): number {
  const along =
    parent instanceof THREE.Vector3
      ? _push.copy(parent)
      : _push.subVectors(from.position, parent.position).normalize();
  _axis.crossVectors(half.left, along).multiplyScalar(bendSin).addScaledVector(along, bendCos);
  return _v.subVectors(to.position, from.position).angleTo(_axis);
}

/** Turn a segment back inside its cone, and the torso against it. */
function solveLimit(limit: Limit): void {
  const excess = Math.min(bendAngle(limit) - limit.spread, MAX_TURN);
  if (excess <= 0) return;
  const { segment, half } = limit;
  _axis.crossVectors(_v, _axis).normalize();
  const own = inertia(segment, _axis),
    other = inertia(half.points, _axis);
  turn(segment, _axis, (excess * other) / (own + other));
  turn(half.points, _axis, (-excess * own) / (own + other));
}

/** How hard points are to turn about an axis through their centre of mass. */
function inertia(points: Point[], axis: THREE.Vector3): number {
  centre(points);
  let sum = 0;
  for (const { position, mass } of points)
    sum += mass * _v.subVectors(position, _centre).cross(axis).lengthSq();
  return sum;
}

/** Turn points about an axis through their centre of mass, by a small angle. */
function turn(points: Point[], axis: THREE.Vector3, angle: number): void {
  centre(points);
  for (const { position } of points)
    position.addScaledVector(_v.subVectors(position, _centre).cross(axis), -angle);
}

function centre(points: Point[]): void {
  let total = 0;
  _centre.set(0, 0, 0);
  for (const { position, mass } of points) {
    _centre.addScaledVector(position, mass);
    total += mass;
  }
  _centre.divideScalar(total);
}
