import { clamp } from '../../src/core/math.ts';
import {
  FACE_BYTES,
  FACES,
  HOURS,
  LEVELS,
  LOOKUP_BIAS,
  PAST_FALLOFF,
  PAST_LIMIT,
  PEAK_OFFSET,
  PEAK_STEPS,
  REACH_BITS,
  REACH_LEAST,
  REACH_MAX,
  SECTORS,
  SKY_AT,
  SKY_AZ,
  SKY_ROWS,
  SUN_AT,
} from '../../src/core/sky-transfer.ts';
import { RayTracer, type RayTree } from './transfer-ray-tree.ts';

/** Linear response of one probe face: irradiance per unit radiance of each sky sector, then per
 * unit sun beam at each hour. */
export const TERMS = SECTORS + HOURS;
const NORMAL_BIAS = 0.025;
const PATCH = 0.5;
const CLASSIFY_RAYS = 96;
const COARSE_RAYS = 384;
const FINE_RAYS = 1024;
// A room is lit through a few small openings, so it needs far more rays to find them.
const ROOM_RAYS = 8192;
const ROOM_SKY = 0.1;
const VIEW_RAYS = 1500;
const PAST_FLOOR_WEIGHT = 2 ** -PAST_LIMIT;

// Fast 2^(-x) lookup for x in [0, PAST_LIMIT): integer powers times 256-step linear fractional LUT.
const POW2_INT = Float64Array.from({ length: PAST_LIMIT + 1 }, (_, i): number => 2 ** -i);
const POW2_FRAC_STEPS = 256;
const POW2_FRAC = Float64Array.from(
  { length: POW2_FRAC_STEPS + 1 },
  (_, i): number => 2 ** (-i / POW2_FRAC_STEPS)
);
function pow2Neg(x: number): number {
  const i = Math.floor(x);
  const f = (x - i) * POW2_FRAC_STEPS;
  const k = Math.floor(f);
  return POW2_INT[i] * (POW2_FRAC[k] + (f - k) * (POW2_FRAC[k + 1] - POW2_FRAC[k]));
}

export interface Scene {
  tree: RayTree;
  normals: Float32Array;
  positions: Float32Array;
  /** Diffuse reflectance already divided by PI. */
  albedo: Float32Array;
  /** Level-space normal per triangle (3 floats), and 3-bit mask of axes with c^2 > 1e-4. */
  levelNormals: Float32Array;
  lobeMask: Uint8Array;
  /** Level space to world, rigid 4x4 column-major. */
  transform: Float64Array;
  origin: Int32Array;
  size: Int32Array;
  /** Where players can stand, in level space: minimum then maximum corner. */
  playable: Float64Array;
  /** Unit directions to the sun, one per hour. */
  sun: Float32Array;
  /** Precomputed inverse sun directions. */
  sunInv: Float64Array;
  /** Per triangle: projection axis, min U, min V, width and height in patches, first patch. */
  patches: Int32Array;
  /** How many of its four points are lit, for each patch and hour. */
  lit: Uint8Array;
  /** Per patch, 2 uint32 bitmasks of lit hours: [frontMask, backMask]. */
  litMask: Uint32Array;
  known: Uint8Array;
}

export interface Lattice {
  /** Sites which something visible or a character would read, then those in free space. */
  wanted: Uint8Array;
  /** The reach word of each wanted site. */
  reach: Uint32Array;
  /** Playable site indices scanned by viewer. */
  viewSites: Int32Array;
  /** Compacted wanted site indices scanned by classifier. */
  classifySites: Int32Array;
}

export interface Gather {
  sites: Uint32Array;
  /** Probe of each lattice site, or -1. */
  index: Int32Array;
  reach: Uint32Array;
  /** Per interior cell: 0 = no probes, 1 = all 8 probes clear of walls, 2 = general. */
  cellFlags: Uint8Array;
  /** What each probe face measures: direct light, then with one more bounce per pass. */
  direct: Float32Array;
  bounced: Float32Array;
  result: Float32Array;
  /** Visible fraction of the sky above each face's plane. */
  access: Float32Array;
  /** Probe order for last pass (dim probes first for load balance). */
  lastOrder: Int32Array;
  /** Encoded face records ready for serialization. */
  faces: Uint8Array;
}

interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

/** Invert a rigid/affine 4x4 column-major matrix into a 12-element 3x4 affine matrix. */
export function invertAffine(m: ArrayLike<number>): Float64Array {
  const m0 = m[0],
    m1 = m[1],
    m2 = m[2];
  const m4 = m[4],
    m5 = m[5],
    m6 = m[6];
  const m8 = m[8],
    m9 = m[9],
    m10 = m[10];
  const m12 = m[12],
    m13 = m[13],
    m14 = m[14];
  const c00 = m5 * m10 - m6 * m9;
  const c01 = m6 * m8 - m4 * m10;
  const c02 = m4 * m9 - m5 * m8;
  const invDet = 1 / (m0 * c00 + m1 * c01 + m2 * c02);
  const out = new Float64Array(12);
  out[0] = c00 * invDet;
  out[1] = (m2 * m9 - m1 * m10) * invDet;
  out[2] = (m1 * m6 - m2 * m5) * invDet;
  out[3] = c01 * invDet;
  out[4] = (m0 * m10 - m2 * m8) * invDet;
  out[5] = (m2 * m4 - m0 * m6) * invDet;
  out[6] = c02 * invDet;
  out[7] = (m1 * m8 - m0 * m9) * invDet;
  out[8] = (m0 * m5 - m1 * m4) * invDet;
  out[9] = -(out[0] * m12 + out[3] * m13 + out[6] * m14);
  out[10] = -(out[1] * m12 + out[4] * m13 + out[7] * m14);
  out[11] = -(out[2] * m12 + out[5] * m13 + out[8] * m14);
  return out;
}

/** From world space to lattice units, where a probe is a whole number. */
export function cellOf(scene: {
  transform: readonly number[] | Float64Array;
  origin: Int32Array;
}): <T extends Vec3Like>(x: number, y: number, z: number, out: T) => T {
  const inv = invertAffine(scene.transform);
  const i0 = inv[0],
    i1 = inv[1],
    i2 = inv[2];
  const i3 = inv[3],
    i4 = inv[4],
    i5 = inv[5];
  const i6 = inv[6],
    i7 = inv[7],
    i8 = inv[8];
  const i9 = inv[9] - scene.origin[0] - 0.5;
  const i10 = inv[10] - scene.origin[1] - 0.5;
  const i11 = inv[11] - scene.origin[2] - 0.5;
  return <T extends Vec3Like>(x: number, y: number, z: number, out: T): T => {
    out.x = i0 * x + i3 * y + i6 * z + i9;
    out.y = i1 * x + i4 * y + i7 * z + i10;
    out.z = i2 * x + i5 * y + i8 * z + i11;
    return out;
  };
}

/** Exact closest point on triangle ABC to point P (Ericson §5.1.5), written to out[off..off+2]. */
function closestPointOnTriangle(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
  px: number,
  py: number,
  pz: number,
  out: Float64Array,
  off: number
): void {
  const abx = bx - ax,
    aby = by - ay,
    abz = bz - az;
  const acx = cx - ax,
    acy = cy - ay,
    acz = cz - az;
  const apx = px - ax,
    apy = py - ay,
    apz = pz - az;

  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) {
    out[off] = ax;
    out[off + 1] = ay;
    out[off + 2] = az;
    return;
  }

  const bpx = px - bx,
    bpy = py - by,
    bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) {
    out[off] = bx;
    out[off + 1] = by;
    out[off + 2] = bz;
    return;
  }

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    out[off] = ax + v * abx;
    out[off + 1] = ay + v * aby;
    out[off + 2] = az + v * abz;
    return;
  }

  const cpx = px - cx,
    cpy = py - cy,
    cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) {
    out[off] = cx;
    out[off + 1] = cy;
    out[off + 2] = cz;
    return;
  }

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    out[off] = ax + w * acx;
    out[off + 1] = ay + w * acy;
    out[off + 2] = az + w * acz;
    return;
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    out[off] = bx + w * (cx - bx);
    out[off + 1] = by + w * (cy - by);
    out[off + 2] = bz + w * (cz - bz);
    return;
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  out[off] = ax + abx * v + acx * w;
  out[off + 1] = ay + aby * v + acy * w;
  out[off + 2] = az + abz * v + acz * w;
}

