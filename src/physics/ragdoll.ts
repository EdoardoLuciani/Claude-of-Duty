/** Soldier ragdolls: weighted points at the joints, held together by distance links and angular
 * limits and pushed out of the world as spheres (position-based dynamics). Between steps the
 * skeleton follows the points: the torso as two rigid halves, every limb bone aimed at its far
 * joint, so bones never stretch and keep the roll they had in life.
 */

import * as THREE from 'three';

import { DEG } from '../core/math.ts';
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
  ['HandL', 0.05, 2],
  ['HandR', 0.05, 2],
  ['LegL', 0.07, 5],
  ['LegR', 0.07, 5],
  ['FootL', 0.06, 3],
  ['FootR', 0.06, 3],
  ['ToeL', 0.04, 1.5],
  ['ToeR', 0.04, 1.5],
];
const index = (bone: string): number => POINTS.findIndex(([name]): boolean => name === bone);
const pair = ([a, b]: [string, string]): [number, number] => [index(a), index(b)];
const sides = <T>(of: (side: 'L' | 'R') => T[]): T[] => [...of('L'), ...of('R')];

const SPINE = index('Spine1'),
  [HIP_L, HIP_R] = pair(['UpLegL', 'UpLegR']),
  [SHOULDER_L, SHOULDER_R] = pair(['UpperArmL', 'UpperArmR']);

/** Limb bones in parent-first order, each aimed at the point at its far end. */
const AIMED = [
  ['Neck', 'HeadTop'],
  ...sides((s): string[][] => [
    [`UpperArm${s}`, `Forearm${s}`],
    [`Forearm${s}`, `Hand${s}`],
    [`UpLeg${s}`, `Leg${s}`],
    [`Leg${s}`, `Foot${s}`],
    [`Foot${s}`, `Toe${s}`],
  ]),
];

/** Points that keep their distance: the torso halves, the head and the limb bones. */
const RIGID = [
  ['UpLegL', 'UpLegR'],
  ['UpperArmL', 'UpperArmR'],
  ...sides((s): string[][] => [
    ['Spine1', `UpLeg${s}`],
    ['Spine1', `UpperArm${s}`],
    ['HeadTop', `UpperArm${s}`],
    [`UpperArm${s}`, `Forearm${s}`],
    [`Forearm${s}`, `Hand${s}`],
    [`UpLeg${s}`, `Leg${s}`],
    [`Leg${s}`, `Foot${s}`],
    [`Foot${s}`, `Toe${s}`],
  ]),
].map(([a, b]): [number, number] => pair([a, b]));

/** How far the spine folds: the least share of their distance a hip and shoulder keep. */
const SPINE_FOLD = 0.9;

type Parent = 'pelvis' | 'chest' | 'hips' | number;
/**
 * The segment `from`-`to` stays within `spread` of its parent's direction turned by `bend`, both
 * in degrees. Bends turn about the body's left: positive ones forward from up, backward from down.
 */
const LIMITS: [from: string, to: string, parent: Parent, bend: number, spread: number][] = [
  ['UpperArmR', 'UpperArmL', 'hips', 0, 35],
  ['Spine1', 'HeadTop', 'chest', 8, 22],
  ...sides((s): typeof LIMITS => [
    [`UpperArm${s}`, `Forearm${s}`, 'chest', 120, 100],
    [`Forearm${s}`, `Hand${s}`, index(`UpperArm${s}`), -70, 72],
    [`UpLeg${s}`, `Leg${s}`, 'pelvis', 140, 62],
    [`Leg${s}`, `Foot${s}`, index(`UpLeg${s}`), 68, 70],
    [`Foot${s}`, `Toe${s}`, index(`Leg${s}`), -60, 35],
  ]),
];

