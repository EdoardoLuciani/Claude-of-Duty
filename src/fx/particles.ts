import { InterleavedBuffer } from 'three';

import { SCENE_LUX } from '../sky/atmosphere.ts';

/** Particles fly along a closed-form path, dv/dt = -kv + g, which the renderer evaluates on the
 * GPU. A spawn writes 32 floats to a bounded ring and only those upload; nothing is simulated
 * or read back here.
 */

const STRIDE = 32;
/** Additive recipe amplitude in cd/m² per unit of linear RGB. */
export const ADDITIVE_LUMINANCE_UNIT = 2.5;
/** Recipe amplitude for `luminance` cd/m², capped at `limit` scene units after the camera's gain
 * so a dark-adapted view does not white out. */
export const additiveIntensity = (luminance: number, limit: number, cameraGain: number): number =>
  Math.min(luminance, (limit * SCENE_LUX) / cameraGain) / ADDITIVE_LUMINANCE_UNIT;
/** This flag starts a sprite just past its fade-in, so a single-frame flame shows on its
 * birth frame. Applied in the shader: a birth-time offset is lost to float32 rounding
 * once the clock runs long. */
export const PARTICLE_FLAG_BORN_VISIBLE = 4;

// interleaved slot offsets
const O_PS = 0; // pos.xyz, size0
const O_VS = 4; // vel.xyz, size1
const O_LF = 8; // birth, 1/life, drag, gravity
const O_RT = 12; // rot0, spin, stretch, sizeCurve
const O_C0 = 16; // colour A rgb, intensity A
const O_C1 = 20; // colour B rgb, intensity B
const O_MS = 24; // tile, softness, alpha, alphaCurve
const O_EX = 28; // turbAmp, turbFreq, seed, flags

/** Reusable spawn descriptor — spawning must never allocate. */
export const SP = {
  x: 0,
  y: 0,
  z: 0,
  vx: 0,
  vy: 0,
  vz: 0,
  size0: 0.2,
  size1: 0.3,
  sizeCurve: 1,
  life: 1,
  delay: 0,
  drag: 1.4,
  gravity: 0,
  rot: 0,
  spin: 0,
  /** Velocity-aligned smear: length = size * (1 + stretch * speed). ~1 is one
   *  frame of motion blur at 60 Hz for a centimetre-scale sprite. */
  stretch: 0,
  r0: 1,
  g0: 1,
  b0: 1,
  i0: 1,
  r1: 1,
  g1: 1,
  b1: 1,
  i1: 0,
  tile: 0,
  soft: 0.4,
  alpha: 1,
  alphaCurve: 1,
  turb: 0,
  turbFreq: 1,
  seed: 0,
  flags: 0,
};

/** Shared scratch at its defaults. `seed`, in [0, 1), varies the particle's noise. */
export function resetSpawn(seed: number): typeof SP {
  const s = SP;
  s.x = s.y = s.z = 0;
  s.vx = s.vy = s.vz = 0;
  s.size0 = 0.2;
  s.size1 = 0.3;
  s.sizeCurve = 1;
  s.life = 1;
  s.delay = 0;
  s.drag = 1.4;
  s.gravity = 0;
  s.rot = 0;
  s.spin = 0;
  s.stretch = 0;
  s.r0 = s.g0 = s.b0 = 1;
  s.i0 = 1;
  s.r1 = s.g1 = s.b1 = 1;
  s.i1 = 0;
  s.tile = 0;
  s.soft = 0.4;
  s.alpha = 1;
  s.alphaCurve = 1;
  s.turb = 0;
  s.turbFreq = 1;
  s.seed = seed;
  s.flags = 0;
  return s;
}

export function setSpawnPosition(s: typeof SP, x: number, y: number, z: number): void {
  s.x = x;
  s.y = y;
  s.z = z;
}

export function setSpawnVelocity(s: typeof SP, x: number, y: number, z: number): void {
  s.vx = x;
  s.vy = y;
  s.vz = z;
}

