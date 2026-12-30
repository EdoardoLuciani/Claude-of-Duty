import * as THREE from 'three';

import { TAU } from '../core/math.ts';
import { P } from './atlas.ts';
import type { FxSystem } from './index.ts';
import { resetSpawn, setSpawnColorRamp, setSpawnVelocity } from './particles.ts';
import { cone, V } from './util.ts';

/** Dust motes follow the camera; explosions and wrecks share a bounded smoke column pool. */

const MAX_EMITTERS = 24;

class Emitter {
  active: boolean = false;
  age: number = 0;
  acc: number = 0;
  declare x: number;
  declare y: number;
  declare z: number;
  declare o: ColumnOptions;
}

interface ColumnOptions {
  duration: number;
  /** Puffs per second. */
  rate: number;
  radius: number;
  rise: number;
  dark: number;
  life: number;
  growth: number;
}

/** Side of the cube of air kept full of motes, metres. */
const MOTE_BOX = 22;
const MOTE_LIFE = 9;

export class Ambience {
  emitters: Emitter[] = Array.from({ length: MAX_EMITTERS }, (): Emitter => new Emitter());
  moteAcc: number = 0;
  _fwd: THREE.Vector3 = new THREE.Vector3();
  _warm: number = 0;

  constructor(
    private readonly fx: FxSystem,
    private readonly moteCount: number
  ) {}

  _acquire(): Emitter {
    let oldest = this.emitters[0];
    for (const e of this.emitters) {
      if (!e.active) return e;
      if (e.age / e.o.duration > oldest.age / oldest.o.duration) oldest = e;
    }
    return oldest;
  }

  /** Finite-duration smoke column (explosions, burning wreck). */
  addColumn(x: number, y: number, z: number, o: ColumnOptions): void {
    const e = this._acquire();
    e.active = true;
    e.age = 0;
    e.acc = 0;
    e.x = x;
    e.y = y;
    e.z = z;
    e.o = o;
  }

  _puff(e: Emitter, dt: number): void {
    const fx = this.fx;
    const rng = fx.rng;
    const { radius: r, rise, dark: d } = e.o;
    cone(V, rng, 0, 1, 0, 0.6, 0.7);
    const s = resetSpawn(rng.float());
    s.x = e.x + rng.signed() * r * 0.6;
    s.y = e.y + rng.range(0, r * 0.4);
    s.z = e.z + rng.signed() * r * 0.6;
    s.vx = V.x * rise * 0.5 + rng.signed() * 0.25;
    s.vy = rise * rng.range(0.7, 1.25);
    s.vz = V.z * rise * 0.5 + rng.signed() * 0.25;
    s.tile = rng.float() < 0.5 ? P.SMOKE_A : P.SMOKE_B;
    s.size0 = r * rng.range(0.7, 1.2);
    s.size1 = r * e.o.growth * rng.range(0.8, 1.25);
    s.sizeCurve = 0.7;
    s.life = e.o.life * rng.range(0.75, 1.25);
    s.delay = -rng.float() * dt;
    s.drag = 0.75;
    s.gravity = 0.42; // buoyant, keeps accelerating upward
    s.rot = rng.float() * TAU;
    s.spin = rng.signed() * 0.35;
    setSpawnColorRamp(s, d, d * 0.97, d * 0.94, d * 1.9, d * 1.86, d * 1.8);
    s.alpha = rng.range(0.3, 0.55);
    s.alphaCurve = 1.7;
    s.soft = 0.8;
    s.turb = r * 0.5;
    s.turbFreq = 0.55;
    fx.emitLit(s);
  }

  _motes(dt: number, camera: THREE.Camera, sunFactor: number): void {
    const fx = this.fx;
    const rng = fx.rng;
    // Keep the population at `moteCount` by replacing what expires.
    // On the first couple of frames fill the volume in one go so the air is
    // never visibly empty when a shot is captured.
    let n;
    if (this._warm < 2) {
      this._warm++;
      n = this.moteCount;
    } else {
      this.moteAcc += (this.moteCount / MOTE_LIFE) * dt;
      n = Math.min(64, Math.floor(this.moteAcc));
      this.moteAcc -= n;
    }
    if (n <= 0) return;
    camera.getWorldDirection(this._fwd);
    const cx = camera.position.x + this._fwd.x * MOTE_BOX * 0.22;
    const cy = camera.position.y + this._fwd.y * MOTE_BOX * 0.1;
    const cz = camera.position.z + this._fwd.z * MOTE_BOX * 0.22;
    const half = MOTE_BOX * 0.5;
    const bright = 0.16 * sunFactor;
    for (let i = 0; i < n; i++) {
      const s = resetSpawn(rng.float());
      s.x = cx + rng.signed() * half;
      s.y = cy + rng.signed() * half * 0.42;
      s.z = cz + rng.signed() * half;
      setSpawnVelocity(s, rng.signed() * 0.09, rng.range(-0.05, 0.06), rng.signed() * 0.09);
      s.tile = P.MOTE;
      s.size0 = rng.range(0.0035, 0.011);
      s.size1 = s.size0;
      s.life = MOTE_LIFE * rng.range(0.55, 1.45);
      // Spread the first fill through the lifetime so they do not all die at
      // once and pulse the whole volume.
      s.delay = this._warm <= 2 ? -rng.float() * s.life * 0.95 : -rng.float() * dt;
      s.drag = 0.22;
      s.gravity = -0.02;
      const b = bright * rng.range(0.35, 1.5);
      setSpawnColorRamp(s, 1, 0.96, 0.9, 1, 0.94, 0.88);
      s.i0 = b;
      s.i1 = b * 0.6;
      s.alpha = rng.range(0.25, 0.7);
      s.alphaCurve = 1.1;
      s.soft = 0.05;
      s.turb = rng.range(0.05, 0.22);
      s.turbFreq = rng.range(0.15, 0.5);
      fx.emitMote(s);
    }
  }

  /** `sunFactor` scales the motes' glint: 1 is full daylight. */
  update(dt: number, camera: THREE.Camera, sunFactor: number): void {
    for (const e of this.emitters) {
      if (!e.active) continue;
      e.age += dt;
      if (e.age > e.o.duration) {
        e.active = false;
        continue;
      }
      e.acc += e.o.rate * dt;
      let guard = 8;
      while (e.acc >= 1 && guard-- > 0) {
        e.acc -= 1;
        this._puff(e, dt);
      }
    }

    this._motes(dt, camera, sunFactor);
  }
}