function morton2D(x: number, y: number): number {
  let a = x & 0xffff;
  let b = y & 0xffff;
  a = (a | (a << 8)) & 0x00ff00ff;
  a = (a | (a << 4)) & 0x0f0f0f0f;
  a = (a | (a << 2)) & 0x33333333;
  a = (a | (a << 1)) & 0x55555555;
  b = (b | (b << 8)) & 0x00ff00ff;
  b = (b | (b << 4)) & 0x0f0f0f0f;
  b = (b | (b << 2)) & 0x33333333;
  b = (b | (b << 1)) & 0x55555555;
  return a | (b << 1);
}

/** Equal-solid-angle directions, sorted into octants identically to the reference tracer. */
function sphereDirs(rays: number): Float64Array {
  const keys = new Int32Array(rays);
  const raw = new Float64Array(rays * 3);
  const order = new Int32Array(rays);
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < rays; i++) {
    const y = ((i + 0.5) * 2) / rays - 1;
    const a = i * golden;
    const r = Math.sqrt(1 - y * y);
    const x = r * Math.cos(a);
    const z = r * Math.sin(a);
    raw[3 * i] = x;
    raw[3 * i + 1] = y;
    raw[3 * i + 2] = z;
    keys[i] =
      (((x < 0 ? 4 : 0) + (y < 0 ? 2 : 0) + (z < 0 ? 1 : 0)) * 8 + Math.floor(4 * Math.abs(y))) *
        8 +
      Math.floor(8 * Math.abs(x));
    order[i] = i;
  }
  order.sort((a, b): number => keys[a] - keys[b]);
  const out = new Float64Array(rays * 3);
  for (let i = 0; i < rays; i++) {
    const src = 3 * order[i];
    out[3 * i] = raw[src];
    out[3 * i + 1] = raw[src + 1];
    out[3 * i + 2] = raw[src + 2];
  }
  return out;
}

/** Group directions by octant and 2D Morton curve for maximum spatial/kd-tree coherence. */
function mortonOrderOf(dirs: Float64Array): Int32Array {
  const rays = dirs.length / 3;
  const keys = new Int32Array(rays);
  const order = new Int32Array(rays);
  for (let i = 0; i < rays; i++) {
    const x = dirs[3 * i],
      y = dirs[3 * i + 1],
      z = dirs[3 * i + 2];
    const o = (x < 0 ? 4 : 0) + (y < 0 ? 2 : 0) + (z < 0 ? 1 : 0);
    const s = Math.abs(x) + Math.abs(y) + Math.abs(z);
    let u = Math.floor((Math.abs(x) / s) * 256);
    if (u > 255) u = 255;
    let v = Math.floor((Math.abs(y) / s) * 256);
    if (v > 255) v = 255;
    keys[i] = (o << 16) | morton2D(u, v);
    order[i] = i;
  }
  order.sort((a, b): number => keys[a] - keys[b]);
  return order;
}

function skySectorOf(dx: number, dy: number, dz: number): number {
  if (dy <= 0) return -1;
  let row = 0;
  while (dy > SKY_ROWS[row + 1]) row++;
  const az = Math.floor((Math.atan2(dz, dx) / (2 * Math.PI) + 0.5) * SKY_AZ) % SKY_AZ;
  return row * SKY_AZ + az;
}

class SharedRaySet {
  readonly count: number;
  readonly dx: Float64Array;
  readonly dy: Float64Array;
  readonly dz: Float64Array;
  readonly ix: Float64Array;
  readonly iy: Float64Array;
  readonly iz: Float64Array;
  readonly f0: Uint8Array;
  readonly f1: Uint8Array;
  readonly f2: Uint8Array;
  readonly g0: Float64Array;
  readonly g1: Float64Array;
  readonly g2: Float64Array;
  readonly sector: Int8Array;
  readonly octant: Uint8Array;
  /** Original j = 3*idx in sphereDirs to preserve exact deterministic neighbour hash. */
  readonly rayJ: Int32Array;
  readonly aboveCount: Int32Array;

  constructor(rays: number, axes: Float64Array) {
    const dirs = sphereDirs(rays);
    const order = mortonOrderOf(dirs);
    const area = (4 * Math.PI) / rays;
    this.count = rays;
    this.dx = new Float64Array(rays);
    this.dy = new Float64Array(rays);
    this.dz = new Float64Array(rays);
    this.ix = new Float64Array(rays);
    this.iy = new Float64Array(rays);
    this.iz = new Float64Array(rays);
    this.f0 = new Uint8Array(rays);
    this.f1 = new Uint8Array(rays);
    this.f2 = new Uint8Array(rays);
    this.g0 = new Float64Array(rays);
    this.g1 = new Float64Array(rays);
    this.g2 = new Float64Array(rays);
    this.sector = new Int8Array(rays);
    this.octant = new Uint8Array(rays);
    this.rayJ = new Int32Array(rays);
    this.aboveCount = new Int32Array(FACES);

    const a0x = axes[0],
      a0y = axes[1],
      a0z = axes[2];
    const a1x = axes[3],
      a1y = axes[4],
      a1z = axes[5];
    const a2x = axes[6],
      a2y = axes[7],
      a2z = axes[8];

    for (let i = 0; i < rays; i++) {
      const orig = order[i];
      const dx = dirs[3 * orig];
      const dy = dirs[3 * orig + 1];
      const dz = dirs[3 * orig + 2];
      this.dx[i] = dx;
      this.dy[i] = dy;
      this.dz[i] = dz;
      this.ix[i] = 1 / (dx || 1e-30);
      this.iy[i] = 1 / (dy || 1e-30);
      this.iz[i] = 1 / (dz || 1e-30);
      const c0 = dx * a0x + dy * a0y + dz * a0z;
      const c1 = dx * a1x + dy * a1y + dz * a1z;
      const c2 = dx * a2x + dy * a2y + dz * a2z;
      const f0 = c0 > 0 ? 1 : 0;
      const f1 = c1 > 0 ? 3 : 2;
      const f2 = c2 > 0 ? 5 : 4;
      this.f0[i] = f0;
      this.f1[i] = f1;
      this.f2[i] = f2;
      this.g0[i] = area * Math.abs(c0);
      this.g1[i] = area * Math.abs(c1);
      this.g2[i] = area * Math.abs(c2);
      this.sector[i] = skySectorOf(dx, dy, dz);
      this.octant[i] = (dx < 0 ? 4 : 0) | (dy < 0 ? 2 : 0) | (dz < 0 ? 1 : 0);
      this.rayJ[i] = 3 * orig;
      if (dy > 0) {
        this.aboveCount[f0]++;
        this.aboveCount[f1]++;
        this.aboveCount[f2]++;
      }
    }
  }
}

class SingleRaySet {
  readonly count: number;
  readonly dx: Float64Array;
  readonly dy: Float64Array;
  readonly dz: Float64Array;
  readonly ix: Float64Array;
  readonly iy: Float64Array;
  readonly iz: Float64Array;
  readonly gain: Float64Array;
  readonly sector: Int8Array;
  readonly octant: Uint8Array;
  readonly rayJ: Int32Array;
  readonly aboveCount: number;

  constructor(dirs: Float64Array, order: Int32Array, face: number, axes: Float64Array) {
    const total = dirs.length / 3;
    const area = (4 * Math.PI) / total;
    const a = 3 * (face >> 1);
    const ax = axes[a],
      ay = axes[a + 1],
      az = axes[a + 2];
    const positive = (face & 1) !== 0;

    let count = 0;
    for (let i = 0; i < total; i++) {
      const c = dirs[3 * i] * ax + dirs[3 * i + 1] * ay + dirs[3 * i + 2] * az;
      if (positive ? c > 0 : c <= 0) count++;
    }
    this.count = count;
    this.dx = new Float64Array(count);
    this.dy = new Float64Array(count);
    this.dz = new Float64Array(count);
    this.ix = new Float64Array(count);
    this.iy = new Float64Array(count);
    this.iz = new Float64Array(count);
    this.gain = new Float64Array(count);
    this.sector = new Int8Array(count);
    this.octant = new Uint8Array(count);
    this.rayJ = new Int32Array(count);

    let k = 0;
    let above = 0;
    for (let idx = 0; idx < total; idx++) {
      const i = order[idx];
      const dx = dirs[3 * i];
      const dy = dirs[3 * i + 1];
      const dz = dirs[3 * i + 2];
      const c = dx * ax + dy * ay + dz * az;
      if (!(positive ? c > 0 : c <= 0)) continue;
      this.dx[k] = dx;
      this.dy[k] = dy;
      this.dz[k] = dz;
      this.ix[k] = 1 / (dx || 1e-30);
      this.iy[k] = 1 / (dy || 1e-30);
      this.iz[k] = 1 / (dz || 1e-30);
      this.gain[k] = area * Math.abs(c);
      this.sector[k] = skySectorOf(dx, dy, dz);
      this.octant[k] = (dx < 0 ? 4 : 0) | (dy < 0 ? 2 : 0) | (dz < 0 ? 1 : 0);
      this.rayJ[k] = 3 * i;
      if (dy > 0) above++;
      k++;
    }
    this.aboveCount = above;
  }
}

