import { Matrix4, Triangle, Vector3 } from 'three';

import { clamp } from '../../src/core/math.ts';
import {
  FACES,
  HOURS,
  LOOKUP_BIAS,
  PAST_FALLOFF,
  PAST_LIMIT,
  REACH_BITS,
  REACH_LEAST,
  REACH_MAX,
  SECTORS,
  SKY_AZ,
  SKY_ROWS,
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
const PAST_FLOOR = 2 ** -PAST_LIMIT;

export interface Scene {
  tree: RayTree;
  normals: Float32Array;
  positions: Float32Array;
  /** Diffuse reflectance already divided by PI. */
  albedo: Float32Array;
  /** Level-space normal per triangle (3 floats). */
  levelNormals: Float32Array;
  /** Level space to world, rigid 4x4 column-major. */
  transform: readonly number[];
  origin: Int32Array;
  size: Int32Array;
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
  wanted: Uint8Array;
  reach: Uint32Array;
  viewSites: Int32Array;
  classifySites: Int32Array;
}

export interface Gather {
  sites: Uint32Array;
  index: Int32Array;
  reach: Uint32Array;
  direct: Float32Array;
  bounced: Float32Array;
  result: Float32Array;
  access: Float32Array;
  lastOrder: Int32Array;
  faces: Uint8Array;
}

function worldToCellMatrix(transform: readonly number[], origin: Int32Array): Float64Array {
  const m = Float64Array.from(new Matrix4().fromArray(transform).invert().elements);
  m[12] -= origin[0] + 0.5;
  m[13] -= origin[1] + 0.5;
  m[14] -= origin[2] + 0.5;
  return m;
}

/** From world space to lattice units, where a probe is a whole number. */
export function cellOf(scene: {
  transform: readonly number[];
  origin: Int32Array;
}): (x: number, y: number, z: number, out: Vector3) => Vector3 {
  const m = worldToCellMatrix(scene.transform, scene.origin);
  return (x, y, z, out): Vector3 =>
    out.set(
      m[0] * x + m[4] * y + m[8] * z + m[12],
      m[1] * x + m[5] * y + m[9] * z + m[13],
      m[2] * x + m[6] * y + m[10] * z + m[14]
    );
}

function skySectorOf(dx: number, dy: number, dz: number): number {
  if (dy <= 0) return -1;
  let row = 0;
  while (dy > SKY_ROWS[row + 1]) row++;
  return row * SKY_AZ + (Math.floor((Math.atan2(dz, dx) / (2 * Math.PI) + 0.5) * SKY_AZ) % SKY_AZ);
}

interface RayDirs {
  count: number;
  dx: Float64Array;
  dy: Float64Array;
  dz: Float64Array;
  ix: Float64Array;
  iy: Float64Array;
  iz: Float64Array;
  sector: Int8Array;
}

/** Equal-solid-angle sphere directions, grouped by octant and direction cell for kd-tree coherence. */
function makeSphereRays(rays: number): RayDirs {
  const golden = Math.PI * (3 - Math.sqrt(5));
  const raw = new Float64Array(rays * 3);
  const key = new Int32Array(rays);
  const order = new Int32Array(rays);
  for (let i = 0; i < rays; i++) {
    const y = ((i + 0.5) * 2) / rays - 1;
    const a = i * golden;
    const r = Math.sqrt(1 - y * y);
    const x = r * Math.cos(a),
      z = r * Math.sin(a);
    raw[3 * i] = x;
    raw[3 * i + 1] = y;
    raw[3 * i + 2] = z;
    key[i] =
      (((x < 0 ? 4 : 0) + (y < 0 ? 2 : 0) + (z < 0 ? 1 : 0)) * 8 + Math.floor(4 * Math.abs(y))) *
        8 +
      Math.floor(8 * Math.abs(x));
    order[i] = i;
  }
  order.sort((a, b): number => key[a] - key[b]);

  const dx = new Float64Array(rays),
    dy = new Float64Array(rays),
    dz = new Float64Array(rays);
  const ix = new Float64Array(rays),
    iy = new Float64Array(rays),
    iz = new Float64Array(rays);
  const sector = new Int8Array(rays);
  for (let i = 0; i < rays; i++) {
    const s3 = 3 * order[i];
    const x = raw[s3],
      y = raw[s3 + 1],
      z = raw[s3 + 2];
    dx[i] = x;
    dy[i] = y;
    dz[i] = z;
    ix[i] = 1 / (x || 1e-30);
    iy[i] = 1 / (y || 1e-30);
    iz[i] = 1 / (z || 1e-30);
    sector[i] = skySectorOf(x, y, z);
  }
  return { count: rays, dx, dy, dz, ix, iy, iz, sector };
}

interface SharedRaySet extends RayDirs {
  f0: Uint8Array;
  f1: Uint8Array;
  f2: Uint8Array;
  g0: Float64Array;
  g1: Float64Array;
  g2: Float64Array;
  aboveCount: Int32Array;
}

interface RayBank {
  shared: SharedRaySet;
  half: SharedRaySet;
}

function makeSharedRaySet(rays: number, t: readonly number[]): SharedRaySet {
  const base = makeSphereRays(rays);
  const area = (4 * Math.PI) / rays;
  const f0 = new Uint8Array(rays),
    f1 = new Uint8Array(rays),
    f2 = new Uint8Array(rays);
  const g0 = new Float64Array(rays),
    g1 = new Float64Array(rays),
    g2 = new Float64Array(rays);
  const aboveCount = new Int32Array(FACES);
  for (let i = 0; i < rays; i++) {
    const x = base.dx[i],
      y = base.dy[i],
      z = base.dz[i];
    const c0 = x * t[0] + y * t[1] + z * t[2];
    const c1 = x * t[4] + y * t[5] + z * t[6];
    const c2 = x * t[8] + y * t[9] + z * t[10];
    f0[i] = c0 > 0 ? 1 : 0;
    f1[i] = c1 > 0 ? 3 : 2;
    f2[i] = c2 > 0 ? 5 : 4;
    g0[i] = area * Math.abs(c0);
    g1[i] = area * Math.abs(c1);
    g2[i] = area * Math.abs(c2);
    if (y > 0) {
      aboveCount[f0[i]]++;
      aboveCount[f1[i]]++;
      aboveCount[f2[i]]++;
    }
  }
  return { ...base, f0, f1, f2, g0, g1, g2, aboveCount };
}

function makeRayBank(rays: number, t: readonly number[]): RayBank {
  return { shared: makeSharedRaySet(rays, t), half: makeSharedRaySet(rays / 2, t) };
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
    const anx = Math.abs(normals[n3]),
      any = Math.abs(normals[n3 + 1]),
      anz = Math.abs(normals[n3 + 2]);
    const axis = anx >= any ? (anx >= anz ? 0 : 2) : any >= anz ? 1 : 2;
    const ka = (axis + 1) % 3,
      kb = (axis + 2) % 3,
      p9 = 9 * t;
    const amin = Math.min(positions[p9 + ka], positions[p9 + 3 + ka], positions[p9 + 6 + ka]);
    const amax = Math.max(positions[p9 + ka], positions[p9 + 3 + ka], positions[p9 + 6 + ka]);
    const bmin = Math.min(positions[p9 + kb], positions[p9 + 3 + kb], positions[p9 + 6 + kb]);
    const bmax = Math.max(positions[p9 + kb], positions[p9 + 3 + kb], positions[p9 + 6 + kb]);
    const u0 = Math.floor(amin * 2),
      u1 = Math.floor(amax * 2) + 1;
    const v0 = Math.floor(bmin * 2),
      v1 = Math.floor(bmax * 2) + 1;
    layout.set([axis, u0, v0, u1 - u0, v1 - v0, count], 6 * t);
    count += (u1 - u0) * (v1 - v0);
  }
  return [layout, count];
}

