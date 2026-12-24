import * as THREE from 'three';

import { lerp } from '../core/math.ts';
import { RECOIL } from './defs.ts';
import type { WeaponEntry } from './runtime-types.ts';
import type { ViewOffset } from './sway.ts';

/** How the held gun kicks and settles. */
export class ViewRecoil {
  /** Rearward (m). */
  private travel: number = 0;
  rot: THREE.Vector3 = new THREE.Vector3();
  /** Rotation still to come. */
  private pool: THREE.Vector3 = new THREE.Vector3();
  private pendingTravel: number = 0;

  reset(): void {
    this.travel = 0;
    this.pendingTravel = 0;
    this.rot.set(0, 0, 0);
    this.pool.set(0, 0, 0);
  }

  /**
   * One shot: `rise`, `yaw` and `roll` (radians) and rearward `travel` (m).
   * Rotation queues into a rate-limited pool while linear travel applies on the next step
   * after existing travel decays, and exponential restabilization pulls both axes back to
   * zero — so rapid shots stack without overshoot or frame-rate drift.
   */
  kick(rise: number, yaw: number, roll: number, travel: number): void {
    this.pendingTravel += travel;
    this.pool.x += rise;
    this.pool.y += yaw;
    this.pool.z += roll;
  }

  step(w: WeaponEntry, ads: number, dt: number): void {
    const { recoil } = w.def;
    // Exact continuous-time integration so 30..240 FPS match on peak and sustained climb:
    // linear travel decays existing offset before adding the new shot; rotational drain solves
    // r' = -kr * r + u over td = min(dt, rotLen / maxRotRate) in closed form.
    const kz = recoil.pushFreq * RECOIL.restabilize;
    this.travel = this.travel * Math.exp(-kz * dt) + this.pendingTravel;
    this.pendingTravel = 0;
    // Keep sustained rearward recoil from pushing low-eye-relief sights into viewCamera.near.
    const maxPosZ = ads > 1e-4 ? lerp(0.04, Math.max(0.012, w.eyeRelief - 0.014), ads) : 0.04;
    if (this.travel > maxPosZ) this.travel = maxPosZ;

    const kr = recoil.freq * RECOIL.restabilize;
    this.rot.multiplyScalar(Math.exp(-kr * dt));
    const rotLen = this.pool.length();
    if (rotLen > 0) {
      const td = Math.min(dt, rotLen / RECOIL.maxRotRate);
      const f = Math.min(1, (RECOIL.maxRotRate * dt) / rotLen);
      const x = kr * td;
      const avgDecay = x > 1e-5 ? (1 - Math.exp(-x)) / x : 1 - 0.5 * x;
      const gain = avgDecay * Math.exp(-kr * (dt - td));
      this.rot.addScaledVector(this.pool, f * gain);
      this.pool.multiplyScalar(1 - f);
    }
  }

  add(offset: ViewOffset): void {
    offset.pz += this.travel;
    offset.rx += this.rot.x;
    offset.ry += this.rot.y;
    offset.rz += this.rot.z;
  }
}
