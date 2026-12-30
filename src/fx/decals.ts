import * as THREE from 'three';
import { attribute, smoothstep, uniform } from 'three/tsl';
import { MeshStandardNodeMaterial } from 'three/webgpu';

import { samplePackedSurface } from '../core/packed-surface.ts';
import type { StaticWorld } from '../physics/bvh.ts';
import { ATLAS_COLS } from './atlas.ts';

/** World-space box-projected decals: query BVH triangles, reject steep normals, clip against
 * six planes (Sutherland-Hodgman), then fan into a preallocated vertex ring.
 * Angular rejection prevents perpendicular smears; projector depth prevents bleed-through.
 * One physical atlas material inherits world lighting/shadows; GPU lifetime fade avoids per-frame CPU work.
 */

/** Scratch size: a triangle clipped by six planes has nine vertices, a few more after rounding. */
const MAX_POLY = 16;
// Hoisted so projecting a decal allocates nothing.
const FAN = [0, 0, 0];
/** Two triangles over a unit square, in half sizes. */
const QUAD = [-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1];
interface DecalSystemOptions {
  capacity: number;
  albedo: THREE.Texture;
  normal: THREE.Texture;
  orm: THREE.Texture;
}
interface DecalOptions {
  point: THREE.Vector3;
  normal: THREE.Vector3;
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

export class DecalSystem {
  capacity: number;
  maxVerts: number;
  pos: Float32Array;
  nrm: Float32Array;
  uvs: Float32Array;
  dec: Float32Array;
  aPos: THREE.BufferAttribute;
  aNrm: THREE.BufferAttribute;
  aUv: THREE.BufferAttribute;
  aDec: THREE.BufferAttribute;
  geometry: THREE.BufferGeometry;
  uNow: ReturnType<typeof uniform<'float'>>;
  material: MeshStandardNodeMaterial;
  mesh: THREE.Mesh;
  vertsPerDecal: number = 36;
  cursor: number = 0;
  highWater: number = 0;
  expireAt: number = -Infinity;
  private readonly slotExpiry: Float64Array;
  // scratch (allocated once)
  _polyA: Float32Array = new Float32Array(MAX_POLY * 3);
  _polyB: Float32Array = new Float32Array(MAX_POLY * 3);
  _dirtyLo: number = Infinity;
  _dirtyHi: number = -Infinity;

  /** Capacity comes from config.q.decalBudget. */
  constructor(o: DecalSystemOptions) {
    this.capacity = Math.max(8, o.capacity | 0);
    this.slotExpiry = new Float64Array(this.capacity);
    this.maxVerts = this.capacity * this.vertsPerDecal;

    this.pos = new Float32Array(this.maxVerts * 3);
    this.nrm = new Float32Array(this.maxVerts * 3);
    this.uvs = new Float32Array(this.maxVerts * 2);
    this.dec = new Float32Array(this.maxVerts * 4);

    const g = new THREE.BufferGeometry();
    // Keep slot data resident between add()/flush() publications. Native WebGPU
    // animates fading through uNow, without an unconditional dynamic upload.
    this.aPos = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.StaticDrawUsage);
    this.aNrm = new THREE.BufferAttribute(this.nrm, 3).setUsage(THREE.StaticDrawUsage);
    this.aUv = new THREE.BufferAttribute(this.uvs, 2).setUsage(THREE.StaticDrawUsage);
    this.aDec = new THREE.BufferAttribute(this.dec, 4).setUsage(THREE.StaticDrawUsage);
    g.setAttribute('position', this.aPos);
    g.setAttribute('normal', this.aNrm);
    g.setAttribute('uv', this.aUv);
    g.setAttribute('aDecal', this.aDec);
    g.setDrawRange(0, 0);
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
    this.geometry = g;

    // Time-based fade driven entirely in the node graph: the CPU touches a
    // decal exactly once, when it is created. `aDecal` is (birth, 1/life, fade,
    // opacity); `uNow` is the current simulation time.
    this.uNow = uniform(0);
    const aDecal = attribute('aDecal', 'vec4');
    const age = this.uNow.sub(aDecal.x).mul(aDecal.y);
    const fade = aDecal.w.mul(smoothstep(aDecal.z, 1.0, age).oneMinus());