/** The probes a receiver interpolates, and their weights: the lookup of `volumeLight` in
 * `src/render/sky-transfer.ts`, without its repeated sites or its drop through open air. */
export function probeLookup(
  [w, h, d]: Int32Array,
  index: Int32Array,
  reach: Uint32Array
): (cell: Vector3, probes: Int32Array, weights: Float64Array) => number {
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
export function makeViewer(scene: Scene, lattice: Lattice): (start: number, end: number) => void {
  const { normals, size, origin, transform: m } = scene;
  const { wanted, viewSites } = lattice;
  const [w, h, d] = size;
  const [ox, oy, oz] = origin;
  const inv = worldToCellMatrix(m, origin);
  const tracer = new RayTracer(scene.tree);
  const rays = makeSphereRays(VIEW_RAYS);

  return (startIdx, endIdx): void => {
    for (let idx = startIdx; idx < endIdx; idx++) {
      const site = viewSites[idx];
      const x = site % w,
        rem = (site - x) / w,
        y = rem % h,
        z = (rem - y) / h;
      const lx = ox + 0.5 + x,
        ly = oy + 0.5 + y,
        lz = oz + 0.5 + z;
      const px = m[0] * lx + m[4] * ly + m[8] * lz + m[12];
      const py = m[1] * lx + m[5] * ly + m[9] * lz + m[13];
      const pz = m[2] * lx + m[6] * ly + m[10] * lz + m[14];

      if (!tracer.firstHit(px, py, pz, 0, -1, 0, 1e30, -1, 1e30, 2)) continue;
      if (tracer.hitBack || tracer.hitDist < 1) continue;
      tracer.setOrigin(px, py, pz);

      for (let dz = -1; dz <= 1; dz++) {
        const mz = z + dz;
        if (mz < 0 || mz >= d) continue;
        for (let dy = -2; dy <= 1; dy++) {
          const my = y + dy;
          if (my < 0 || my >= h) continue;
          const row = (mz * h + my) * w;
          for (let dx = -1; dx <= 1; dx++) {
            const mx = x + dx;
            if (mx >= 0 && mx < w && wanted[row + mx] === 0) wanted[row + mx] = 1;
          }
        }
      }

      for (let j = 0; j < rays.count; j++) {
        const dx = rays.dx[j],
          dy = rays.dy[j],
          dz = rays.dz[j];
        if (
          !tracer.firstHitOrigin(dx, dy, dz, rays.ix[j], rays.iy[j], rays.iz[j]) ||
          tracer.hitBack
        )
          continue;
        const n = 3 * tracer.hitTri,
          dist = tracer.hitDist;
        const hx = px + dist * dx + LOOKUP_BIAS * normals[n];
        const hy = py + dist * dy + LOOKUP_BIAS * normals[n + 1];
        const hz = pz + dist * dz + LOOKUP_BIAS * normals[n + 2];
        const qx = Math.floor(inv[0] * hx + inv[4] * hy + inv[8] * hz + inv[12]);
        const qy = Math.floor(inv[1] * hx + inv[5] * hy + inv[9] * hz + inv[13]);
        const qz = Math.floor(inv[2] * hx + inv[6] * hy + inv[10] * hz + inv[14]);
        for (let k = 0; k < 8; k++) {
          const mx = qx + (k & 1),
            my = qy + ((k >> 1) & 1),
            mz = qz + (k >> 2);
          if (mx >= 0 && my >= 0 && mz >= 0 && mx < w && my < h && mz < d) {
            const wi = (mz * h + my) * w + mx;
            if (wanted[wi] === 0) wanted[wi] = 1;
          }
        }
      }
    }
  };
}

/** Keep the wanted sites in free space, and measure their reach. */
export function makeClassifier(
  scene: Scene,
  lattice: Lattice
): (start: number, end: number) => void {
  const { size, origin, transform: m } = scene;
  const { wanted, reach, classifySites } = lattice;
  const [w, h] = size;
  const [ox, oy, oz] = origin;
  const tracer = new RayTracer(scene.tree);
  const rays = makeSphereRays(CLASSIFY_RAYS);
  const backLimit = CLASSIFY_RAYS >> 2;

  const fdx = new Float64Array(FACES),
    fdy = new Float64Array(FACES),
    fdz = new Float64Array(FACES);
  const fix = new Float64Array(FACES),
    fiy = new Float64Array(FACES),
    fiz = new Float64Array(FACES);
  for (let face = 0; face < FACES; face++) {
    const col = 4 * (face >> 1),
      s = face & 1 ? 1 : -1;
    fdx[face] = s * m[col];
    fdy[face] = s * m[col + 1];
    fdz[face] = s * m[col + 2];
    fix[face] = 1 / (fdx[face] || 1e-30);
    fiy[face] = 1 / (fdy[face] || 1e-30);
    fiz[face] = 1 / (fdz[face] || 1e-30);
  }

  return (startIdx, endIdx): void => {
    for (let idx = startIdx; idx < endIdx; idx++) {
      const site = classifySites[idx];
      const x = site % w,
        rem = (site - x) / w,
        y = rem % h,
        z = (rem - y) / h;
      const lx = ox + 0.5 + x,
        ly = oy + 0.5 + y,
        lz = oz + 0.5 + z;
      tracer.setOrigin(
        m[0] * lx + m[4] * ly + m[8] * lz + m[12],
        m[1] * lx + m[5] * ly + m[9] * lz + m[13],
        m[2] * lx + m[6] * ly + m[10] * lz + m[14]
      );
      let back = 0;
      for (let j = 0; j < rays.count; j++) {
        if (
          tracer.firstHitOrigin(
            rays.dx[j],
            rays.dy[j],
            rays.dz[j],
            rays.ix[j],
            rays.iy[j],
            rays.iz[j]
          ) &&
          tracer.hitBack &&
          ++back > backLimit
        )
          break;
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
  };
}

interface LinkRecord {
  probe: number;
  sources: Int32Array;
  received: Float32Array;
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
  private readonly inv: Float64Array;
  private readonly w: number;
  private readonly h: number;
  private readonly d: number;

  private readonly sum = new Float64Array(FACES * TERMS);
  private readonly seen = new Int32Array(FACES);
  private readonly above = new Int32Array(FACES);
  private readonly probes = new Int32Array(8);
  private readonly weights = new Float64Array(8);
  private readonly tri = new Triangle();
  private readonly pt = new Vector3();
  private readonly patchPts = new Float64Array(12);

  private readonly slot: Int32Array;
  private sources = new Int32Array(4096);
  private received = new Float64Array(4096 * FACES);
  private found = 0;

  private readonly measured: LinkRecord[] = [];

  constructor(scene: Scene, gather: Gather) {
    this.scene = scene;
    this.gather = gather;
    this.tracer = new RayTracer(scene.tree);
    this.inv = worldToCellMatrix(scene.transform, scene.origin);
    this.w = scene.size[0];
    this.h = scene.size[1];
    this.d = scene.size[2];
    this.slot = new Int32Array(gather.sites.length * FACES).fill(-1);
    this.coarse = makeRayBank(COARSE_RAYS, scene.transform);
    this.fine = makeRayBank(FINE_RAYS, scene.transform);
    this.room = makeRayBank(ROOM_RAYS, scene.transform);
  }

  private getSlot(source: number): number {
    let s = this.slot[source];
    if (s >= 0) return s;
    s = this.found++;
    if (s === this.sources.length) {
      const cap = s * 2;
      const nextSources = new Int32Array(cap);
      nextSources.set(this.sources);
      this.sources = nextSources;
      const nextRec = new Float64Array(cap * FACES);
      nextRec.set(this.received);
      this.received = nextRec;
    }
    this.slot[source] = s;
    this.sources[s] = source;
    const off = s * FACES;
    const rec = this.received;
    rec[off] = rec[off + 1] = rec[off + 2] = rec[off + 3] = rec[off + 4] = rec[off + 5] = 0;
    return s;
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
    const { tri, pt, patchPts, tracer } = this;
    const n3 = 3 * t,
      p9 = 9 * t;
    const nx = normals[n3],
      ny = normals[n3 + 1],
      nz = normals[n3 + 2];
    const na = axis === 0 ? ny : axis === 1 ? nz : nx;
    const nb = axis === 0 ? nz : axis === 1 ? nx : ny;
    const invNAxis = 1 / (axis === 0 ? nx : axis === 1 ? ny : nz);
    tri.a.fromArray(v, p9);
    tri.b.fromArray(v, p9 + 3);
    tri.c.fromArray(v, p9 + 6);
    const aAxis = axis === 0 ? tri.a.x : axis === 1 ? tri.a.y : tri.a.z;
    const aa = axis === 0 ? tri.a.y : axis === 1 ? tri.a.z : tri.a.x;
    const ab = axis === 0 ? tri.a.z : axis === 1 ? tri.a.x : tri.a.y;

    const bias = back ? -NORMAL_BIAS : NORMAL_BIAS;
    for (let k = 0; k < 4; k++) {
      const u = (gu + 0.25 + 0.5 * (k & 1)) * PATCH;
      const w = (gv + 0.25 + 0.5 * (k >> 1)) * PATCH;
      const cAxis = aAxis - ((u - aa) * na + (w - ab) * nb) * invNAxis;
      pt.set(
        axis === 0 ? cAxis : axis === 1 ? w : u,
        axis === 0 ? u : axis === 1 ? cAxis : w,
        axis === 0 ? w : axis === 1 ? u : cAxis
      );
      tri.closestPointToPoint(pt, pt);
      patchPts[3 * k] = pt.x + bias * nx;
      patchPts[3 * k + 1] = pt.y + bias * ny;
      patchPts[3 * k + 2] = pt.z + bias * nz;
    }

    let mask = 0,
      occluder = -1;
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
      for (let k = 0; k < 12; k += 3) {
        const px = patchPts[k],
          py = patchPts[k + 1],
          pz = patchPts[k + 2];
        if (occluder < 0 || !tracer.testOccluder(occluder, px, py, pz, dx, dy, dz)) {
          const r = tracer.anyHit(px, py, pz, dx, dy, dz, ix, iy, iz);
          if (r < 0) open++;
          else occluder = r;
        }
      }
      lit[litBase + h] = open;
      if (open !== 0) mask |= 1 << h;
    }

    litMask[patch * 2 + (back ? 1 : 0)] = mask;
    const side = back ? 2 : 1;
    Atomics.or(known, patch, mask !== 0 ? side | (side << 2) : side);
    return mask !== 0 ? patch : -1;
  }

  private patchAt(t: number, back: boolean, x: number, y: number, z: number): number {
    const patches = this.scene.patches;
    const o = 6 * t;
    const axis = patches[o],
      u0 = patches[o + 1],
      v0 = patches[o + 2],
      width = patches[o + 3],
      height = patches[o + 4];
    const pa = axis === 0 ? y : axis === 1 ? z : x;
    const pb = axis === 0 ? z : axis === 1 ? x : y;
    const pu = Math.max(0, Math.min(width - 1, Math.floor(pa * 2) - u0));
    const pv = Math.max(0, Math.min(height - 1, Math.floor(pb * 2) - v0));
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
    const inv = this.inv;
    const qx = inv[0] * hx + inv[4] * hy + inv[8] * hz + inv[12];
    const qy = inv[1] * hx + inv[5] * hy + inv[9] * hz + inv[13];
    const qz = inv[2] * hx + inv[6] * hy + inv[10] * hz + inv[14];
    const cx = Math.floor(qx),
      cy = Math.floor(qy),
      cz = Math.floor(qz);
    const fx = qx - cx,
      fy = qy - cy,
      fz = qz - cz;
    const w = this.w,
      h = this.h,
      d = this.d;
    const { index, reach } = this.gather;
    const interior = cx >= 0 && cy >= 0 && cz >= 0 && cx + 1 < w && cy + 1 < h && cz + 1 < d;
    const { probes, weights } = this;
    let count = 0,
      total = 0;
    for (let k = 0; k < 8; k++) {
      const ux = k & 1,
        uy = (k >> 1) & 1,
        uz = k >> 2;
      const px = cx + ux,
        py = cy + uy,
        pz = cz + uz;
      if (!interior && (px < 0 || py < 0 || pz < 0 || px >= w || py >= h || pz >= d)) continue;
      const probe = index[(pz * h + py) * w + px];
      if (probe < 0) continue;
      const dx = ux ? 1 - fx : fx,
        dy = uy ? 1 - fy : fy,
        dz = uz ? 1 - fz : fz;
      let weight = (1 - dx) * (1 - dy) * (1 - dz);
      const word = reach[probe];
      if (word !== 0) {
        let past = 0;
        const bx = (word >>> (REACH_BITS * (1 - ux))) & REACH_MAX;
        if (bx !== 0)
          past = Math.max(
            past,
            (dx * (REACH_MAX - 1)) / (bx === REACH_MAX ? REACH_LEAST : REACH_MAX - bx)
          );
        const by = (word >>> (REACH_BITS * (3 - uy))) & REACH_MAX;
        if (by !== 0)
          past = Math.max(
            past,
            (dy * (REACH_MAX - 1)) / (by === REACH_MAX ? REACH_LEAST : REACH_MAX - by)
          );
        const bz = (word >>> (REACH_BITS * (5 - uz))) & REACH_MAX;
        if (bz !== 0)
          past = Math.max(
            past,
            (dz * (REACH_MAX - 1)) / (bz === REACH_MAX ? REACH_LEAST : REACH_MAX - bz)
          );
        if (past > 1) {
          const drop = PAST_FALLOFF * (past - 1);
          weight *= drop >= PAST_LIMIT ? PAST_FLOOR : 2 ** -drop;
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

  private traceShared(probe: number, faces: number, set: SharedRaySet): void {
    const { tracer, sum, seen } = this;
    const { normals, albedo: albedos, levelNormals, sun, lit, litMask } = this.scene;
    const px = tracer.ox,
      py = tracer.oy,
      pz = tracer.oz;
    const probeHash = Math.imul(probe + 1, 0x27d4eb2d);
    const allSix = faces === 63;
    for (let f = 0; f < FACES; f++) if ((faces >> f) & 1) this.above[f] += set.aboveCount[f];

    const {
      dx: dxA,
      dy: dyA,
      dz: dzA,
      ix: ixA,
      iy: iyA,
      iz: izA,
      f0: f0A,
      f1: f1A,
      f2: f2A,
      g0: g0A,
      g1: g1A,
      g2: g2A,
      sector: secA,
      count,
    } = set;
    let prevSrc = -1,
      prevSlot = 0;
    for (let i = 0; i < count; i++) {
      const f0 = f0A[i],
        f1 = f1A[i],
        f2 = f2A[i];
      const g0 = allSix || (faces >> f0) & 1 ? g0A[i] : 0;
      const g1 = allSix || (faces >> f1) & 1 ? g1A[i] : 0;
      const g2 = allSix || (faces >> f2) & 1 ? g2A[i] : 0;
      if (g0 === 0 && g1 === 0 && g2 === 0) continue;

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

      const t = tracer.hitTri,
        albedo = albedos[t];
      if (albedo === 0) continue;
      const back = tracer.hitBack,
        side = back ? -1 : 1,
        n3 = 3 * t;
      const nx = side * normals[n3],
        ny = side * normals[n3 + 1],
        nz = side * normals[n3 + 2];
      const x = px + tracer.hitDist * dx,
        y = py + tracer.hitDist * dy,
        z = pz + tracer.hitDist * dz;

      const patch = this.patchAt(t, back, x, y, z);
      if (patch >= 0) {
        let m = litMask[patch * 2 + (back ? 1 : 0)];
        const litBase = patch * HOURS;
        const albQ = albedo * 0.25;
        while (m !== 0) {
          const low = m & -m,
            k = 31 - Math.clz32(low);
          m ^= low;
          const rad =
            albQ * (nx * sun[3 * k] + ny * sun[3 * k + 1] + nz * sun[3 * k + 2]) * lit[litBase + k];
          if (g0 > 0) sum[f0 * TERMS + SECTORS + k] += g0 * rad;
          if (g1 > 0) sum[f1 * TERMS + SECTORS + k] += g1 * rad;
          if (g2 > 0) sum[f2 * TERMS + SECTORS + k] += g2 * rad;
        }
      }

      const rnd = (Math.imul(3 * i + 1, 0x9e3779b1) ^ probeHash) >>> 0;
      const neighbour = this.beside(
        x + LOOKUP_BIAS * nx,
        y + LOOKUP_BIAS * ny,
        z + LOOKUP_BIAS * nz,
        rnd / 4294967296
      );
      if (neighbour < 0) continue;
      const baseSrc = neighbour * FACES;
      for (let a = 0; a < 3; a++) {
        const c = side * levelNormals[n3 + a];
        if (c * c <= 1e-4) continue;
        const src = baseSrc + 2 * a + (c > 0 ? 1 : 0);
        if (src !== prevSrc) {
          prevSrc = src;
          prevSlot = this.getSlot(src);
        }
        const rec = this.received,
          off = prevSlot * FACES,
          w = albedo * c * c;
        if (g0 > 0) rec[off + f0] += g0 * w;
        if (g1 > 0) rec[off + f1] += g1 * w;
        if (g2 > 0) rec[off + f2] += g2 * w;
      }
    }
  }

  private traceFaces(probe: number, bank: RayBank): void {
    for (let i = 0; i < this.found; i++) this.slot[this.sources[i]] = -1;
    this.found = 0;
    this.sum.fill(0);
    this.seen.fill(0);
    this.above.fill(0);

    const { size, origin, transform: m } = this.scene;
    const site = this.gather.sites[probe];
    const w = size[0],
      h = size[1];
    const sx = site % w,
      rem = (site - sx) / w,
      sy = rem % h,
      sz = (rem - sy) / h;
    const lx = origin[0] + 0.5 + sx,
      ly = origin[1] + 0.5 + sy,
      lz = origin[2] + 0.5 + sz;
    const bx = m[0] * lx + m[4] * ly + m[8] * lz + m[12];
    const by = m[1] * lx + m[5] * ly + m[9] * lz + m[13];
    const bz = m[2] * lx + m[6] * ly + m[10] * lz + m[14];

    const reachWord = this.gather.reach[probe];
    let free = 0;
    for (let face = 0; face < FACES; face++) {
      const bits = (reachWord >>> (REACH_BITS * (face ^ 1))) & REACH_MAX;
      const back = (REACH_MAX - bits) / (REACH_MAX - 1) - LOOKUP_BIAS;
      if (bits === 0 || back <= 0) {
        free |= 1 << face;
        continue;
      }
      const col = 4 * (face >> 1),
        scale = face & 1 ? -back : back;
      this.tracer.setOrigin(bx + m[col] * scale, by + m[col + 1] * scale, bz + m[col + 2] * scale);
      this.traceShared(probe, 1 << face, bank.half);
    }
    if (free !== 0) {
      this.tracer.setOrigin(bx, by, bz);
      this.traceShared(probe, free, bank.shared);
    }
    for (let face = 0; face < FACES; face++) {
      this.gather.access[probe * FACES + face] = this.above[face]
        ? this.seen[face] / this.above[face]
        : 0;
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
      const srcOff = from[s] * TERMS,
        rOff = s * FACES;
      for (let f = 0; f < FACES; f++) {
        const w = share[rOff + f];
        if (w === 0) continue;
        const fOff = f * TERMS;
        for (let k = 0; k < TERMS; k++) sum[fOff + k] += w * previous[srcOff + k];
      }
    }
  }

  measure(probe: number): void {
    this.traceFaces(probe, this.coarse);
    this.gather.direct.set(this.sum, probe * FACES * TERMS);
    this.measured.push({
      probe,
      sources: this.sources.slice(0, this.found),
      received: Float32Array.from(this.received.subarray(0, this.found * FACES)),
    });
  }

  bounce(previous: Float32Array, next: Float32Array): void {
    const direct = this.gather.direct,
      sum = this.sum;
    for (const link of this.measured) {
      const off = link.probe * FACES * TERMS;
      for (let k = 0; k < FACES * TERMS; k++) sum[k] = direct[off + k];
      this.follow(link.sources, link.received, link.sources.length, previous);
      for (let k = 0; k < FACES * TERMS; k++) next[off + k] = sum[k];
    }
  }

  last(probe: number, previous: Float32Array, next: Float32Array): void {
    const aOff = probe * FACES;
    let maxAccess = this.gather.access[aOff];
    for (let f = 1; f < FACES; f++) {
      if (this.gather.access[aOff + f] > maxAccess) maxAccess = this.gather.access[aOff + f];
    }
    this.traceFaces(probe, maxAccess < ROOM_SKY ? this.room : this.fine);
    this.follow(this.sources, this.received, this.found, previous);
    next.set(this.sum, probe * FACES * TERMS);
  }
}