class RayBank {
  readonly shared: SharedRaySet;
  readonly single: SingleRaySet[];

  constructor(rays: number, axes: Float64Array) {
    this.shared = new SharedRaySet(rays, axes);
    const halfDirs = sphereDirs(rays / 2);
    const halfOrder = mortonOrderOf(halfDirs);
    this.single = [
      new SingleRaySet(halfDirs, halfOrder, 0, axes),
      new SingleRaySet(halfDirs, halfOrder, 1, axes),
      new SingleRaySet(halfDirs, halfOrder, 2, axes),
      new SingleRaySet(halfDirs, halfOrder, 3, axes),
      new SingleRaySet(halfDirs, halfOrder, 4, axes),
      new SingleRaySet(halfDirs, halfOrder, 5, axes),
    ];
  }
}

/** Project each triangle's bounding rectangle onto its dominant axis, in patches. */
export function layoutPatches(
  positions: Float32Array,
  normals: Float32Array
): [Int32Array, number] {
  const triCount = normals.length / 3;
  const layout = new Int32Array(triCount * 6);
  let count = 0;
  for (let t = 0; t < triCount; t++) {
    const n3 = 3 * t;
    const anx = Math.abs(normals[n3]);
    const any = Math.abs(normals[n3 + 1]);
    const anz = Math.abs(normals[n3 + 2]);
    const axis = anx >= any ? (anx >= anz ? 0 : 2) : any >= anz ? 1 : 2;
    const ka = (axis + 1) % 3;
    const kb = (axis + 2) % 3;
    const p9 = 9 * t;
    const a0 = positions[p9 + ka],
      a1 = positions[p9 + 3 + ka],
      a2 = positions[p9 + 6 + ka];
    const b0 = positions[p9 + kb],
      b1 = positions[p9 + 3 + kb],
      b2 = positions[p9 + 6 + kb];
    const amin = a0 < a1 ? (a0 < a2 ? a0 : a2) : a1 < a2 ? a1 : a2;
    const amax = a0 > a1 ? (a0 > a2 ? a0 : a2) : a1 > a2 ? a1 : a2;
    const bmin = b0 < b1 ? (b0 < b2 ? b0 : b2) : b1 < b2 ? b1 : b2;
    const bmax = b0 > b1 ? (b0 > b2 ? b0 : b2) : b1 > b2 ? b1 : b2;
    const u0 = Math.floor(amin * 2);
    const u1 = Math.floor(amax * 2) + 1;
    const v0 = Math.floor(bmin * 2);
    const v1 = Math.floor(bmax * 2) + 1;
    const o = 6 * t;
    layout[o] = axis;
    layout[o + 1] = u0;
    layout[o + 2] = v0;
    layout[o + 3] = u1 - u0;
    layout[o + 4] = v1 - v0;
    layout[o + 5] = count;
    count += (u1 - u0) * (v1 - v0);
  }
  return [layout, count];
}

/** The probes a receiver interpolates, and their weights: the lookup of `volumeLight` in
 * `src/render/sky-transfer.ts`, without its repeated sites or its drop through open air. Returns
 * how many it found. */
export function probeLookup(
  [w, h, d]: Int32Array,
  index: Int32Array,
  reach: Uint32Array
): (cell: Vec3Like, probes: Int32Array, weights: Float64Array) => number {
  const at = new Float64Array(3);
  return ({ x, y, z }, probes, weights): number => {
    const cx = Math.floor(x),
      cy = Math.floor(y),
      cz = Math.floor(z);
    at[0] = x - cx;
    at[1] = y - cy;
    at[2] = z - cz;
    let count = 0;
    for (let k = 0; k < 8; k++) {
      const px = cx + (k & 1),
        py = cy + ((k >> 1) & 1),
        pz = cz + (k >> 2);
      if (px < 0 || py < 0 || pz < 0 || px >= w || py >= h || pz >= d) continue;
      const probe = index[(pz * h + py) * w + px];
      if (probe < 0) continue;
      let weight = 1,
        past = 0;
      for (let a = 0; a < 3; a++) {
        const up = (k >> a) & 1,
          bits = (reach[probe] >>> (REACH_BITS * (2 * a + 1 - up))) & REACH_MAX,
          distance = Math.abs(at[a] - up);
        weight *= 1 - distance;
        past = Math.max(
          past,
          (distance * (REACH_MAX - 1)) / Math.max(REACH_MAX - bits, REACH_LEAST)
        );
      }
      probes[count] = probe;
      weights[count++] = weight * 2 ** -clamp(PAST_FALLOFF * (past - 1), 0, PAST_LIMIT);
    }
    return count;
  };
}

/** Look around from every site at eye height above a floor, and mark the probes that lighting
 * the view, or a character standing there, would read. */
export function runViewer(scene: Scene, lattice: Lattice, startIdx: number, endIdx: number): void {
  const { normals, size, origin, transform } = scene;
  const { wanted, viewSites } = lattice;
  const w = size[0],
    h = size[1],
    d = size[2];
  const ox = origin[0],
    oy = origin[1],
    oz = origin[2];
  const m0 = transform[0],
    m1 = transform[1],
    m2 = transform[2];
  const m4 = transform[4],
    m5 = transform[5],
    m6 = transform[6];
  const m8 = transform[8],
    m9 = transform[9],
    m10 = transform[10];
  const m12 = transform[12],
    m13 = transform[13],
    m14 = transform[14];

  const inv = invertAffine(transform);
  const i0 = inv[0],
    i1 = inv[1],
    i2 = inv[2];
  const i3 = inv[3],
    i4 = inv[4],
    i5 = inv[5];
  const i6 = inv[6],
    i7 = inv[7],
    i8 = inv[8];
  const i9 = inv[9] - ox - 0.5;
  const i10 = inv[10] - oy - 0.5;
  const i11 = inv[11] - oz - 0.5;

  const tracer = new RayTracer(scene.tree);
  const rawDirs = sphereDirs(VIEW_RAYS);
  const order = mortonOrderOf(rawDirs);
  const dxA = new Float64Array(VIEW_RAYS);
  const dyA = new Float64Array(VIEW_RAYS);
  const dzA = new Float64Array(VIEW_RAYS);
  const ixA = new Float64Array(VIEW_RAYS);
  const iyA = new Float64Array(VIEW_RAYS);
  const izA = new Float64Array(VIEW_RAYS);
  const octA = new Uint8Array(VIEW_RAYS);
  for (let j = 0; j < VIEW_RAYS; j++) {
    const src = 3 * order[j];
    const dx = rawDirs[src],
      dy = rawDirs[src + 1],
      dz = rawDirs[src + 2];
    dxA[j] = dx;
    dyA[j] = dy;
    dzA[j] = dz;
    ixA[j] = 1 / (dx || 1e-30);
    iyA[j] = 1 / (dy || 1e-30);
    izA[j] = 1 / (dz || 1e-30);
    octA[j] = (dx < 0 ? 4 : 0) | (dy < 0 ? 2 : 0) | (dz < 0 ? 1 : 0);
  }

  for (let idx = startIdx; idx < endIdx; idx++) {
    const site = viewSites[idx];
    const x = site % w;
    const rem = (site - x) / w;
    const y = rem % h;
    const z = (rem - y) / h;
    const lx = ox + 0.5 + x;
    const ly = oy + 0.5 + y;
    const lz = oz + 0.5 + z;
    const px = m0 * lx + m4 * ly + m8 * lz + m12;
    const py = m1 * lx + m5 * ly + m9 * lz + m13;
    const pz = m2 * lx + m6 * ly + m10 * lz + m14;

    if (!tracer.firstHit(px, py, pz, 0, -1, 0, 1e30, -1, 1e30, 2)) continue;
    if (tracer.hitBack || tracer.hitDist < 1) continue;
    tracer.setOrigin(px, py, pz);

    for (let dz = -1; dz <= 1; dz++) {
      const mz = z + dz;
      if (mz < 0 || mz >= d) continue;
      for (let dy = -2; dy <= 1; dy++) {
        const my = y + dy;
        if (my < 0 || my >= h) continue;
        const rowOff = (mz * h + my) * w;
        for (let dx = -1; dx <= 1; dx++) {
          const mx = x + dx;
          if (mx >= 0 && mx < w && wanted[rowOff + mx] === 0) wanted[rowOff + mx] = 1;
        }
      }
    }

    for (let j = 0; j < VIEW_RAYS; j++) {
      tracer.setOctant(octA[j]);
      const dx = dxA[j],
        dy = dyA[j],
        dz = dzA[j];
      if (!tracer.firstHitOrigin(dx, dy, dz, ixA[j], iyA[j], izA[j]) || tracer.hitBack) continue;
      const n = 3 * tracer.hitTri;
      const dist = tracer.hitDist;
      const hx = px + dist * dx + LOOKUP_BIAS * normals[n];
      const hy = py + dist * dy + LOOKUP_BIAS * normals[n + 1];
      const hz = pz + dist * dz + LOOKUP_BIAS * normals[n + 2];
      const qx = Math.floor(i0 * hx + i3 * hy + i6 * hz + i9);
      const qy = Math.floor(i1 * hx + i4 * hy + i7 * hz + i10);
      const qz = Math.floor(i2 * hx + i5 * hy + i8 * hz + i11);
      for (let k = 0; k < 8; k++) {
        const mx = qx + (k & 1);
        const my = qy + ((k >> 1) & 1);
        const mz = qz + (k >> 2);
        if (mx >= 0 && my >= 0 && mz >= 0 && mx < w && my < h && mz < d) {
          const wi = (mz * h + my) * w + mx;
          if (wanted[wi] === 0) wanted[wi] = 1;
        }
      }
    }
  }
}

