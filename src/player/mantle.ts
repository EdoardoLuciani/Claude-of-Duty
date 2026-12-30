/** Rooted mantle/vault detection requires a near-vertical face, a walkable lip and clear landing.
 * Once committed, follow the proven-clear curve without resweeping the climbed lip.
 * Failed detection leaves ordinary movement in control.
 */

import * as THREE from 'three';

import { clamp01, DEG, smootherstep, smoothstep } from '../core/math.ts';
import type { CharacterController } from '../physics/character.ts';
import type { PhysicsSystem } from '../physics/index.ts';
import { MOVE, STANCE } from './tuning.ts';

export const LEDGE_NONE = 0;
export const LEDGE_VAULT = 1; // over the obstacle, land on the far side
const LEDGE_MANTLE = 2; // up onto the top face
type LedgeKind = typeof LEDGE_NONE | typeof LEDGE_VAULT | typeof LEDGE_MANTLE;
interface LedgeResult {
  kind: LedgeKind;
  fast: boolean;
  /** Too low to cross upright: the climb is made crouched. */
  low: boolean;
  obstacleHeight: number;
  topY: number;
  landX: number;
  landY: number;
  landZ: number;
  /** The way across, which an assisted climb squares to the face. */
  dirX: number;
  dirZ: number;
  distance: number;
}

/** Radius of the lip probe, and how far past the face it drops. */
const LIP = 0.06;
/** Sideways offsets a landing tries, nearest first. */
const LAND_SHIFTS = [0, 0.1, -0.1, 0.2, -0.2] as const;
/** Heights over the feet that the lip probe drops from. */
const LIP_FROM = [MOVE.mantle.maxHeight + 0.35, 1] as const;
/** Clearance of the way across over the lip, for the frame that stands on a sill. */
const LIFT = 0.1;
/** Sideways offsets an assisted climb tries, nearest first. */
const ASSIST_SHIFTS = [0, 0.18, -0.18, 0.36, -0.36] as const;

export class LedgeProbe {
  physics: PhysicsSystem;
  // Preallocated query scratch — nothing here allocates per probe.
  _p0: THREE.Vector3 = new THREE.Vector3();
  _p1: THREE.Vector3 = new THREE.Vector3();
  _dir: THREE.Vector3 = new THREE.Vector3();
  /** Unit direction into the face the last probe met. */
  _faceFound: boolean = false;
  _faceX: number = 0;
  _faceZ: number = 0;
  _tier: number = 0;
  /** Last successful result. Reused; copy anything you keep. */
  result: LedgeResult = {
    kind: LEDGE_NONE,
    fast: false,
    low: false,
    obstacleHeight: 0,
    topY: 0,
    landX: 0,
    landY: 0,
    landZ: 0,
    dirX: 0,
    dirZ: 1,
    distance: 0,
  };

  constructor(physics: PhysicsSystem) {
    this.physics = physics;
  }

  /**
   * @param {object} c   the CharacterController (read-only here)
   * @param {number} fx  forward x (unit, horizontal)
   * @param {number} fz  forward z (unit, horizontal)
   * @param {boolean} assist also try square to the face and a little to either side, so an
   *   asked-for climb does not hang on the exact aim through a narrow opening
   * @returns {number} LEDGE_NONE | LEDGE_VAULT | LEDGE_MANTLE
   */
  probe(c: CharacterController, fx: number, fz: number, assist = false): LedgeKind {
    const { x, z } = c.position;
    const kind = this._probeAlong(c, x, z, fx, fz);
    if (kind !== LEDGE_NONE || !assist || !this._faceFound) return kind;
    const nx = this._faceX;
    const nz = this._faceZ;
    for (const shift of ASSIST_SHIFTS) {
      const found = this._probeAlong(c, x - nz * shift, z + nx * shift, nx, nz);
      if (found !== LEDGE_NONE) return found;
    }
    return LEDGE_NONE;
  }

