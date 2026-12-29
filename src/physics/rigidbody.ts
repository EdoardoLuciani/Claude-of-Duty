/** Grenades and casings: spheres under semi-implicit Euler, with Coulomb friction,
 * restitution and sleep skipping. Every move is swept, so a body stops at a surface
 * and bounces there instead of being pushed back out of it.
 */

import * as THREE from 'three';

import { makeHitRecord } from './math.ts';
import { MASK, SURFACE_PROPS } from './surfaces.ts';

export interface RigidBodyOptions {
  radius: number;
  mass?: number;
  restitution?: number;
  friction?: number;
  linearDamping?: number;
  object3D?: THREE.Object3D | null;
  /** Called after every contact the body moved into, however gentle. */
  onImpact?:
    | ((
        body: RigidBody,
        px: number,
        py: number,
        pz: number,
        nx: number,
        ny: number,
        nz: number,
        speed: number
      ) => void)
    | null;
  position?: THREE.Vector3Like;
  quaternion?: THREE.Quaternion;
  velocity?: THREE.Vector3Like;
  angularVelocity?: THREE.Vector3Like;
}
type StaticCollisionWorld = Pick<import('./bvh.ts').StaticWorld, 'surface' | 'sweepCapsule'>;

export class RigidBody {
  declare radius: number;
  declare mass: number;
  declare restitution: number;
  declare friction: number;
  declare linearDamping: number;
  surface: number = 0;
  declare object3D: THREE.Object3D | null;
  declare onImpact: RigidBodyOptions['onImpact'];

  position: THREE.Vector3 = new THREE.Vector3();
  quaternion: THREE.Quaternion = new THREE.Quaternion();
  linearVelocity: THREE.Vector3 = new THREE.Vector3();
  angularVelocity: THREE.Vector3 = new THREE.Vector3();
  prevPosition: THREE.Vector3 = new THREE.Vector3();
  prevQuaternion: THREE.Quaternion = new THREE.Quaternion();
  sleeping: boolean = false;
  sleepTimer: number = 0;

  constructor(opts: RigidBodyOptions) {
    this.radius = opts.radius;

    this.mass = opts.mass ?? 1;
    this.restitution = opts.restitution ?? 0.25;
    this.friction = opts.friction ?? 0.6;
    /** Exponential air drag, 1/s. */
    this.linearDamping = opts.linearDamping ?? 0.16;

    this.object3D = opts.object3D ?? null;
    this.onImpact = opts.onImpact ?? null;

    if (opts.position) this.position.copy(opts.position);
    if (opts.quaternion) this.quaternion.copy(opts.quaternion);
    if (opts.velocity) this.linearVelocity.copy(opts.velocity);
    if (opts.angularVelocity) this.angularVelocity.copy(opts.angularVelocity);
    this.prevPosition.copy(this.position);
    this.prevQuaternion.copy(this.quaternion);
  }

  wake(): void {
    this.sleeping = false;
    this.sleepTimer = 0;
  }

  applyImpulse(ix: number, iy: number, iz: number, px: number, py: number, pz: number): void {
    this.wake();
    const im = 1 / this.mass;
    this.linearVelocity.x += ix * im;
    this.linearVelocity.y += iy * im;
    this.linearVelocity.z += iz * im;
    const rx = px - this.position.x,
      ry = py - this.position.y,
      rz = pz - this.position.z;
    const tx = ry * iz - rz * iy;
    const ty = rz * ix - rx * iz;
    const tz = rx * iy - ry * ix;
    const k = (2.5 * im) / (this.radius * this.radius); // solid sphere
    this.angularVelocity.x += k * tx;
    this.angularVelocity.y += k * ty;
    this.angularVelocity.z += k * tz;
  }
}

const REST_THRESHOLD = 0.55; // m/s below which restitution is suppressed
/** Slope, as rise over run, a body starts rolling down: lumpy steel, not a smooth ball. */
const ROLLING_RESISTANCE = 0.3;
const MAX_BOUNCES = 4; // per step
const SLEEP_SPEED = 0.1; // m/s
const SLEEP_TIME = 0.45;

export class RigidBodyWorld {
  declare world: StaticCollisionWorld;
  declare gravity: number;

  bodies: RigidBody[] = [];
  _hit: ReturnType<typeof makeHitRecord> = makeHitRecord();

  constructor(staticWorld: StaticCollisionWorld, gravity: number) {
    this.world = staticWorld;
    this.gravity = gravity;
  }

  add(body: RigidBody): RigidBody {
    this.bodies.push(body);
    return body;
  }

  remove(body: RigidBody): void {
    const i = this.bodies.indexOf(body);
    if (i >= 0) this.bodies.splice(i, 1);
  }

  clear(): void {
    this.bodies.length = 0;
  }