/** Keep the wanted sites in free space, and measure their reach. */
export function runClassifier(
  scene: Scene,
  lattice: Lattice,
  startIdx: number,
  endIdx: number
): void {
  const { size, origin, transform } = scene;
  const { wanted, reach, classifySites } = lattice;
  const w = size[0],
    h = size[1];
  const ox = origin[0],
    oy = origin[1],
    oz = origin[2];
  const m0 = transform[0],
    m1 = transform[1],
    m2 = transform[2];
  const m4 = transform[4],
    m5 = transform[5],
    m6 = transform[6];
  const m8 = transform[8],
    m9 = transform[9],
    m10 = transform[10];
  const m12 = transform[12],
    m13 = transform[13],
    m14 = transform[14];

  const tracer = new RayTracer(scene.tree);
  const dirs = sphereDirs(CLASSIFY_RAYS);
  const ixArr = new Float64Array(CLASSIFY_RAYS);
  const iyArr = new Float64Array(CLASSIFY_RAYS);
  const izArr = new Float64Array(CLASSIFY_RAYS);
  for (let j = 0; j < CLASSIFY_RAYS; j++) {
    ixArr[j] = 1 / (dirs[3 * j] || 1e-30);
    iyArr[j] = 1 / (dirs[3 * j + 1] || 1e-30);
    izArr[j] = 1 / (dirs[3 * j + 2] || 1e-30);
  }

  const fdx = new Float64Array(FACES);
  const fdy = new Float64Array(FACES);
  const fdz = new Float64Array(FACES);
  const fix = new Float64Array(FACES);
  const fiy = new Float64Array(FACES);
  const fiz = new Float64Array(FACES);
  const axes = [m0, m1, m2, m4, m5, m6, m8, m9, m10];
  for (let face = 0; face < FACES; face++) {
    const a = 3 * (face >> 1);
    const s = face & 1 ? 1 : -1;
    fdx[face] = s * axes[a];
    fdy[face] = s * axes[a + 1];
    fdz[face] = s * axes[a + 2];
    fix[face] = 1 / (fdx[face] || 1e-30);
    fiy[face] = 1 / (fdy[face] || 1e-30);
    fiz[face] = 1 / (fdz[face] || 1e-30);
  }
  const backLimit = CLASSIFY_RAYS >> 2;

  for (let idx = startIdx; idx < endIdx; idx++) {
    const site = classifySites[idx];
    const x = site % w;
    const rem = (site - x) / w;
    const y = rem % h;
    const z = (rem - y) / h;
    const lx = ox + 0.5 + x;
    const ly = oy + 0.5 + y;
    const lz = oz + 0.5 + z;
    const px = m0 * lx + m4 * ly + m8 * lz + m12;
    const py = m1 * lx + m5 * ly + m9 * lz + m13;
    const pz = m2 * lx + m6 * ly + m10 * lz + m14;

    tracer.setOrigin(px, py, pz);
    let back = 0;
    for (let j = 0; j < CLASSIFY_RAYS; j++) {
      if (
        tracer.firstHitOrigin(
          dirs[3 * j],
          dirs[3 * j + 1],
          dirs[3 * j + 2],
          ixArr[j],
          iyArr[j],
          izArr[j]
        ) &&
        tracer.hitBack
      ) {
        back++;
        if (back > backLimit) break;
      }
    }
    if (back > backLimit) {
      wanted[site] = 0;
      continue;
    }
    let word = 0;
    for (let face = 0; face < FACES; face++) {
      if (
        tracer.firstHitOrigin(
          fdx[face],
          fdy[face],
          fdz[face],
          fix[face],
          fiy[face],
          fiz[face],
          1.01
        )
      ) {
        word |= (REACH_MAX - Math.round((REACH_MAX - 1) * tracer.hitDist)) << (REACH_BITS * face);
      }
    }
    reach[site] = word;
  }
}

class LinkRecord {
  readonly probe: number;
  readonly sources: Int32Array;
  readonly received: Float32Array;

  constructor(probe: number, sources: Int32Array, received: Float32Array) {
    this.probe = probe;
    this.sources = sources;
    this.received = received;
  }
}

/** Gather the light arriving at a probe. A hit reflects the sun on its patch, plus whatever the
 * previous pass measured at a probe beside it: each pass adds one bounce. The first passes share
 * their rays, so only `measure` traces them. */
export class ProbeGatherer {
  private readonly scene: Scene;
  private readonly gather: Gather;
  private readonly tracer: RayTracer;
  private readonly coarse: RayBank;
  private readonly fine: RayBank;
  private readonly room: RayBank;

  private readonly w: number;
  private readonly h: number;
  private readonly d: number;
  private readonly ox: number;
  private readonly oy: number;
  private readonly oz: number;

  private readonly m0: number;
  private readonly m1: number;
  private readonly m2: number;
  private readonly m4: number;
  private readonly m5: number;
  private readonly m6: number;
  private readonly m8: number;
  private readonly m9: number;
  private readonly m10: number;
  private readonly m12: number;
  private readonly m13: number;
  private readonly m14: number;

  private readonly i0: number;
  private readonly i1: number;
  private readonly i2: number;
  private readonly i3: number;
  private readonly i4: number;
  private readonly i5: number;
  private readonly i6: number;
  private readonly i7: number;
  private readonly i8: number;
  private readonly i9: number;
  private readonly i10: number;
  private readonly i11: number;

  private readonly sum = new Float64Array(FACES * TERMS);
  private readonly seen = new Int32Array(FACES);
  private readonly above = new Int32Array(FACES);
  private readonly probes = new Int32Array(8);
  private readonly weights = new Float64Array(8);
  private readonly patchPoints = new Float64Array(12);

  // L1-resident open-addressing hash table for source slots (avoids 2.5MB/worker array thrashing).
  private htMask = 4095;
  private htKeys = new Int32Array(4096).fill(-1);
  private htVals = new Int32Array(4096);
  private htUsed = new Int32Array(4096);
  private sources = new Int32Array(4096);
  private received = new Float64Array(4096 * FACES);
  private found = 0;

  private readonly measured: LinkRecord[] = [];

  constructor(scene: Scene, gather: Gather) {
    this.scene = scene;
    this.gather = gather;
    this.tracer = new RayTracer(scene.tree);

    const t = scene.transform;
    this.m0 = t[0];
    this.m1 = t[1];
    this.m2 = t[2];
    this.m4 = t[4];
    this.m5 = t[5];
    this.m6 = t[6];
    this.m8 = t[8];
    this.m9 = t[9];
    this.m10 = t[10];
    this.m12 = t[12];
    this.m13 = t[13];
    this.m14 = t[14];

    const axes = new Float64Array(9);
    axes[0] = t[0];
    axes[1] = t[1];
    axes[2] = t[2];
    axes[3] = t[4];
    axes[4] = t[5];
    axes[5] = t[6];
    axes[6] = t[8];
    axes[7] = t[9];
    axes[8] = t[10];

    this.coarse = new RayBank(COARSE_RAYS, axes);
    this.fine = new RayBank(FINE_RAYS, axes);
    this.room = new RayBank(ROOM_RAYS, axes);

    this.w = scene.size[0];
    this.h = scene.size[1];
    this.d = scene.size[2];
    this.ox = scene.origin[0];
    this.oy = scene.origin[1];
    this.oz = scene.origin[2];

    const inv = invertAffine(t);
    this.i0 = inv[0];
    this.i1 = inv[1];
    this.i2 = inv[2];
    this.i3 = inv[3];
    this.i4 = inv[4];
    this.i5 = inv[5];
    this.i6 = inv[6];
    this.i7 = inv[7];
    this.i8 = inv[8];
    this.i9 = inv[9] - this.ox - 0.5;
    this.i10 = inv[10] - this.oy - 0.5;
    this.i11 = inv[11] - this.oz - 0.5;
  }