  /** One crossing from beside the player, straight along (fx, fz). */
  _probeAlong(c: CharacterController, x: number, z: number, fx: number, fz: number): LedgeKind {
    this._faceFound = false;
    this._tier = c.position.y;
    // A plinth or a proud sill is the first step of a face: look over each to the next.
    for (let i = 0; i < 3; i++) {
      const below = this._tier;
      const kind = this._probeTier(c, x, z, fx, fz);
      if (kind !== LEDGE_NONE) return kind;
      if (this._tier <= below) break;
    }
    return LEDGE_NONE;
  }

  /** The lowest ledge above `_tier`, which moves up to that ledge when it leads nowhere. */
  _probeTier(c: CharacterController, x: number, z: number, fx: number, fz: number): LedgeKind {
    const phys = this.physics;
    const m = MOVE.mantle;
    const r = this.result;
    r.kind = LEDGE_NONE;

    const feetY = c.position.y;
    const radius = c.radius;
    const mask = phys.MASK.CHARACTER;
    const stand = STANCE.stand.height;
    const crouch = STANCE.crouch.height;

    // ---- 1. a face in front of us -------------------------------------
    // A short capsule at shin-to-chest height. Kept clear of the very bottom so
    // a kerb the step-offset already handles never reads as a ledge.
    const lo = this._tier + Math.max(0.14, m.minHeight * 0.5) + radius * 0.6;
    const hi = Math.max(lo, feetY + Math.min(m.maxHeight + 0.1, stand - 0.12));
    this._p0.set(x, lo, z);
    this._p1.set(x, hi, z);
    this._dir.set(fx, 0, fz);

    const wall = phys.capsuleCast(this._p0, this._p1, radius * 0.86, this._dir, m.reach, mask);
    if (!wall.hit) return LEDGE_NONE;
    // Must be a wall, not a ramp or a ceiling, and must face us.
    const { normal } = wall;
    if (Math.abs(normal.y) > 0.55) return LEDGE_NONE;
    if (normal.x * fx + normal.z * fz > -0.3) return LEDGE_NONE;
    if (!this._faceFound) {
      const flat = Math.hypot(normal.x, normal.z);
      this._faceFound = true;
      this._faceX = -normal.x / flat;
      this._faceZ = -normal.z / flat;
    }

    const wallDist = wall.distance;

    // ---- 2. find the lip ----------------------------------------------
    // Drop a fist-sized probe just past the face: wide enough to meet a handrail, and not so
    // deep that it reaches over one and finds the floor behind it. In mid-air the top of the
    // reach can lie above a lintel, so look again from lower down.
    const lipX = x + fx * (wallDist + radius * 0.86 + LIP);
    const lipZ = z + fz * (wallDist + radius * 0.86 + LIP);
    let topY = Infinity;
    for (const from of LIP_FROM) {
      this._p0.set(lipX, feetY + from, lipZ);
      this._dir.set(0, -1, 0);
      const top = phys.capsuleCast(this._p0, this._p0, LIP, this._dir, from + 0.4, mask);
      if (top.hit && top.normal.y >= 0.62) topY = top.point.y;
      if (topY <= feetY + m.maxHeight) break;
    }
    const obstacleHeight = topY - feetY;
    if (obstacleHeight < m.minHeight || obstacleHeight > m.maxHeight) return LEDGE_NONE;
    if (topY > this._tier) this._tier = topY + 0.01;

    // ---- 3. where do we end up? ----------------------------------------
    let kind: LedgeKind = LEDGE_NONE;
    let depth: number = m.landDepth;
    let landY = topY;

    // A deep top is stood on.
    const deepX = lipX + fx * depth;
    const deepZ = lipZ + fz * depth;
    const deep = phys.raycastCoords(deepX, topY + 0.35, deepZ, 0, -1, 0, 0.49, phys.MASK.WORLD);
    if (deep.hit && deep.normal.y > 0.6 && c.checkCapsule(deepX, topY + 0.02, deepZ, stand))
      kind = LEDGE_MANTLE;

    // Anything else is hopped, onto the first floor beyond it with room to stand: a railing's is
    // right behind it, a window's is past the wall and both sills. A balcony is barely wider than
    // the player, so the landing may settle to either side.
    let side = 0;
    for (let d = m.landDepth + 0.28; kind === LEDGE_NONE && d <= m.vaultDepth; d += 0.09)
      for (const shift of LAND_SHIFTS) {
        const overX = lipX + fx * d - fz * shift;
        const overZ = lipZ + fz * d + fx * shift;
        const floor = phys.raycastCoords(overX, topY + 0.3, overZ, 0, -1, 0, 2.7, phys.MASK.WORLD);
        if (!floor.hit || floor.normal.y < 0.55 || floor.point.y > topY - 0.14) continue;
        if (!c.checkCapsule(overX, floor.point.y + 0.02, overZ, stand)) continue;
        kind = LEDGE_VAULT;
        depth = d;
        side = shift;
        landY = floor.point.y;
        break;
      }

    // Nowhere to land, or too far down: climb onto the ledge itself, crouched under a lintel,
    // on top of whatever stands proud of it there.
    const over = topY + LIFT;
    if (kind === LEDGE_NONE) {
      depth = 0.24;
      const onX = lipX + fx * depth;
      const onZ = lipZ + fz * depth;
      if (!c.checkCapsule(onX, over, onZ, crouch)) return LEDGE_NONE;
      this._p0.set(onX, over + radius, onZ);
      this._dir.set(0, -1, 0);
      const rest = phys.capsuleCast(this._p0, this._p0, radius - 0.005, this._dir, LIFT, mask);
      if (rest.hit) landY = over - rest.distance;
      kind = LEDGE_MANTLE;
    }

    // The climb is not swept, so the whole way has to be open to a crouched body: up from where
    // the player is, which a lintel overhead stops, then across.
    const { x: atX, z: atZ } = c.position;
    this._p0.set(atX, feetY + radius, atZ);
    this._p1.set(atX, feetY + crouch - radius, atZ);
    this._dir.set(0, 1, 0);
    if (phys.capsuleCast(this._p0, this._p1, radius - 0.01, this._dir, over - feetY, mask).hit)
      return LEDGE_NONE;
    const landX = lipX + fx * depth - fz * side;
    const landZ = lipZ + fz * depth + fx * side;
    const travel = Math.hypot(landX - x, landZ - z);
    this._p0.set(x, over + radius, z);
    this._p1.set(x, over + crouch - radius, z);
    this._dir.set(landX - x, 0, landZ - z);
    if (phys.capsuleCast(this._p0, this._p1, radius - 0.01, this._dir, travel, mask).hit)
      return LEDGE_NONE;
    this._p1.y = over + stand - radius;
    r.low = phys.capsuleCast(this._p0, this._p1, radius - 0.01, this._dir, travel, mask).hit;

    r.kind = kind;
    r.fast = obstacleHeight <= m.autoVaultMax;
    r.obstacleHeight = obstacleHeight;
    r.topY = topY;
    r.landX = landX;
    r.landY = landY;
    r.landZ = landZ;
    r.dirX = fx;
    r.dirZ = fz;
    r.distance = wallDist;
    return kind;
  }
}