const ITERATIONS = 8;
/** Radians a limit may turn a limb in one iteration. */
const MAX_TURN = 0.2;
/** Radians per second at which a limit closes on a pose that began beyond it. */
const EASE = 2;
/** m/s; slow enough that no contact sphere crosses a surface in one step. */
const MAX_SPEED = 12;
/** Share of speed lost per second in the air, and how much more for each second on the ground. */
const AIR_DRAG = 0.4,
  GROUND_DRAG = 4;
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
interface Link {
  a: Point;
  b: Point;
  min: number;
  max: number;
}
interface Limit {
  segment: [from: Point, to: Point];
  /** The torso half that turns the other way, so that limits never set a body spinning. */
  body: Point[];
  /** The parent's direction, or the joint it starts from. */
  parent: THREE.Vector3 | Point;
  left: THREE.Vector3;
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
const _scale = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _inverse = new THREE.Matrix4();

export class Ragdoll {
  sleeping: boolean = false;
  readonly capsules: RagdollCapsule[];
  private readonly points: Point[];
  private readonly links: Link[] = [];
  private readonly limits: Limit[];
  private readonly pelvis: TorsoHalf;
  private readonly chest: TorsoHalf;
  private readonly aims: { bone: THREE.Bone; tip: THREE.Vector3; target: THREE.Vector3 }[];
  /** Seconds on the ground and seconds at rest since the body was last disturbed. */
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
          b = points[j];
        const rest = a.position.distanceTo(b.position);
        const linked = RIGID.some(
          ([m, n]): boolean => (m === i && n === j) || (m === j && n === i)
        );
        // Other points only keep out of each other.
        const min = linked ? rest : Math.min(rest, a.radius + b.radius);
        this.links.push({ a, b, min, max: linked ? rest : Infinity });
      }
    for (const hip of [HIP_L, HIP_R])
      for (const shoulder of [SHOULDER_L, SHOULDER_R]) {
        const a = points[hip],
          b = points[shoulder];
        this.links.push({
          a,
          b,
          min: a.position.distanceTo(b.position) * SPINE_FOLD,
          max: Infinity,
        });
      }

    const half = (name: string): TorsoHalf => ({
      bone: bone(name),
      middle: new THREE.Vector3(),
      left: new THREE.Vector3(),
      up: new THREE.Vector3(),
      rest: new THREE.Matrix4(),
    });
    const pelvis = (this.pelvis = half('Hips'));
    const chest = (this.chest = half('Spine1'));
    this.orient('position');
    for (const h of [pelvis, chest]) h.rest.copy(frame(h)).invert().multiply(h.bone.matrixWorld);

    const parents = { pelvis: pelvis.up, chest: chest.up, hips: pelvis.left };
    const lower = [SPINE, HIP_L, HIP_R].map((i): Point => points[i]),
      upper = [SPINE, SHOULDER_L, SHOULDER_R].map((i): Point => points[i]);
    this.limits = LIMITS.map(([from, to, parent, bend, spread]): Limit => {
      const low = parent === 'hips' || /Leg|Foot/.test(from);
      const limit: Limit = {
        segment: [points[index(from)], points[index(to)]],
        body: low ? lower : upper,
        parent: typeof parent === 'number' ? points[parent] : parents[parent],
        left: low ? pelvis.left : chest.left,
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
      tip: bone(name).worldToLocal(points[index(tip)].position.clone()),
      target: points[index(tip)].drawn,
    }));