  /** Wake and shove everything inside a blast radius. */
  applyRadialImpulse(x: number, y: number, z: number, radius: number, strength: number): void {
    const r2 = radius * radius;
    for (const b of this.bodies) {
      const dx = b.position.x - x,
        dy = b.position.y - y,
        dz = b.position.z - z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > r2) continue;
      const d = Math.sqrt(d2) || 1e-4;
      const falloff = 1 - d / radius;
      const j = strength * falloff * falloff * b.mass;
      b.applyImpulse(
        (dx / d) * j,
        (dy / d) * j + j * 0.35,
        (dz / d) * j,
        b.position.x + dx * 0.05,
        b.position.y + dy * 0.05,
        b.position.z + dz * 0.05
      );
    }
  }

  step(dt: number): void {
    for (const b of this.bodies) if (!b.sleeping) this._stepBody(b, dt);
  }

  _stepBody(b: RigidBody, dt: number): void {
    b.prevPosition.copy(b.position);
    b.prevQuaternion.copy(b.quaternion);

    const { position: p, linearVelocity: v, radius: r } = b;
    v.y += this.gravity * dt;
    v.multiplyScalar(Math.exp(-b.linearDamping * dt));

    // Sweep to the hit, bounce, and carry on with the rest of the step: a body
    // rolling along the floor touches it every step.
    const hit = this._hit;
    let left = dt;
    for (let i = 0; i < MAX_BOUNCES && left > 0; i++) {
      const speed = v.length();
      const travel = speed * left;
      const blocked =
        speed > 0 &&
        this.world.sweepCapsule(
          p.x,
          p.y,
          p.z,
          p.x,
          p.y,
          p.z,
          r,
          v.x / speed,
          v.y / speed,
          v.z / speed,
          travel,
          MASK.DEBRIS,
          hit
        );
      const flown = blocked ? Math.max(0, hit.t - 0.002) / speed : left;
      p.addScaledVector(v, flown);
      left -= flown;
      if (blocked) this._bounce(b);
    }
    integrateQuaternion(b.quaternion, b.angularVelocity, dt);
    this._sleepCheck(b, dt);
  }

  _sleepCheck(b: RigidBody, dt: number): void {
    // Distance covered, not velocity: gravity keeps loading a body wedged in a gap.
    if (b.position.distanceTo(b.prevPosition) > SLEEP_SPEED * dt) {
      b.sleepTimer = 0;
      return;
    }
    b.sleepTimer += dt;
    if (b.sleepTimer <= SLEEP_TIME) return;
    b.sleeping = true;
    b.linearVelocity.set(0, 0, 0);
    b.angularVelocity.set(0, 0, 0);
  }

  /** Restitution, friction and rolling resistance at the swept contact in `_hit`. */
  _bounce(b: RigidBody): void {
    const { tri, px, py, pz, nx, ny, nz } = this._hit;
    const { linearVelocity: v, angularVelocity: w, radius: r } = b;
    const vn = v.x * nx + v.y * ny + v.z * nz;
    if (vn >= 0) return;
    const sp = SURFACE_PROPS[this.world.surface[tri]];
    const bounce = -vn > REST_THRESHOLD ? -vn * Math.sqrt(b.restitution * sp.restitution) : 0;
    const jn = bounce - vn;
    // Slip of the contact point, whose arm is the radius along -n.
    const tx = v.x - nx * vn - r * (w.y * nz - w.z * ny);
    const ty = v.y - ny * vn - r * (w.z * nx - w.x * nz);
    const tz = v.z - nz * vn - r * (w.x * ny - w.y * nx);
    const slip = Math.sqrt(tx * tx + ty * ty + tz * tz);
    // Impulses per unit mass: a solid sphere stops slipping after 2/7 of the slip,
    // unless the Coulomb limit comes first.
    const jt = slip > 1e-6 ? Math.min(2 / 7, (jn * Math.sqrt(b.friction * sp.friction)) / slip) : 0;
    const turn = 2.5 / r;
    v.x += nx * jn - tx * jt;
    v.y += ny * jn - ty * jt;
    v.z += nz * jn - tz * jt;
    w.x += turn * jt * (ny * tz - nz * ty);
    w.y += turn * jt * (nz * tx - nx * tz);
    w.z += turn * jt * (nx * ty - ny * tx);

    w.setLength(Math.max(0, w.length() - turn * ROLLING_RESISTANCE * jn));

    b.onImpact?.(b, px, py, pz, nx, ny, nz, -vn);
  }
}

const _deltaRotation = new THREE.Quaternion();
/** Exact rotation for a constant world-space angular velocity. */
function integrateQuaternion(q: THREE.Quaternion, w: THREE.Vector3, dt: number): void {
  const speed = w.length();
  if (speed === 0) return;
  const halfAngle = speed * dt * 0.5;
  const scale = Math.sin(halfAngle) / speed;
  _deltaRotation.set(w.x * scale, w.y * scale, w.z * scale, Math.cos(halfAngle));
  q.premultiply(_deltaRotation).normalize();
}
