/** Grenades and casings: spheres under semi-implicit Euler, with Coulomb friction,
 * restitution, positional correction and sleep skipping. A sphere touches at one
 * point, so its deepest contact resolves directly.
 */

import * as THREE from 'three';

import { closestPtPointTriangle, makeClosest, makeHitRecord } from './math.ts';
import { MASK, SURFACE_PROPS } from './surfaces.ts';

export interface RigidBodyOptions {
  radius: number;
  mass?: number;
  restitution?: number;
  friction?: number;
  linearDamping?: number;
  angularDamping?: number;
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
type StaticCollisionWorld = Pick<
  import('./bvh.ts').StaticWorld,
  'triCount' | 'surface' | 'candidates' | 'pos' | 'nrm' | 'queryAabb' | 'sweepCapsule'
>;

export class RigidBody {
  declare radius: number;
  declare mass: number;
  declare restitution: number;
  declare friction: number;
  declare linearDamping: number;
  declare angularDamping: number;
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
    this.angularDamping = opts.angularDamping ?? 0.5;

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

    // --- integrate velocity ---
    b.linearVelocity.y += this.gravity * dt;
    const ld = Math.exp(-b.linearDamping * dt);
    const ad = Math.exp(-b.angularDamping * dt);
    b.linearVelocity.multiplyScalar(ld);
    b.angularVelocity.multiplyScalar(ad);

    // --- Continuous pass -------------------------------------------------
    // A shell leaving the ejection port or a thrown grenade can travel further per
    // step than its own radius, so the discrete contact below could never see the
    // wall. Sweep the sphere first and clamp the step at the time of impact.
    const speed = b.linearVelocity.length();
    const travel = speed * dt;
    if (travel > b.radius && this.world.triCount > 0) {
      const inv = 1 / speed;
      const dx = b.linearVelocity.x * inv;
      const dy = b.linearVelocity.y * inv;
      const dz = b.linearVelocity.z * inv;
      const hit = this._hit;
      if (
        this.world.sweepCapsule(
          b.position.x,
          b.position.y,
          b.position.z,
          b.position.x,
          b.position.y,
          b.position.z,
          b.radius,
          dx,
          dy,
          dz,
          travel,
          MASK.DEBRIS,
          hit
        )
      ) {
        const adv = Math.max(0, hit.t - 0.002);
        b.position.x += dx * adv;
        b.position.y += dy * adv;
        b.position.z += dz * adv;
        // Reflect with restitution + tangential friction, and convert some of
        // the tangential slide into spin so it tumbles instead of skating.
        const sp = SURFACE_PROPS[this.world.surface[hit.tri]];
        const e = Math.sqrt(Math.max(0, b.restitution * sp.restitution));
        const mu = Math.sqrt(Math.max(0, b.friction * sp.friction));
        const vn =
          b.linearVelocity.x * hit.nx + b.linearVelocity.y * hit.ny + b.linearVelocity.z * hit.nz;
        if (vn < 0) {
          const tx = b.linearVelocity.x - hit.nx * vn;
          const ty = b.linearVelocity.y - hit.ny * vn;
          const tz = b.linearVelocity.z - hit.nz * vn;
          const keep = Math.max(0, 1 - mu * 0.5);
          b.linearVelocity.set(
            tx * keep - hit.nx * vn * e,
            ty * keep - hit.ny * vn * e,
            tz * keep - hit.nz * vn * e
          );
          const spin = Math.min(30, -vn * 2.5);
          b.angularVelocity.x += (hit.ny * tz - hit.nz * ty) * spin * 0.05;
          b.angularVelocity.y += (hit.nz * tx - hit.nx * tz) * spin * 0.05;
          b.angularVelocity.z += (hit.nx * ty - hit.ny * tx) * spin * 0.05;
          b.onImpact?.(b, hit.px, hit.py, hit.pz, hit.nx, hit.ny, hit.nz, -vn);
        }
        integrateQuaternion(b.quaternion, b.angularVelocity, dt);
        this._sleepCheck(b, dt);
        return;
      }
    }

    b.position.addScaledVector(b.linearVelocity, dt);
    integrateQuaternion(b.quaternion, b.angularVelocity, dt);
    this._contact(b);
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

  /** Resolve the deepest contact at the current pose. */
  _contact(b: RigidBody): void {
    const { pos, nrm, surface } = this.world;
    const { position: c, linearVelocity: v, angularVelocity: w, radius: r } = b;
    const n = this.world.queryAabb(
      c.x - r,
      c.y - r,
      c.z - r,
      c.x + r,
      c.y + r,
      c.z + r,
      MASK.DEBRIS
    );
    const { candidates } = this.world; // the query may have grown it
    let depth = 0,
      tri = -1;
    let nx = 0,
      ny = 0,
      nz = 0,
      px = 0,
      py = 0,
      pz = 0;

    for (let i = 0; i < n; i++) {
      const t = candidates[i];
      const p = t * 9;
      closestPtPointTriangle(
        c.x,
        c.y,
        c.z,
        pos[p],
        pos[p + 1],
        pos[p + 2],
        pos[p + 3],
        pos[p + 4],
        pos[p + 5],
        pos[p + 6],
        pos[p + 7],
        pos[p + 8],
        _cpt
      );
      const ex = c.x - _cpt.bx,
        ey = c.y - _cpt.by,
        ez = c.z - _cpt.bz;
      const d = Math.sqrt(ex * ex + ey * ey + ez * ez);
      if (r - d <= depth) continue;
      depth = r - d;
      tri = t;
      px = _cpt.bx;
      py = _cpt.by;
      pz = _cpt.bz;
      nx = nrm[t * 3];
      ny = nrm[t * 3 + 1];
      nz = nrm[t * 3 + 2];
      // Edges push along the separation, but never through the back of the triangle.
      if (d > 1e-6 && ex * nx + ey * ny + ez * nz >= 0.02 * d) {
        nx = ex / d;
        ny = ey / d;
        nz = ez / d;
      }
    }
    if (tri < 0) return;

    // Move out of the surface directly: correcting penetration through velocity
    // would keep a resting body from ever falling asleep.
    c.x += nx * depth;
    c.y += ny * depth;
    c.z += nz * depth;

    const vn = v.x * nx + v.y * ny + v.z * nz;
    if (vn >= 0) return;
    const sp = SURFACE_PROPS[surface[tri]];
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

/** Shared closest-point record; `closestPtPointTriangle` writes b* into it. */
const _cpt = makeClosest();