    const capsule = (
      part: string,
      a: THREE.Vector3,
      b: THREE.Vector3,
      radius: number
    ): RagdollCapsule => ({ part, a, b, radius: radius * scale });
    const at = (name: string): THREE.Vector3 => points[index(name)].drawn;
    this.capsules = [
      capsule('head', chest.middle, at('HeadTop'), 0.1),
      capsule('torso', chest.middle, at('Spine1'), 0.18),
      capsule('torso', pelvis.middle, at('Spine1'), 0.17),
      ...sides((s): RagdollCapsule[] => [
        capsule('arm', at(`UpperArm${s}`), at(`Forearm${s}`), 0.07),
        capsule('arm', at(`Forearm${s}`), at(`Hand${s}`), 0.06),
        capsule('leg', at(`UpLeg${s}`), at(`Leg${s}`), 0.1),
        capsule('leg', at(`Leg${s}`), at(`Foot${s}`), 0.07),
      ]),
    ];
  }

  /** The middle of the body. */
  get center(): THREE.Vector3 {
    return this.points[SPINE].position;
  }

  /** Change the speed of whatever is near a world point, in m/s, fading over `radius` metres. */
  kick(at: THREE.Vector3, velocity: THREE.Vector3, radius: number): void {
    for (const p of this.points) {
      const near = 1 / (1 + p.position.distanceToSquared(at) / (radius * radius));
      p.velocity.addScaledVector(velocity, near);
    }
    this.sleeping = this.settled = false;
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
      for (const p of this.points) this.solveContact(p);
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
        const leaving = velocity.dot(contact.normalize());
        if (leaving > 0) velocity.addScaledVector(contact, -leaving);
      }
      velocity.multiplyScalar(keep);
      fastest = Math.max(fastest, velocity.length());
    }
    if (touching) this.grounded += dt;
    this.resting = touching && fastest < REST_SPEED ? this.resting + dt : 0;
    if (this.resting < REST_TIME) return;
    this.sleeping = true;
    for (const p of this.points) p.velocity.set(0, 0, 0);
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
    const { points, pelvis, chest } = this;
    const spine = points[SPINE][at];
    span(pelvis, points[HIP_L][at], points[HIP_R][at]);
    pelvis.up.subVectors(spine, pelvis.middle).normalize();
    span(chest, points[SHOULDER_L][at], points[SHOULDER_R][at]);
    chest.up.subVectors(chest.middle, spine).normalize();
  }

  /** Push a point out of the world, with friction in proportion to the push. */
  private solveContact({ position, previous, contact, radius }: Point): void {
    const { world } = this;
    const { x, y, z } = position;
    const count = world.overlapCapsule(x, y, z, x, y, z, radius, MASK.DEBRIS);
    if (count === 0) return;
    const { nx, ny, nz, depth, tri } = world.contacts;
    let friction = 0;
    _push.set(0, 0, 0);
    for (let i = 0; i < count; i++) {
      // Neighbouring triangles of one surface share a push instead of adding theirs up.
      _axis.set(nx[i], ny[i], nz[i]);
      _push.addScaledVector(_axis, Math.max(0, depth[i] - _push.dot(_axis)));
      friction = Math.max(friction, SURFACE_PROPS[world.surface[tri[i]]].friction);
    }
    const pushed = _push.length();
    if (pushed === 0) return;
    position.add(_push);
    contact.add(_push);
    _push.divideScalar(pushed);
    const slide = _v.subVectors(position, previous);
    slide.addScaledVector(_push, -slide.dot(_push));
    const slid = slide.length();
    if (slid > 0) position.addScaledVector(slide, -Math.min(1, (friction * pushed) / slid));
  }
}

function span(half: TorsoHalf, left: THREE.Vector3, right: THREE.Vector3): void {
  half.middle.addVectors(left, right).multiplyScalar(0.5);
  half.left.subVectors(left, right).normalize();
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
  const error = distance < min ? distance - min : distance > max ? distance - max : 0;
  if (error === 0 || distance < 1e-6) return;
  _v.multiplyScalar(error / (distance * (a.mass + b.mass)));
  a.position.addScaledVector(_v, b.mass);
  b.position.addScaledVector(_v, -a.mass);
}

/** The angle between a segment and the middle of its cone; leaves them in `_v` and `_axis`. */
function bendAngle({ segment: [from, to], parent, left, bendCos, bendSin }: Limit): number {
  const along =
    parent instanceof THREE.Vector3
      ? _push.copy(parent)
      : _push.subVectors(from.position, parent.position).normalize();
  _axis.crossVectors(left, along).multiplyScalar(bendSin).addScaledVector(along, bendCos);
  return _v.subVectors(to.position, from.position).angleTo(_axis);
}

/** Turn a segment back inside its cone, and the torso against it. */
function solveLimit(limit: Limit): void {
  const excess = Math.min(bendAngle(limit) - limit.spread, MAX_TURN);
  if (excess <= 0) return;
  const { segment, body } = limit;
  _axis.crossVectors(_v, _axis).normalize();
  const own = inertia(segment, _axis),
    other = inertia(body, _axis);
  turn(segment, _axis, (excess * other) / (own + other));
  turn(body, _axis, (-excess * own) / (own + other));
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
