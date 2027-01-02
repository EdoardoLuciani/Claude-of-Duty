import * as THREE from 'three';

import type { StaticWorld } from '../physics/static-world.ts';
import type { Streamed } from '../render/geometry.ts';
import { ATLAS_COLS } from './atlas.ts';

/** World-space box-projected decals: query nearby triangles, reject steep normals, clip against
 * six planes (Sutherland-Hodgman), then fan into a preallocated vertex ring.
 * Angular rejection prevents perpendicular smears; projector depth prevents bleed-through.
 * Fading is a function of time on the GPU, so the CPU touches a decal once.
 */

/** Scratch size: a triangle clipped by six planes has nine vertices, a few more after rounding. */
const MAX_POLY = 16;
/** Floats per vertex: position, normal, uv, then birth, 1/life, fade start and opacity. */
const STRIDE = 12;
// Hoisted so projecting a decal allocates nothing.
const FAN = [0, 0, 0];
/** Two triangles over a unit square, in half sizes. */
const QUAD = [-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1];
interface DecalSystemOptions {
  capacity: number;
  albedo: THREE.Texture;
}
interface DecalOptions {
  point: THREE.Vector3Like;
  normal: THREE.Vector3Like;
  size: number;
  tile: number;
  roll: number;
  life: number;
  fade: number;
  opacity: number;
  maxAngle: number;
  depth: number;
  flip: boolean;
  mask: number;
  world: StaticWorld;
  now: number;
}

export class DecalSystem implements Streamed {
  capacity: number;
  readonly array: Float32Array<ArrayBuffer>;
  readonly dirty = { from: Infinity, to: 0 };
  readonly albedo: THREE.Texture;
  /** Vertices to draw while any decal is alive. */
  count = 0;
  visible = false;
  vertsPerDecal: number = 36;
  cursor: number = 0;
  highWater: number = 0;
  expireAt: number = -Infinity;
  private readonly slotExpiry: Float64Array;
  // scratch (allocated once)
  _polyA: Float32Array = new Float32Array(MAX_POLY * 3);
  _polyB: Float32Array = new Float32Array(MAX_POLY * 3);

  /** Capacity comes from config.q.decalBudget. */
  constructor(o: DecalSystemOptions) {
    this.capacity = Math.max(8, o.capacity | 0);
    this.slotExpiry = new Float64Array(this.capacity);

    this.albedo = o.albedo;
    this.array = new Float32Array(this.capacity * this.vertsPerDecal * STRIDE);
  }