    const mat = new MeshStandardNodeMaterial({
      map: o.albedo,
      normalMap: o.normal,
      roughnessMap: o.orm,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -8,
      side: THREE.FrontSide,
      envMapIntensity: 0.85,
      normalScale: new THREE.Vector2(1.35, 1.35),
      alphaTest: 0.004,
    });
    samplePackedSurface(mat);
    mat.name = 'fx-decals';
    mat.opacityNode = fade;
    mat.maskNode = age.greaterThanEqual(0.0).and(age.lessThanEqual(1.0));
    this.material = mat;

    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.renderOrder = 4;
    this.mesh.name = 'fx-decals';
    this.mesh.receiveShadow = true;
    this.mesh.castShadow = false;
    this.mesh.visible = false;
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
          this.pos[w * 3] = wx;
          this.pos[w * 3 + 1] = wy;
          this.pos[w * 3 + 2] = wz;
          this.nrm[w * 3] = fnx;
          this.nrm[w * 3 + 1] = fny;
          this.nrm[w * 3 + 2] = fnz;
          this._writeUv(w, lx, ly, hs, o.tile, o.flip);
          w++;
          wrote++;
        }
      }
    }

    // Fallback: nothing in the BVH here (a dynamic body or actor), so lay a single quad on the plane.
    if (wrote === 0) {
      const lift = 0.004 + size * 0.01;
      for (let q = 0; q < 6; q++) {
        const lx = QUAD[q * 2] * hs;
        const ly = QUAD[q * 2 + 1] * hs;
        this.pos[w * 3] = p.x + tx * lx + bx * ly + nx * lift;
        this.pos[w * 3 + 1] = p.y + ty * lx + by * ly + ny * lift;
        this.pos[w * 3 + 2] = p.z + tz * lx + bz * ly + nzz * lift;
        this.nrm[w * 3] = nx;
        this.nrm[w * 3 + 1] = ny;
        this.nrm[w * 3 + 2] = nzz;
        this._writeUv(w, lx, ly, hs, o.tile, o.flip);
        w++;
        wrote++;
      }
    }

    // Degenerate the rest of the slot so a shorter decal does not leave the
    // previous occupant's triangles behind.
    const life = Math.max(0.2, o.life);
    const birth = o.now;
    for (let v = slot * this.vertsPerDecal; v < limit; v++) {
      if (v >= slot * this.vertsPerDecal + wrote) {
        this.pos[v * 3] = 0;
        this.pos[v * 3 + 1] = 0;
        this.pos[v * 3 + 2] = 0;
      }
      this.dec[v * 4] = birth;
      this.dec[v * 4 + 1] = 1 / life;
      this.dec[v * 4 + 2] = o.fade;
      this.dec[v * 4 + 3] = o.opacity;
    }

    if (slot < this._dirtyLo) this._dirtyLo = slot;
    if (slot > this._dirtyHi) this._dirtyHi = slot;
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

  _writeUv(w: number, lx: number, ly: number, hs: number, tile: number, flip: boolean): void {
    const tx = tile % ATLAS_COLS;
    const ty = Math.floor(tile / ATLAS_COLS);
    let u = lx / (2 * hs) + 0.5;
    const v = ly / (2 * hs) + 0.5;
    if (flip) u = 1 - u;
    this.uvs[w * 2] = (u + tx) / ATLAS_COLS;
    this.uvs[w * 2 + 1] = (v + ty) / ATLAS_COLS;
  }

  clear(): void {
    this.cursor = this.highWater = 0;
    this._dirtyLo = Infinity;
    this._dirtyHi = this.expireAt = -Infinity;
    this.geometry.setDrawRange(0, 0);
    this.mesh.visible = false;
  }

  flush(now: number): void {
    this.uNow.value = now;
    if (this._dirtyHi >= this._dirtyLo) {
      const vpd = this.vertsPerDecal;
      const start = this._dirtyLo * vpd;
      const count = (this._dirtyHi - this._dirtyLo + 1) * vpd;
      this.aPos.addUpdateRange(start * 3, count * 3);
      this.aPos.needsUpdate = true;
      this.aNrm.addUpdateRange(start * 3, count * 3);
      this.aNrm.needsUpdate = true;
      this.aUv.addUpdateRange(start * 2, count * 2);
      this.aUv.needsUpdate = true;
      this.aDec.addUpdateRange(start * 4, count * 4);
      this.aDec.needsUpdate = true;
      this._dirtyLo = Infinity;
      this._dirtyHi = -Infinity;
    }
    const verts = this.highWater * this.vertsPerDecal;
    this.geometry.setDrawRange(0, verts);
    this.mesh.visible = verts > 0 && now < this.expireAt;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}