  private growHash(): void {
    const oldKeys = this.htKeys;
    const oldVals = this.htVals;
    const newCap = oldKeys.length * 2;
    const newMask = newCap - 1;
    const newKeys = new Int32Array(newCap).fill(-1);
    const newVals = new Int32Array(newCap);
    const newUsed = new Int32Array(newCap);
    const found = this.found;
    const htUsed = this.htUsed;
    for (let i = 0; i < found; i++) {
      const oldIdx = htUsed[i];
      const key = oldKeys[oldIdx];
      const val = oldVals[oldIdx];
      let slot = Math.imul(key, 0x9e3779b1) & newMask;
      while (newKeys[slot] !== -1) slot = (slot + 1) & newMask;
      newKeys[slot] = key;
      newVals[slot] = val;
      newUsed[i] = slot;
    }
    this.htMask = newMask;
    this.htKeys = newKeys;
    this.htVals = newVals;
    this.htUsed = newUsed;

    if (this.sources.length < newCap) {
      const nextSources = new Int32Array(newCap);
      nextSources.set(this.sources);
      this.sources = nextSources;
      const nextRec = new Float64Array(newCap * FACES);
      nextRec.set(this.received);
      this.received = nextRec;
    }
  }

  private getSlot(source: number): number {
    const mask = this.htMask;
    let idx = Math.imul(source, 0x9e3779b1) & mask;
    const keys = this.htKeys;
    for (;;) {
      const k = keys[idx];
      if (k === source) return this.htVals[idx];
      if (k === -1) {
        if ((this.found + 1) * 2 > keys.length) {
          this.growHash();
          return this.getSlot(source);
        }
        const slot = this.found++;
        keys[idx] = source;
        this.htVals[idx] = slot;
        this.htUsed[slot] = idx;
        this.sources[slot] = source;
        const off = slot * FACES;
        const rec = this.received;
        rec[off] = 0;
        rec[off + 1] = 0;
        rec[off + 2] = 0;
        rec[off + 3] = 0;
        rec[off + 4] = 0;
        rec[off + 5] = 0;
        return slot;
      }
      idx = (idx + 1) & mask;
    }
  }

  private clearSlots(): void {
    const keys = this.htKeys;
    const used = this.htUsed;
    const found = this.found;
    for (let i = 0; i < found; i++) keys[used[i]] = -1;
    this.found = 0;
  }

  private computePatch(
    t: number,
    back: boolean,
    patch: number,
    axis: number,
    gu: number,
    gv: number
  ): number {
    const { positions: v, normals, sun, sunInv, lit, litMask, known } = this.scene;
    const tracer = this.tracer;
    const n3 = 3 * t;
    const nx = normals[n3],
      ny = normals[n3 + 1],
      nz = normals[n3 + 2];
    const na = axis === 0 ? ny : axis === 1 ? nz : nx;
    const nb = axis === 0 ? nz : axis === 1 ? nx : ny;
    const nAxis = axis === 0 ? nx : axis === 1 ? ny : nz;

    const p9 = 9 * t;
    const ax = v[p9],
      ay = v[p9 + 1],
      az = v[p9 + 2];
    const bx = v[p9 + 3],
      by = v[p9 + 4],
      bz = v[p9 + 5];
    const cx = v[p9 + 6],
      cy = v[p9 + 7],
      cz = v[p9 + 8];
    const aAxis = axis === 0 ? ax : axis === 1 ? ay : az;
    const aa = axis === 0 ? ay : axis === 1 ? az : ax;
    const ab = axis === 0 ? az : axis === 1 ? ax : ay;

    const pts = this.patchPoints;
    const invNAxis = 1 / nAxis;
    for (let k = 0; k < 4; k++) {
      const u = (gu + 0.25 + 0.5 * (k & 1)) * PATCH;
      const w = (gv + 0.25 + 0.5 * (k >> 1)) * PATCH;
      const cAxis = aAxis - ((u - aa) * na + (w - ab) * nb) * invNAxis;
      const px = axis === 0 ? cAxis : axis === 1 ? w : u;
      const py = axis === 0 ? u : axis === 1 ? cAxis : w;
      const pz = axis === 0 ? w : axis === 1 ? u : cAxis;
      closestPointOnTriangle(ax, ay, az, bx, by, bz, cx, cy, cz, px, py, pz, pts, 3 * k);
    }

    const bias = back ? -NORMAL_BIAS : NORMAL_BIAS;
    const bnx = bias * nx,
      bny = bias * ny,
      bnz = bias * nz;
    const p0x = pts[0] + bnx,
      p0y = pts[1] + bny,
      p0z = pts[2] + bnz;
    const p1x = pts[3] + bnx,
      p1y = pts[4] + bny,
      p1z = pts[5] + bnz;
    const p2x = pts[6] + bnx,
      p2y = pts[7] + bny,
      p2z = pts[8] + bnz;
    const p3x = pts[9] + bnx,
      p3y = pts[10] + bny,
      p3z = pts[11] + bnz;

    let mask = 0;
    let occluder = -1;
    const litBase = patch * HOURS;
    for (let h = 0; h < HOURS; h++) {
      const h3 = 3 * h;
      const dx = sun[h3],
        dy = sun[h3 + 1],
        dz = sun[h3 + 2];
      if (bias * (nx * dx + ny * dy + nz * dz) <= 0) continue;
      const ix = sunInv[h3],
        iy = sunInv[h3 + 1],
        iz = sunInv[h3 + 2];
      let open = 0;

      if (occluder < 0 || !tracer.testOccluder(occluder, p0x, p0y, p0z, dx, dy, dz)) {
        const r = tracer.anyHit(p0x, p0y, p0z, dx, dy, dz, ix, iy, iz);
        if (r < 0) open++;
        else occluder = r;
      }
      if (occluder < 0 || !tracer.testOccluder(occluder, p1x, p1y, p1z, dx, dy, dz)) {
        const r = tracer.anyHit(p1x, p1y, p1z, dx, dy, dz, ix, iy, iz);
        if (r < 0) open++;
        else occluder = r;
      }
      if (occluder < 0 || !tracer.testOccluder(occluder, p2x, p2y, p2z, dx, dy, dz)) {
        const r = tracer.anyHit(p2x, p2y, p2z, dx, dy, dz, ix, iy, iz);
        if (r < 0) open++;
        else occluder = r;
      }
      if (occluder < 0 || !tracer.testOccluder(occluder, p3x, p3y, p3z, dx, dy, dz)) {
        const r = tracer.anyHit(p3x, p3y, p3z, dx, dy, dz, ix, iy, iz);
        if (r < 0) open++;
        else occluder = r;
      }

      lit[litBase + h] = open;
      if (open !== 0) mask |= 1 << h;
    }

    litMask[patch * 2 + (back ? 1 : 0)] = mask;
    const side = back ? 2 : 1;
    const bit = mask !== 0 ? side | (side << 2) : side;
    Atomics.or(known, patch, bit);
    return mask !== 0 ? patch : -1;
  }

  private patchAt(t: number, back: boolean, x: number, y: number, z: number): number {
    const patches = this.scene.patches;
    const o = 6 * t;
    const axis = patches[o];
    const u0 = patches[o + 1];
    const v0 = patches[o + 2];
    const width = patches[o + 3];
    const height = patches[o + 4];
    const pa = axis === 0 ? y : axis === 1 ? z : x;
    const pb = axis === 0 ? z : axis === 1 ? x : y;
    let pu = Math.floor(pa * 2) - u0;
    if (pu < 0) pu = 0;
    else if (pu >= width) pu = width - 1;
    let pv = Math.floor(pb * 2) - v0;
    if (pv < 0) pv = 0;
    else if (pv >= height) pv = height - 1;
    const patch = patches[o + 5] + pv * width + pu;
    const side = back ? 2 : 1;
    let flags = this.scene.known[patch];
    if (!(flags & side)) {
      flags = Atomics.load(this.scene.known, patch);
      if (!(flags & side)) return this.computePatch(t, back, patch, axis, u0 + pu, v0 + pv);
    }
    return flags & (side << 2) ? patch : -1;
  }