  /** Clip polygon `src`/`n` against plane axis (0..2) sign (+1/-1) limit. */
  _clip(
    src: Float32Array,
    n: number,
    dst: Float32Array,
    axis: number,
    sign: number,
    limit: number
  ): number {
    let m = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const ai = i * 3;
      const bi = j * 3;
      const av = src[ai + axis] * sign;
      const bv = src[bi + axis] * sign;
      const ain = av <= limit;
      const bin = bv <= limit;
      if (ain) {
        dst[m * 3] = src[ai];
        dst[m * 3 + 1] = src[ai + 1];
        dst[m * 3 + 2] = src[ai + 2];
        m++;
      }
      if (ain !== bin) {
        const t = (limit - av) / (bv - av);
        dst[m * 3] = src[ai] + (src[bi] - src[ai]) * t;
        dst[m * 3 + 1] = src[ai + 1] + (src[bi + 1] - src[ai + 1]) * t;
        dst[m * 3 + 2] = src[ai + 2] + (src[bi + 2] - src[ai + 2]) * t;
        m++;
      }
    }
    return m;
  }

  /** Project onto the supplied StaticWorld at point/normal. size and depth are metres;
   * roll is radians, life is seconds, fade is normalised age, maxAngle is degrees.
   * Reject steep faces; tile selects the atlas and flip mirrors it.
   */
  add(o: DecalOptions): void {
    const { world, size } = o;
    const hs = size * 0.5;
    const hd = o.depth;
    const p = o.point;
    const nz = o.normal;

    // ---- orthonormal basis around the impact normal ------------------------
    let nx = nz.x;
    let ny = nz.y;
    let nzz = nz.z;
    const nl = Math.hypot(nx, ny, nzz) || 1;
    nx /= nl;
    ny /= nl;
    nzz /= nl;
    // Roll reference: gravity-aligned on walls (so blood runs and gouges read
    // correctly), arbitrary on floors/ceilings.
    let ux = 0;
    let uy = 1;
    let uz = 0;
    if (Math.abs(ny) > 0.94) {
      ux = 1;
      uy = 0;
      uz = 0;
    }
    // tangent = normalize(up - n * dot(n,up)) then rolled about n
    const d = ux * nx + uy * ny + uz * nzz;
    let tx = ux - nx * d;
    let ty = uy - ny * d;
    let tz = uz - nzz * d;
    const tl = Math.hypot(tx, ty, tz);
    tx /= tl;
    ty /= tl;
    tz /= tl;
    const roll = o.roll;
    if (roll !== 0) {
      // Rodrigues rotation of t about n
      const c = Math.cos(roll);
      const s = Math.sin(roll);
      const cx = ny * tz - nzz * ty;
      const cy = nzz * tx - nx * tz;
      const cz = nx * ty - ny * tx;
      const rx = tx * c + cx * s;
      const ry = ty * c + cy * s;
      const rz = tz * c + cz * s;
      tx = rx;
      ty = ry;
      tz = rz;
    }
    // bitangent = n x t
    const bx = ny * tz - nzz * ty;
    const by = nzz * tx - nx * tz;
    const bz = nx * ty - ny * tx;

    const slot = this.cursor;
    this.cursor = (slot + 1) % this.capacity;
    let w = slot * this.vertsPerDecal; // write cursor, in vertices
    const limit = w + this.vertsPerDecal;

    const cosLimit = Math.cos((o.maxAngle * Math.PI) / 180);
    const A = this._polyA;
    const B = this._polyB;

    let wrote = 0;
    const rad = Math.max(hs, hd) * 1.5;
    const n = world.queryAabb(
      p.x - rad,
      p.y - rad,
      p.z - rad,
      p.x + rad,
      p.y + rad,
      p.z + rad,
      o.mask
    );
    const cand = world.candidates;
    const tpos = world.pos;
    const tnrm = world.nrm;
    for (let ci = 0; ci < n && w + 3 <= limit; ci++) {
      const tri = cand[ci];
      const tn = tri * 3;
      const fnx = tnrm[tn];
      const fny = tnrm[tn + 1];
      const fnz = tnrm[tn + 2];
      if (fnx * nx + fny * ny + fnz * nzz < cosLimit) continue;

      // to decal space
      const tp = tri * 9;
      let m = 3;
      for (let v = 0; v < 3; v++) {
        const dx = tpos[tp + v * 3] - p.x;
        const dy = tpos[tp + v * 3 + 1] - p.y;
        const dz = tpos[tp + v * 3 + 2] - p.z;
        A[v * 3] = dx * tx + dy * ty + dz * tz;
        A[v * 3 + 1] = dx * bx + dy * by + dz * bz;
        A[v * 3 + 2] = dx * nx + dy * ny + dz * nzz;
      }

      m = this._clip(A, m, B, 0, 1, hs);
      if (m < 3) continue;
      m = this._clip(B, m, A, 0, -1, hs);
      if (m < 3) continue;
      m = this._clip(A, m, B, 1, 1, hs);
      if (m < 3) continue;
      m = this._clip(B, m, A, 1, -1, hs);
      if (m < 3) continue;
      m = this._clip(A, m, B, 2, 1, hd);
      if (m < 3) continue;
      m = this._clip(B, m, A, 2, -1, hd);
      if (m < 3) continue;

      // fan, back to world space, lifted off the surface along its own normal
      const lift = 0.0016 + size * 0.004;
      for (let v = 1; v + 1 < m && w + 3 <= limit; v++) {
        FAN[1] = v;
        FAN[2] = v + 1;
        for (let q = 0; q < 3; q++) {
          const s = FAN[q] * 3;
          const lx = A[s];
          const ly = A[s + 1];
          const lz = A[s + 2];
          const wx = p.x + tx * lx + bx * ly + nx * lz + fnx * lift;
          const wy = p.y + ty * lx + by * ly + ny * lz + fny * lift;
          const wz = p.z + tz * lx + bz * ly + nzz * lz + fnz * lift;
          this._writePlace(w, wx, wy, wz, fnx, fny, fnz);
          this._writeUv(w, lx, ly, hs, o.tile, o.flip);
          w++;
          wrote++;
        }
      }
    }

    // Fallback: no static surface here (a dynamic body or actor), so lay a single quad on the plane.
    if (wrote === 0) {
      const lift = 0.004 + size * 0.01;
      for (let q = 0; q < 6; q++) {
        const lx = QUAD[q * 2] * hs;
        const ly = QUAD[q * 2 + 1] * hs;
        const wx = p.x + tx * lx + bx * ly + nx * lift;
        const wy = p.y + ty * lx + by * ly + ny * lift;
        const wz = p.z + tz * lx + bz * ly + nzz * lift;
        this._writePlace(w, wx, wy, wz, nx, ny, nzz);
        this._writeUv(w, lx, ly, hs, o.tile, o.flip);
        w++;
        wrote++;
      }
    }

    // Degenerate the rest of the slot so a shorter decal does not leave the
    // previous occupant's triangles behind.
    const life = Math.max(0.2, o.life);
    const birth = o.now;
    const start = slot * this.vertsPerDecal;
    for (let v = start; v < limit; v++) {
      if (v >= start + wrote) this._writePlace(v, 0, 0, 0, 0, 0, 0);
      const at = v * STRIDE + 8;
      this.array[at] = birth;
      this.array[at + 1] = 1 / life;
      this.array[at + 2] = o.fade;
      this.array[at + 3] = o.opacity;
    }

    this.dirty.from = Math.min(this.dirty.from, start * STRIDE);
    this.dirty.to = Math.max(this.dirty.to, limit * STRIDE);
    if (slot + 1 > this.highWater) this.highWater = slot + 1;
    const previous = this.slotExpiry[slot];
    const expires = (this.slotExpiry[slot] = birth + life);
    if (expires >= this.expireAt) this.expireAt = expires;
    else if (previous === this.expireAt) {
      // Evicting the longest-lived slot can make the batch finite again.
      this.expireAt = expires;
      for (let i = 0; i < this.highWater; i++)
        this.expireAt = Math.max(this.expireAt, this.slotExpiry[i]);
    }
  }

  _writePlace(
    w: number,
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number
  ): void {
    const { array } = this;
    const at = w * STRIDE;
    array[at] = x;
    array[at + 1] = y;
    array[at + 2] = z;
    array[at + 3] = nx;
    array[at + 4] = ny;
    array[at + 5] = nz;
  }

  _writeUv(w: number, lx: number, ly: number, hs: number, tile: number, flip: boolean): void {
    const tx = tile % ATLAS_COLS;
    const ty = Math.floor(tile / ATLAS_COLS);
    let u = lx / (2 * hs) + 0.5;
    const v = ly / (2 * hs) + 0.5;
    if (flip) u = 1 - u;
    this.array[w * STRIDE + 6] = (u + tx) / ATLAS_COLS;
    this.array[w * STRIDE + 7] = (v + ty) / ATLAS_COLS;
  }

  clear(): void {
    this.cursor = this.highWater = 0;
    this.expireAt = -Infinity;
    this.count = 0;
    this.visible = false;
  }

  flush(now: number): void {
    this.count = this.highWater * this.vertsPerDecal;
    this.visible = now < this.expireAt;
  }
}