/**
 * The rooted climb. Evaluates a position on the curve plus the camera garnish
 * that sells it: a dip as the hands go up, a roll onto the leading shoulder and
 * a pull toward the wall at the top.
 */
export class MantleMotion {
  active: boolean = false;
  kind: LedgeKind = LEDGE_NONE;
  t: number = 0;
  duration: number = 0.6;
  startX: number = 0;
  startY: number = 0;
  startZ: number = 0;
  topY: number = 0;
  landX: number = 0;
  landY: number = 0;
  landZ: number = 0;
  fx: number = 0;
  fz: number = 1;
  side: number = 1;
  exitSpeed: number = 0;
  /** Output — written by `evaluate()`, read by the controller and camera. */
  px: number = 0;
  py: number = 0;
  pz: number = 0;
  camY: number = 0;
  camForward: number = 0;
  camPitch: number = 0;
  camRoll: number = 0;

  /** @param {object} ledge a LedgeProbe.result */
  begin(ledge: LedgeResult, c: CharacterController, side: number, speed: number): void {
    const m = MOVE.mantle;
    this.active = true;
    this.t = 0;
    this.kind = ledge.kind;
    this.startX = c.position.x;
    this.startY = c.position.y;
    this.startZ = c.position.z;
    this.topY = ledge.topY;
    this.landX = ledge.landX;
    this.landY = ledge.landY;
    this.landZ = ledge.landZ;
    this.fx = ledge.dirX;
    this.fz = ledge.dirZ;
    this.side = side;

    if (ledge.kind === LEDGE_VAULT) {
      this.duration = ledge.fast ? m.vaultTime : m.vaultTime * 1.45;
      this.exitSpeed = Math.max(2.6, speed * 0.88);
    } else if (ledge.fast) {
      this.duration = m.vaultTime * 1.12;
      this.exitSpeed = Math.max(1.8, speed * 0.72);
    } else {
      // Tall mantles are slower — the weight of hauling yourself up.
      const f = clamp01((ledge.obstacleHeight - m.autoVaultMax) / (m.maxHeight - m.autoVaultMax));
      this.duration = m.mantleTime + (m.highMantleTime - m.mantleTime) * f;
      this.exitSpeed = 1.35;
    }
    // Come to rest on a sill: there may be a storey of air beyond it.
    if (ledge.low && ledge.kind === LEDGE_MANTLE) this.exitSpeed = 0;
    this.evaluate(0);
  }