  /** Pick a random neighbour weighted identically to `probeLookup` / `volumeLight`. */
  private beside(hx: number, hy: number, hz: number, random: number): number {
    const qx = this.i0 * hx + this.i3 * hy + this.i6 * hz + this.i9;
    const qy = this.i1 * hx + this.i4 * hy + this.i7 * hz + this.i10;
    const qz = this.i2 * hx + this.i5 * hy + this.i8 * hz + this.i11;
    const cx = Math.floor(qx);
    const cy = Math.floor(qy);
    const cz = Math.floor(qz);
    const fx = qx - cx;
    const fy = qy - cy;
    const fz = qz - cz;
    const w = this.w,
      h = this.h,
      d = this.d;
    const index = this.gather.index;

    if (cx >= 0 && cy >= 0 && cz >= 0 && cx + 1 < w && cy + 1 < h && cz + 1 < d) {
      const wh = w * h;
      const base = (cz * h + cy) * w + cx;
      const cf = this.gather.cellFlags[base];
      if (cf === 0) return -1;
      if (cf === 1) {
        // Clear cell: exact sequential trilinear CDF in 3 comparisons and 1 index read.
        const wz0 = 1 - fz;
        let uz: number, r1: number;
        if (random < wz0) {
          uz = 0;
          r1 = random / wz0;
        } else {
          uz = 1;
          r1 = (random - wz0) / fz;
        }
        const wy0 = 1 - fy;
        let uy: number, r2: number;
        if (r1 < wy0) {
          uy = 0;
          r2 = r1 / wy0;
        } else {
          uy = 1;
          r2 = (r1 - wy0) / fy;
        }
        const ux = r2 < 1 - fx ? 0 : 1;
        return index[base + ux + uy * w + uz * wh];
      }

      const reach = this.gather.reach;
      const probes = this.probes;
      const weights = this.weights;
      let count = 0;
      let total = 0;
      for (let k = 0; k < 8; k++) {
        const ux = k & 1;
        const uy = (k >> 1) & 1;
        const uz = k >> 2;
        const probe = index[base + ux + uy * w + uz * wh];
        if (probe < 0) continue;
        const dx = ux ? 1 - fx : fx;
        const dy = uy ? 1 - fy : fy;
        const dz = uz ? 1 - fz : fz;
        let weight = (1 - dx) * (1 - dy) * (1 - dz);
        const word = reach[probe];
        if (word !== 0) {
          let past = 0;
          const bx = (word >>> (REACH_BITS * (1 - ux))) & REACH_MAX;
          if (bx !== 0) {
            const p = (dx * (REACH_MAX - 1)) / (bx === REACH_MAX ? REACH_LEAST : REACH_MAX - bx);
            if (p > past) past = p;
          }
          const by = (word >>> (REACH_BITS * (3 - uy))) & REACH_MAX;
          if (by !== 0) {
            const p = (dy * (REACH_MAX - 1)) / (by === REACH_MAX ? REACH_LEAST : REACH_MAX - by);
            if (p > past) past = p;
          }
          const bz = (word >>> (REACH_BITS * (5 - uz))) & REACH_MAX;
          if (bz !== 0) {
            const p = (dz * (REACH_MAX - 1)) / (bz === REACH_MAX ? REACH_LEAST : REACH_MAX - bz);
            if (p > past) past = p;
          }
          if (past > 1) {
            const drop = PAST_FALLOFF * (past - 1);
            weight *= drop >= PAST_LIMIT ? PAST_FLOOR_WEIGHT : pow2Neg(drop);
          }
        }
        probes[count] = probe;
        weights[count++] = weight;
        total += weight;
      }
      let left = random * total;
      for (let k = 0; k < count; k++) {
        left -= weights[k];
        if (left <= 0) return probes[k];
      }
      return -1;
    }

    const reach = this.gather.reach;
    const probes = this.probes;
    const weights = this.weights;
    let count = 0;
    let total = 0;
    for (let k = 0; k < 8; k++) {
      const ux = k & 1;
      const uy = (k >> 1) & 1;
      const uz = k >> 2;
      const px = cx + ux;
      const py = cy + uy;
      const pz = cz + uz;
      if (px < 0 || py < 0 || pz < 0 || px >= w || py >= h || pz >= d) continue;
      const probe = index[(pz * h + py) * w + px];
      if (probe < 0) continue;

      const dx = ux ? 1 - fx : fx;
      const dy = uy ? 1 - fy : fy;
      const dz = uz ? 1 - fz : fz;
      let weight = (1 - dx) * (1 - dy) * (1 - dz);
      const word = reach[probe];
      if (word !== 0) {
        let past = 0;
        const bx = (word >>> (REACH_BITS * (1 - ux))) & REACH_MAX;
        if (bx !== 0) {
          const p = (dx * (REACH_MAX - 1)) / (bx === REACH_MAX ? REACH_LEAST : REACH_MAX - bx);
          if (p > past) past = p;
        }
        const by = (word >>> (REACH_BITS * (3 - uy))) & REACH_MAX;
        if (by !== 0) {
          const p = (dy * (REACH_MAX - 1)) / (by === REACH_MAX ? REACH_LEAST : REACH_MAX - by);
          if (p > past) past = p;
        }
        const bz = (word >>> (REACH_BITS * (5 - uz))) & REACH_MAX;
        if (bz !== 0) {
          const p = (dz * (REACH_MAX - 1)) / (bz === REACH_MAX ? REACH_LEAST : REACH_MAX - bz);
          if (p > past) past = p;
        }
        if (past > 1) {
          const drop = PAST_FALLOFF * (past - 1);
          weight *= drop >= PAST_LIMIT ? PAST_FLOOR_WEIGHT : pow2Neg(drop);
        }
      }
      probes[count] = probe;
      weights[count++] = weight;
      total += weight;
    }

    let left = random * total;
    for (let k = 0; k < count; k++) {
      left -= weights[k];
      if (left <= 0) return probes[k];
    }
    return -1;
  }

  private traceSingle(probe: number, face: number, set: SingleRaySet): void {
    const tracer = this.tracer;
    const { normals, albedo: albedos, levelNormals, lobeMask, sun, lit, litMask } = this.scene;
    const sum = this.sum;
    const px = tracer.ox,
      py = tracer.oy,
      pz = tracer.oz;
    const count = set.count;
    const dxA = set.dx,
      dyA = set.dy,
      dzA = set.dz;
    const ixA = set.ix,
      iyA = set.iy,
      izA = set.iz;
    const gainA = set.gain;
    const secA = set.sector;
    const octA = set.octant;
    const rayJA = set.rayJ;
    const faceOff = face * TERMS;
    const probeHash = Math.imul(probe + 1, 0x27d4eb2d);
    let seenFace = 0;

    this.above[face] += set.aboveCount;

    let curPatchKey = -1;
    let curNx = 0,
      curNy = 0,
      curNz = 0,
      curAlbQ = 0,
      curGain = 0;
    const flushSun = (): void => {
      if (curPatchKey < 0) return;
      let m = litMask[curPatchKey];
      const litBase = (curPatchKey >> 1) * HOURS;
      const gAlbQ = curGain * curAlbQ;
      while (m !== 0) {
        const low = m & -m;
        const k = 31 - Math.clz32(low);
        m ^= low;
        const c = curNx * sun[3 * k] + curNy * sun[3 * k + 1] + curNz * sun[3 * k + 2];
        sum[faceOff + SECTORS + k] += gAlbQ * c * lit[litBase + k];
      }
      curPatchKey = -1;
      curGain = 0;
    };

    let prevSrc = -1;
    let prevSlot = 0;

    for (let i = 0; i < count; i++) {
      tracer.setOctant(octA[i]);
      const dx = dxA[i],
        dy = dyA[i],
        dz = dzA[i];
      const g = gainA[i];
      if (!tracer.firstHitOrigin(dx, dy, dz, ixA[i], iyA[i], izA[i])) {
        const sec = secA[i];
        if (sec >= 0) {
          sum[faceOff + sec] += g;
          seenFace++;
        }
        continue;
      }
      const t = tracer.hitTri;
      const albedo = albedos[t];
      if (albedo === 0) continue;
      const back = tracer.hitBack;
      const side = back ? -1 : 1;
      const n3 = 3 * t;
      const nx = side * normals[n3];
      const ny = side * normals[n3 + 1];
      const nz = side * normals[n3 + 2];
      const dist = tracer.hitDist;
      const x = px + dist * dx;
      const y = py + dist * dy;
      const z = pz + dist * dz;

      const patch = this.patchAt(t, back, x, y, z);
      if (patch >= 0) {
        const pKey = (patch << 1) | (back ? 1 : 0);
        if (pKey !== curPatchKey) {
          flushSun();
          curPatchKey = pKey;
          curNx = nx;
          curNy = ny;
          curNz = nz;
          curAlbQ = albedo * 0.25;
        }
        curGain += g;
      }

      const random = (Math.imul(rayJA[i] + 1, 0x9e3779b1) ^ probeHash) >>> 0;
      const neighbour = this.beside(
        x + LOOKUP_BIAS * nx,
        y + LOOKUP_BIAS * ny,
        z + LOOKUP_BIAS * nz,
        random / 4294967296
      );
      if (neighbour < 0) continue;

      const lmask = lobeMask[t];
      const baseSrc = neighbour * FACES;
      const gAlbedo = g * albedo;
      if (lmask & 1) {
        const c = side * levelNormals[n3];
        const src = baseSrc + (c > 0 ? 1 : 0);
        if (src !== prevSrc) {
          prevSrc = src;
          prevSlot = this.getSlot(src);
        }
        this.received[prevSlot * FACES + face] += gAlbedo * c * c;
      }
      if (lmask & 2) {
        const c = side * levelNormals[n3 + 1];
        const src = baseSrc + 2 + (c > 0 ? 1 : 0);
        if (src !== prevSrc) {
          prevSrc = src;
          prevSlot = this.getSlot(src);
        }
        this.received[prevSlot * FACES + face] += gAlbedo * c * c;
      }
      if (lmask & 4) {
        const c = side * levelNormals[n3 + 2];
        const src = baseSrc + 4 + (c > 0 ? 1 : 0);
        if (src !== prevSrc) {
          prevSrc = src;
          prevSlot = this.getSlot(src);
        }
        this.received[prevSlot * FACES + face] += gAlbedo * c * c;
      }
    }
    flushSun();
    this.seen[face] += seenFace;
  }