export function setSpawnColorRamp(
  s: typeof SP,
  r0: number,
  g0: number,
  b0: number,
  r1: number,
  g1: number,
  b1: number
): void {
  s.r0 = r0;
  s.g0 = g0;
  s.b0 = b0;
  s.r1 = r1;
  s.g1 = g1;
  s.b1 = b1;
}

/** A fixed-capacity ring of particles, allocated once. */
export class ParticleLayer {
  readonly capacity: number;
  readonly array: Float32Array;
  readonly ibuf: InterleavedBuffer;
  /** Slots ever used: what the renderer draws while any particle is alive. */
  count = 0;
  visible = false;
  cursor: number = 0;
  expireAt: number = -1;
  _dirtyLo: number = Infinity;
  _dirtyHi: number = -Infinity;

  /** Capacity is a hard cap from config.q.particleBudget. */
  constructor(capacity: number) {
    this.capacity = Math.max(16, capacity | 0);
    this.array = new Float32Array(this.capacity * STRIDE);
    this.ibuf = new InterleavedBuffer(this.array, STRIDE);
  }

  /**
   * Write one particle. `s` is the shared {@link SP} descriptor — pass it after
   * resetSpawn() so nothing leaks between call sites.
   */
  emit(s: typeof SP, now: number): number {
    const i = this.cursor;
    this.cursor = (i + 1) % this.capacity;
    this.count = Math.max(this.count, i + 1);

    const a = this.array;
    const b = i * STRIDE;
    const birth = now + s.delay;

    a[b + O_PS] = s.x;
    a[b + O_PS + 1] = s.y;
    a[b + O_PS + 2] = s.z;
    a[b + O_PS + 3] = s.size0;

    a[b + O_VS] = s.vx;
    a[b + O_VS + 1] = s.vy;
    a[b + O_VS + 2] = s.vz;
    a[b + O_VS + 3] = s.size1;

    a[b + O_LF] = birth;
    a[b + O_LF + 1] = 1 / s.life;
    a[b + O_LF + 2] = s.drag;
    a[b + O_LF + 3] = s.gravity;

    a[b + O_RT] = s.rot;
    a[b + O_RT + 1] = s.spin;
    a[b + O_RT + 2] = s.stretch;
    a[b + O_RT + 3] = s.sizeCurve;

    a[b + O_C0] = s.r0;
    a[b + O_C0 + 1] = s.g0;
    a[b + O_C0 + 2] = s.b0;
    a[b + O_C0 + 3] = s.i0;

    a[b + O_C1] = s.r1;
    a[b + O_C1 + 1] = s.g1;
    a[b + O_C1 + 2] = s.b1;
    a[b + O_C1 + 3] = s.i1;

    a[b + O_MS] = s.tile;
    a[b + O_MS + 1] = s.soft;
    a[b + O_MS + 2] = s.alpha;
    a[b + O_MS + 3] = s.alphaCurve;

    a[b + O_EX] = s.turb;
    a[b + O_EX + 1] = s.turbFreq;
    a[b + O_EX + 2] = s.seed;
    a[b + O_EX + 3] = s.flags;

    if (i < this._dirtyLo) this._dirtyLo = i;
    if (i > this._dirtyHi) this._dirtyHi = i;
    const end = birth + s.life;
    if (end > this.expireAt) this.expireAt = end;
    return i;
  }

  /** Publish the dirty span. Call once per frame. */
  flush(now: number): void {
    if (this._dirtyHi >= this._dirtyLo) {
      const start = this._dirtyLo * STRIDE;
      const count = (this._dirtyHi - this._dirtyLo + 1) * STRIDE;
      this.ibuf.addUpdateRange(start, count);
      this.ibuf.needsUpdate = true;
      this._dirtyLo = Infinity;
      this._dirtyHi = -Infinity;
    }
    this.visible = now < this.expireAt;
  }
}