  end(): void {
    this.active = false;
    this.kind = LEDGE_NONE;
    this.camY = 0;
    this.camForward = 0;
    this.camPitch = 0;
    this.camRoll = 0;
  }

  get progress(): number {
    return clamp01(this.t / this.duration);
  }

  /** Advance and write the curve outputs. Returns true while still climbing. */
  step(dt: number): boolean {
    if (!this.active) return false;
    this.t += dt;
    this.evaluate(this.progress);
    return this.t < this.duration;
  }

  evaluate(u: number): void {
    if (this.kind === LEDGE_VAULT) this._evalVault(u);
    else this._evalMantle(u);
  }

  /** Up first, then in — the shape of pulling yourself onto a roof. */
  _evalMantle(u: number): void {
    const rise = smootherstep(0, 0.62, u);
    const settle = smootherstep(0.58, 1, u);
    const peak = this.topY + 0.06;
    let y = this.startY + (peak - this.startY) * rise;
    y += (this.landY - peak) * settle;

    // 18 % of the horizontal travel happens during the rise (hands reaching in),
    // the rest once the hips clear the lip.
    const lead = smoothstep(0, 0.62, u) * 0.18;
    const pull = smootherstep(0.42, 1, u) * 0.82;
    const h = clamp01(lead + pull);
    this.px = this.startX + (this.landX - this.startX) * h;
    this.pz = this.startZ + (this.landZ - this.startZ) * h;
    this.py = y;

    // Camera: dip as the arms load, ride up with a shoulder roll, tiny settle.
    const load = Math.sin(clamp01(u / 0.34) * Math.PI) * (1 - smoothstep(0.5, 1, u));
    this.camY = -0.075 * load + 0.03 * Math.sin(clamp01((u - 0.55) / 0.45) * Math.PI);
    this.camForward = 0.05 * Math.sin(u * Math.PI);
    this.camPitch = -5.2 * DEG * load + 2.1 * DEG * smoothstep(0.6, 1, u);
    this.camRoll = this.side * 3.2 * DEG * Math.sin(u * Math.PI);
  }

  /** A single low arc that carries momentum through — a hurdle, not a climb. */
  _evalVault(u: number): void {
    const h = smoothstep(0, 1, u);
    this.px = this.startX + (this.landX - this.startX) * h;
    this.pz = this.startZ + (this.landZ - this.startZ) * h;

    const clearance = this.topY + 0.14;
    this.py =
      this.startY +
      (clearance - this.startY) * smootherstep(0, 0.42, u) +
      (this.landY - clearance) * smootherstep(0.42, 1, u);

    const arc = Math.sin(u * Math.PI);
    this.camY = -0.045 * arc;
    this.camForward = 0.04 * arc;
    this.camPitch = -3.1 * DEG * arc;
    this.camRoll = this.side * 2.3 * DEG * arc;
  }
}