  private traceShared(probe: number, faces: number, set: SharedRaySet): void {
    const tracer = this.tracer;
    const { normals, albedo: albedos, levelNormals, lobeMask, sun, lit, litMask } = this.scene;
    const sum = this.sum;
    const seen = this.seen;
    const px = tracer.ox,
      py = tracer.oy,
      pz = tracer.oz;
    const count = set.count;
    const dxA = set.dx,
      dyA = set.dy,
      dzA = set.dz;
    const ixA = set.ix,
      iyA = set.iy,
      izA = set.iz;
    const f0A = set.f0,
      f1A = set.f1,
      f2A = set.f2;
    const g0A = set.g0,
      g1A = set.g1,
      g2A = set.g2;
    const secA = set.sector;
    const octA = set.octant;
    const rayJA = set.rayJ;
    const probeHash = Math.imul(probe + 1, 0x27d4eb2d);

    for (let f = 0; f < FACES; f++) {
      if ((faces >> f) & 1) this.above[f] += set.aboveCount[f];
    }

    const allSix = faces === 63;

    let curPatchKey = -1;
    let curNx = 0,
      curNy = 0,
      curNz = 0,
      curAlbQ = 0;
    let pg0 = 0,
      pg1 = 0,
      pg2 = 0,
      pg3 = 0,
      pg4 = 0,
      pg5 = 0;

    const flushSun = (): void => {
      if (curPatchKey < 0) return;
      let m = litMask[curPatchKey];
      const litBase = (curPatchKey >> 1) * HOURS;
      while (m !== 0) {
        const low = m & -m;
        const k = 31 - Math.clz32(low);
        m ^= low;
        const c = curNx * sun[3 * k] + curNy * sun[3 * k + 1] + curNz * sun[3 * k + 2];
        const rad = curAlbQ * c * lit[litBase + k];
        if (pg0 !== 0) sum[SECTORS + k] += pg0 * rad;
        if (pg1 !== 0) sum[TERMS + SECTORS + k] += pg1 * rad;
        if (pg2 !== 0) sum[2 * TERMS + SECTORS + k] += pg2 * rad;
        if (pg3 !== 0) sum[3 * TERMS + SECTORS + k] += pg3 * rad;
        if (pg4 !== 0) sum[4 * TERMS + SECTORS + k] += pg4 * rad;
        if (pg5 !== 0) sum[5 * TERMS + SECTORS + k] += pg5 * rad;
      }
      curPatchKey = -1;
      pg0 = pg1 = pg2 = pg3 = pg4 = pg5 = 0;
    };

    let prevSrc = -1;
    let prevSlot = 0;

    for (let i = 0; i < count; i++) {
      tracer.setOctant(octA[i]);
      const f0 = f0A[i],
        f1 = f1A[i],
        f2 = f2A[i];
      let g0 = 0,
        g1 = 0,
        g2 = 0;
      if (allSix) {
        g0 = g0A[i];
        g1 = g1A[i];
        g2 = g2A[i];
      } else {
        let any = false;
        if ((faces >> f0) & 1) {
          g0 = g0A[i];
          any = true;
        }
        if ((faces >> f1) & 1) {
          g1 = g1A[i];
          any = true;
        }
        if ((faces >> f2) & 1) {
          g2 = g2A[i];
          any = true;
        }
        if (!any) continue;
      }

      const dx = dxA[i],
        dy = dyA[i],
        dz = dzA[i];
      if (!tracer.firstHitOrigin(dx, dy, dz, ixA[i], iyA[i], izA[i])) {
        const sec = secA[i];
        if (sec >= 0) {
          if (g0 > 0) {
            sum[f0 * TERMS + sec] += g0;
            seen[f0]++;
          }
          if (g1 > 0) {
            sum[f1 * TERMS + sec] += g1;
            seen[f1]++;
          }
          if (g2 > 0) {
            sum[f2 * TERMS + sec] += g2;
            seen[f2]++;
          }
        }
        continue;
      }

      const t = tracer.hitTri;
      const albedo = albedos[t];
      if (albedo === 0) continue;
      const back = tracer.hitBack;
      const side = back ? -1 : 1;
      const n3 = 3 * t;
      const nx = side * normals[n3];
      const ny = side * normals[n3 + 1];
      const nz = side * normals[n3 + 2];
      const dist = tracer.hitDist;
      const x = px + dist * dx;
      const y = py + dist * dy;
      const z = pz + dist * dz;

      const patch = this.patchAt(t, back, x, y, z);
      if (patch >= 0) {
        const pKey = (patch << 1) | (back ? 1 : 0);
        if (pKey !== curPatchKey) {
          flushSun();
          curPatchKey = pKey;
          curNx = nx;
          curNy = ny;
          curNz = nz;
          curAlbQ = albedo * 0.25;
        }
        if (f0 === 0) pg0 += g0;
        else pg1 += g0;
        if (f1 === 2) pg2 += g1;
        else pg3 += g1;
        if (f2 === 4) pg4 += g2;
        else pg5 += g2;
      }

      const random = (Math.imul(rayJA[i] + 1, 0x9e3779b1) ^ probeHash) >>> 0;
      const neighbour = this.beside(
        x + LOOKUP_BIAS * nx,
        y + LOOKUP_BIAS * ny,
        z + LOOKUP_BIAS * nz,
        random / 4294967296
      );
      if (neighbour < 0) continue;

      const lmask = lobeMask[t];
      const baseSrc = neighbour * FACES;
      if (lmask & 1) {
        const c = side * levelNormals[n3];
        const w = albedo * c * c;
        const src = baseSrc + (c > 0 ? 1 : 0);
        if (src !== prevSrc) {
          prevSrc = src;
          prevSlot = this.getSlot(src);
        }
        const rec = this.received;
        const off = prevSlot * FACES;
        if (g0 > 0) rec[off + f0] += g0 * w;
        if (g1 > 0) rec[off + f1] += g1 * w;
        if (g2 > 0) rec[off + f2] += g2 * w;
      }
      if (lmask & 2) {
        const c = side * levelNormals[n3 + 1];
        const w = albedo * c * c;
        const src = baseSrc + 2 + (c > 0 ? 1 : 0);
        if (src !== prevSrc) {
          prevSrc = src;
          prevSlot = this.getSlot(src);
        }
        const rec = this.received;
        const off = prevSlot * FACES;
        if (g0 > 0) rec[off + f0] += g0 * w;
        if (g1 > 0) rec[off + f1] += g1 * w;
        if (g2 > 0) rec[off + f2] += g2 * w;
      }
      if (lmask & 4) {
        const c = side * levelNormals[n3 + 2];
        const w = albedo * c * c;
        const src = baseSrc + 4 + (c > 0 ? 1 : 0);
        if (src !== prevSrc) {
          prevSrc = src;
          prevSlot = this.getSlot(src);
        }
        const rec = this.received;
        const off = prevSlot * FACES;
        if (g0 > 0) rec[off + f0] += g0 * w;
        if (g1 > 0) rec[off + f1] += g1 * w;
        if (g2 > 0) rec[off + f2] += g2 * w;
      }
    }
    flushSun();
  }

  private traceFaces(probe: number, bank: RayBank): void {
    this.clearSlots();
    this.sum.fill(0);
    this.seen.fill(0);
    this.above.fill(0);

    const site = this.gather.sites[probe];
    const w = this.w,
      h = this.h;
    const sx = site % w;
    const rem = (site - sx) / w;
    const sy = rem % h;
    const sz = (rem - sy) / h;
    const lx = this.ox + 0.5 + sx;
    const ly = this.oy + 0.5 + sy;
    const lz = this.oz + 0.5 + sz;
    const bx = this.m0 * lx + this.m4 * ly + this.m8 * lz + this.m12;
    const by = this.m1 * lx + this.m5 * ly + this.m9 * lz + this.m13;
    const bz = this.m2 * lx + this.m6 * ly + this.m10 * lz + this.m14;

    const reachWord = this.gather.reach[probe];
    let free = 0;
    for (let face = 0; face < FACES; face++) {
      const bits = (reachWord >>> (REACH_BITS * (face ^ 1))) & REACH_MAX;
      const back = (REACH_MAX - bits) / (REACH_MAX - 1) - LOOKUP_BIAS;
      if (bits === 0 || back <= 0) {
        free |= 1 << face;
        continue;
      }
      const scale = face & 1 ? -back : back;
      const a = face >> 1;
      const ax = a === 0 ? this.m0 : a === 1 ? this.m4 : this.m8;
      const ay = a === 0 ? this.m1 : a === 1 ? this.m5 : this.m9;
      const az = a === 0 ? this.m2 : a === 1 ? this.m6 : this.m10;
      this.tracer.setOrigin(bx + ax * scale, by + ay * scale, bz + az * scale);
      this.traceSingle(probe, face, bank.single[face]);
    }
    if (free !== 0) {
      this.tracer.setOrigin(bx, by, bz);
      this.traceShared(probe, free, bank.shared);
    }
    const access = this.gather.access;
    const aOff = probe * FACES;
    for (let face = 0; face < FACES; face++) {
      const ab = this.above[face];
      access[aOff + face] = ab !== 0 ? this.seen[face] / ab : 0;
    }
  }

  private follow(
    from: Int32Array,
    share: Float32Array | Float64Array,
    count: number,
    previous: Float32Array
  ): void {
    const sum = this.sum;
    for (let s = 0; s < count; s++) {
      const srcOff = from[s] * TERMS;
      const rOff = s * FACES;
      const w0 = share[rOff];
      const w1 = share[rOff + 1];
      const w2 = share[rOff + 2];
      const w3 = share[rOff + 3];
      const w4 = share[rOff + 4];
      const w5 = share[rOff + 5];
      if (w0 !== 0) for (let k = 0; k < TERMS; k++) sum[k] += w0 * previous[srcOff + k];
      if (w1 !== 0) for (let k = 0; k < TERMS; k++) sum[TERMS + k] += w1 * previous[srcOff + k];
      if (w2 !== 0) for (let k = 0; k < TERMS; k++) sum[2 * TERMS + k] += w2 * previous[srcOff + k];
      if (w3 !== 0) for (let k = 0; k < TERMS; k++) sum[3 * TERMS + k] += w3 * previous[srcOff + k];
      if (w4 !== 0) for (let k = 0; k < TERMS; k++) sum[4 * TERMS + k] += w4 * previous[srcOff + k];
      if (w5 !== 0) for (let k = 0; k < TERMS; k++) sum[5 * TERMS + k] += w5 * previous[srcOff + k];
    }
  }

  measure(probe: number): void {
    this.traceFaces(probe, this.coarse);
    const direct = this.gather.direct;
    const sum = this.sum;
    const off = probe * FACES * TERMS;
    for (let i = 0; i < FACES * TERMS; i++) direct[off + i] = sum[i];
    const found = this.found;
    const srcCopy = new Int32Array(found);
    const sources = this.sources;
    for (let i = 0; i < found; i++) srcCopy[i] = sources[i];
    const recLen = found * FACES;
    const recCopy = new Float32Array(recLen);
    const rec = this.received;
    for (let i = 0; i < recLen; i++) recCopy[i] = rec[i];
    this.measured.push(new LinkRecord(probe, srcCopy, recCopy));
  }

  bounce(previous: Float32Array, next: Float32Array): void {
    const direct = this.gather.direct;
    const sum = this.sum;
    const measured = this.measured;
    const len = measured.length;
    for (let i = 0; i < len; i++) {
      const link = measured[i];
      const off = link.probe * FACES * TERMS;
      for (let k = 0; k < FACES * TERMS; k++) sum[k] = direct[off + k];
      this.follow(link.sources, link.received, link.sources.length, previous);
      for (let k = 0; k < FACES * TERMS; k++) next[off + k] = sum[k];
    }
  }

  last(probe: number, previous: Float32Array, next: Float32Array): void {
    const access = this.gather.access;
    const aOff = probe * FACES;
    let maxAccess = access[aOff];
    for (let f = 1; f < FACES; f++) {
      const a = access[aOff + f];
      if (a > maxAccess) maxAccess = a;
    }
    this.traceFaces(probe, maxAccess < ROOM_SKY ? this.room : this.fine);
    this.follow(this.sources, this.received, this.found, previous);
    const sum = this.sum;
    const off = probe * FACES * TERMS;
    for (let i = 0; i < FACES * TERMS; i++) next[off + i] = sum[i];
  }
}

/** Quantize a slice of probes into the stored face-major layout. */
export function encodeFacesRange(
  terms: Float32Array,
  access: Float32Array,
  out: Uint8Array,
  probes: number,
  startProbe: number,
  endProbe: number
): void {
  for (let probe = startProbe; probe < endProbe; probe++) {
    for (let f = 0; f < FACES; f++) {
      const faceIdx = probe * FACES + f;
      const o = (f * probes + probe) * FACE_BYTES;
      const base = faceIdx * TERMS;

      let peak = terms[base];
      for (let k = 1; k < SECTORS; k++) {
        const v = terms[base + k];
        if (v > peak) peak = v;
      }
      if (peak > 0) {
        const code = Math.ceil(PEAK_STEPS * (Math.log2(peak) + PEAK_OFFSET));
        if (code >= 1) {
          const c = code > 255 ? 255 : code;
          out[o] = c;
          const invScale = 1 / 2 ** (c / PEAK_STEPS - PEAK_OFFSET);
          for (let k = 0; k < SECTORS; k += 2) {
            let lo = Math.round(LEVELS * Math.sqrt(terms[base + k] * invScale));
            if (lo > LEVELS) lo = LEVELS;
            let hi = Math.round(LEVELS * Math.sqrt(terms[base + k + 1] * invScale));
            if (hi > LEVELS) hi = LEVELS;
            out[o + SKY_AT + (k >> 1)] = lo | (hi << 4);
          }
        }
      }

      const sunBase = base + SECTORS;
      peak = terms[sunBase];
      for (let k = 1; k < HOURS; k++) {
        const v = terms[sunBase + k];
        if (v > peak) peak = v;
      }
      if (peak > 0) {
        const code = Math.ceil(PEAK_STEPS * (Math.log2(peak) + PEAK_OFFSET));
        if (code >= 1) {
          const c = code > 255 ? 255 : code;
          out[o + 1] = c;
          const invScale = 1 / 2 ** (c / PEAK_STEPS - PEAK_OFFSET);
          for (let k = 0; k < HOURS; k += 2) {
            let lo = Math.round(LEVELS * Math.sqrt(terms[sunBase + k] * invScale));
            if (lo > LEVELS) lo = LEVELS;
            let hi = Math.round(LEVELS * Math.sqrt(terms[sunBase + k + 1] * invScale));
            if (hi > LEVELS) hi = LEVELS;
            out[o + SUN_AT + (k >> 1)] = lo | (hi << 4);
          }
        }
      }

      out[o + 2] = Math.round(255 * access[faceIdx]);
    }
  }
}
