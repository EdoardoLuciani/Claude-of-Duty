import { Matrix4, Triangle, Vector3 } from 'three';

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
import { dominantAxis, inverse, RayTracer, type RayTree } from '../../src/physics/ray-tree.ts';
import { sharedInt32 } from './transfer-shared.ts';

/** Linear response of one probe face: irradiance per unit radiance of each sky sector, then per
 * unit sun beam at each hour. */
export const TERMS = SECTORS + HOURS;
const NORMAL_BIAS = 0.025;
const PATCH = 0.5;
const RANGE = 1000;
const CLASSIFY_RAYS = 96;
const COARSE_RAYS = 384;
const FINE_RAYS = 1024;
// A room is lit through a few small openings, so it needs far more rays to find them.
const ROOM_RAYS = 8192;
const ROOM_SKY = 0.1;
const VIEW_RAYS = 1500;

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
  /** Per triangle: projection axis, min U, min V, width and height in patches, first patch. */
  patches: Int32Array;
  /** How many of its four points are lit, for each patch and hour. Each side is filled in on first
   * use, for the hours it faces the sun. `known` flags those sides, then those the sun reaches. */
  lit: Uint8Array;
  known: Uint8Array;
}

export interface Lattice {
  /** Sites which something visible or a character would read, then those in free space. */
  wanted: Uint8Array;
  /** The reach word of each wanted site. */
  reach: Uint32Array;
  /** Sites within the playable bounds. */
  viewSites: Int32Array;
}

export interface Gather {
  sites: Uint32Array;
  /** Probe of each lattice site, or -1. */
  index: Int32Array;
  reach: Uint32Array;
  /** What each probe face measures: direct light, then with one more bounce per pass. The last
   * pass overwrites the first in `result`. */
  direct: Float32Array;
  bounced: Float32Array;
  result: Float32Array;
  /** Visible fraction of the sky above each face's plane. */
  access: Float32Array;
  /** The order to trace the last pass in. */
  lastOrder: Int32Array;
  faces: Uint8Array;
}

function sitePosition({
  size: [w, h],
  origin,
  transform,
}: Scene): (site: number, out: Vector3) => Vector3 {
  const m = new Matrix4().fromArray(transform);
  return (site, out) =>
    out
      .set(
        origin[0] + 0.5 + (site % w),
        origin[1] + 0.5 + (Math.floor(site / w) % h),
        origin[2] + 0.5 + Math.floor(site / (w * h))
      )
      .applyMatrix4(m);
}

/** From world space to lattice units, where a probe is a whole number. */
export function cellOf({
  transform,
  origin,
}: Pick<Scene, 'transform' | 'origin'>): (
  x: number,
  y: number,
  z: number,
  out: Vector3
) => Vector3 {
  const m = Float64Array.from(new Matrix4().fromArray(transform).invert().elements);
  for (let k = 0; k < 3; k++) m[12 + k] -= origin[k] + 0.5;
  return (x, y, z, out) =>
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
  /** Each direction, then its `inverse`s. */
  dirs: Float64Array;
  /** The sky sector each ray points at, or -1 below the horizon. */
  sector: Int8Array;
}

/** Equal-solid-angle directions, sorted into octants so successive rays share tree nodes. */
function makeSphereRays(rays: number): RayDirs {
  const golden = Math.PI * (3 - Math.sqrt(5)),
    dirs = Array.from({ length: rays }, (_, i): [number, number, number] => {
      const y = ((i + 0.5) * 2) / rays - 1,
        a = i * golden,
        r = Math.sqrt(1 - y * y);
      return [r * Math.cos(a), y, r * Math.sin(a)];
    }),
    key = ([x, y, z]: number[]): number =>
      ((Number(x < 0) * 4 + Number(y < 0) * 2 + Number(z < 0)) * 8 + Math.floor(4 * Math.abs(y))) *
        8 +
      Math.floor(8 * Math.abs(x));
  dirs.sort((a, b): number => key(a) - key(b));
  return {
    count: rays,
    dirs: Float64Array.from(dirs.flatMap((d): number[] => [...d, ...d.map(inverse)])),
    sector: Int8Array.from(dirs, ([x, y, z]): number => skySectorOf(x, y, z)),
  };
}

interface SharedRaySet extends RayDirs {
  /** Per ray and axis: the face it lights, and how much it counts there. */
  face: Uint8Array;
  gain: Float64Array;
  /** Rays towards the sky, by the face they light. */
  aboveCount: Int32Array;
}

/** Rays for the faces which share them, and for each which has its own. */
interface RayBank {
  shared: SharedRaySet;
  half: SharedRaySet;
}

function makeSharedRaySet(rays: number, t: readonly number[]): SharedRaySet {
  const base = makeSphereRays(rays);
  const area = (4 * Math.PI) / rays;
  const face = new Uint8Array(3 * rays),
    gain = new Float64Array(3 * rays),
    aboveCount = new Int32Array(FACES);
  for (let i = 0; i < 3 * rays; i++) {
    const o = 6 * Math.floor(i / 3),
      a = i % 3,
      dy = base.dirs[o + 1],
      c = base.dirs[o] * t[4 * a] + dy * t[4 * a + 1] + base.dirs[o + 2] * t[4 * a + 2];
    face[i] = 2 * a + Number(c > 0);
    gain[i] = area * Math.abs(c);
    if (dy > 0) aboveCount[face[i]]++;
  }
  return { ...base, face, gain, aboveCount };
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
  const layout = sharedInt32(triCount * 6);
  let count = 0;
  for (let t = 0; t < triCount; t++) {
    const n3 = 3 * t;
    const axis = dominantAxis(normals[n3], normals[n3 + 1], normals[n3 + 2]);
    const ka = (axis + 1) % 3,
      kb = (axis + 2) % 3,
      p9 = 9 * t;
    const amin = Math.min(positions[p9 + ka], positions[p9 + 3 + ka], positions[p9 + 6 + ka]);
    const amax = Math.max(positions[p9 + ka], positions[p9 + 3 + ka], positions[p9 + 6 + ka]);
    const bmin = Math.min(positions[p9 + kb], positions[p9 + 3 + kb], positions[p9 + 6 + kb]);
    const bmax = Math.max(positions[p9 + kb], positions[p9 + 3 + kb], positions[p9 + 6 + kb]);
    const u0 = Math.floor(amin / PATCH),
      u1 = Math.floor(amax / PATCH) + 1;
    const v0 = Math.floor(bmin / PATCH),
      v1 = Math.floor(bmax / PATCH) + 1;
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
  // One over how far a probe sees along an axis, by its stored reach.
  const behind = Float64Array.from(
    { length: REACH_MAX + 1 },
    (_, bits): number => (REACH_MAX - 1) / Math.max(REACH_MAX - bits, REACH_LEAST)
  );
  return ({ x, y, z }, probes, weights): number => {
    const cx = Math.floor(x),
      cy = Math.floor(y),
      cz = Math.floor(z);
    let count = 0;
    for (let k = 0; k < 8; k++) {
      const ux = k & 1,
        uy = (k >> 1) & 1,
        uz = k >> 2;
      const px = cx + ux,
        py = cy + uy,
        pz = cz + uz;
      if (px < 0 || py < 0 || pz < 0 || px >= w || py >= h || pz >= d) continue;
      const probe = index[(pz * h + py) * w + px];
      if (probe < 0) continue;
      const dx = Math.abs(x - cx - ux),
        dy = Math.abs(y - cy - uy),
        dz = Math.abs(z - cz - uz);
      let weight = (1 - dx) * (1 - dy) * (1 - dz);
      const word = reach[probe];
      // Skip the power where it is 1: the probe sees no wall, or the point is not past it.
      if (word !== 0) {
        const past = Math.max(
          dx * behind[(word >>> (REACH_BITS * (1 - ux))) & REACH_MAX],
          dy * behind[(word >>> (REACH_BITS * (3 - uy))) & REACH_MAX],
          dz * behind[(word >>> (REACH_BITS * (5 - uz))) & REACH_MAX]
        );
        if (past > 1) weight *= 2 ** -Math.min(PAST_FALLOFF * (past - 1), PAST_LIMIT);
      }
      probes[count] = probe;
      weights[count++] = weight;
    }
    return count;
  };
}

/** Look around from every site at eye height above a floor, and mark the probes that lighting
 * the view, or a character standing there, would read. */
export function makeViewer(scene: Scene, { wanted, viewSites }: Lattice): (index: number) => void {
  const { normals, size } = scene,
    [w, h, d] = size,
    tracer = new RayTracer(scene.tree),
    { count, dirs } = makeSphereRays(VIEW_RAYS),
    at = sitePosition(scene),
    cell = cellOf(scene),
    p = new Vector3(),
    q = new Vector3();
  const mark = (x: number, y: number, z: number): void => {
    if (x < 0 || y < 0 || z < 0 || x >= w || y >= h || z >= d) return;
    const site = (z * h + y) * w + x;
    // Most are marked already, and a write would take the cache line from the other workers.
    if (wanted[site] === 0) wanted[site] = 1;
  };
  return (index): void => {
    const site = viewSites[index];
    at(site, p);
    tracer.setOrigin(p.x, p.y, p.z);
    if (!tracer.firstHit(0, -1, 0, inverse(0), -1, inverse(0), 2)) return;
    if (tracer.hitBack || tracer.hitDist < 1) return;
    const x = site % w,
      y = Math.floor(site / w) % h,
      z = Math.floor(site / (w * h));
    for (let k = 0; k < 36; k++)
      mark(x + (k % 3) - 1, y + (Math.floor(k / 3) % 4) - 2, z + Math.floor(k / 12) - 1);
    for (let o = 0; o < 6 * count; o += 6) {
      const dx = dirs[o],
        dy = dirs[o + 1],
        dz = dirs[o + 2];
      if (
        !tracer.firstHit(dx, dy, dz, dirs[o + 3], dirs[o + 4], dirs[o + 5], RANGE) ||
        tracer.hitBack
      )
        continue;
      const n = 3 * tracer.hitTri,
        distance = tracer.hitDist;
      cell(
        p.x + distance * dx + LOOKUP_BIAS * normals[n],
        p.y + distance * dy + LOOKUP_BIAS * normals[n + 1],
        p.z + distance * dz + LOOKUP_BIAS * normals[n + 2],
        q
      ).floor();
      for (let k = 0; k < 8; k++) mark(q.x + (k & 1), q.y + ((k >> 1) & 1), q.z + (k >> 2));
    }
  };
}

/** Keep the wanted sites in free space, and measure their reach. */
export function makeClassifier(scene: Scene, { wanted, reach }: Lattice): (site: number) => void {
  const { transform: m } = scene,
    tracer = new RayTracer(scene.tree),
    { count, dirs } = makeSphereRays(CLASSIFY_RAYS),
    at = sitePosition(scene),
    p = new Vector3();
  return (site): void => {
    if (wanted[site] === 0) return;
    at(site, p);
    tracer.setOrigin(p.x, p.y, p.z);
    let back = 0;
    for (let o = 0; o < 6 * count; o += 6) {
      if (
        !tracer.firstHit(
          dirs[o],
          dirs[o + 1],
          dirs[o + 2],
          dirs[o + 3],
          dirs[o + 4],
          dirs[o + 5],
          RANGE
        ) ||
        !tracer.hitBack
      )
        continue;
      // Seeing the backs of surfaces means standing inside something.
      if (4 * ++back > CLASSIFY_RAYS) {
        wanted[site] = 0;
        return;
      }
    }
    let word = 0;
    for (let face = 0; face < FACES; face++) {
      const col = 4 * (face >> 1),
        s = face & 1 ? 1 : -1,
        dx = s * m[col],
        dy = s * m[col + 1],
        dz = s * m[col + 2];
      // Slightly past the next probe, so as not to miss a wall which lies exactly on it.
      if (tracer.firstHit(dx, dy, dz, inverse(dx), inverse(dy), inverse(dz), 1.01))
        word |= (REACH_MAX - Math.round((REACH_MAX - 1) * tracer.hitDist)) << (REACH_BITS * face);
    }
    reach[site] = word;
  };
}

interface LinkRecord {
  probe: number;
  sources: Int32Array;
  received: Float32Array;
}

/** Gather the light arriving at a probe. A hit reflects the sun on its patch, plus whatever the
 * previous pass measured at a probe beside it: each pass adds one bounce. The first passes share
 * their rays, so only `measure` traces them.
 *
 * A face with a wall within reach behind it mostly lights that wall, so it gathers where that wall
 * looks up its light: across an alley, the light at the probe can be nothing like it. */
export class ProbeGatherer {
  private readonly scene: Scene;
  private readonly gather: Gather;
  private readonly tracer: RayTracer;
  private readonly coarse: RayBank;
  private readonly fine: RayBank;
  private readonly room: RayBank;
  private readonly at: ReturnType<typeof sitePosition>;
  private readonly cell: ReturnType<typeof cellOf>;
  private readonly lookup: ReturnType<typeof probeLookup>;

  private readonly sum = new Float64Array(FACES * TERMS);
  private readonly seen = new Int32Array(FACES);
  private readonly probes = new Int32Array(8);
  private readonly weights = new Float64Array(8);
  private readonly tri = new Triangle();
  private readonly pt = new Vector3();
  private readonly patchPts = new Float64Array(12);

  // Rays land beside the same few probe faces: how much of the light at each such source every
  // face of the probe receives. Each ray finds at most three sources.
  private readonly slot: Int32Array;
  private readonly sources = new Int32Array(3 * ROOM_RAYS * (1 + FACES / 2));
  private readonly received = new Float64Array(this.sources.length * FACES);
  private found = 0;

  private readonly measured: LinkRecord[] = [];

  constructor(scene: Scene, gather: Gather) {
    this.scene = scene;
    this.gather = gather;
    this.tracer = new RayTracer(scene.tree);
    this.at = sitePosition(scene);
    this.cell = cellOf(scene);
    this.lookup = probeLookup(scene.size, gather.index, gather.reach);
    this.slot = new Int32Array(gather.sites.length * FACES).fill(-1);
    this.coarse = makeRayBank(COARSE_RAYS, scene.transform);
    this.fine = makeRayBank(FINE_RAYS, scene.transform);
    this.room = makeRayBank(ROOM_RAYS, scene.transform);
  }

  private getSlot(source: number): number {
    let s = this.slot[source];
    if (s >= 0) return s;
    s = this.slot[source] = this.found++;
    this.sources[s] = source;
    this.received.fill(0, s * FACES, (s + 1) * FACES);
    return s;
  }

  /** Trace the four points of one side of a half-metre patch into `lit`, and return the patch, or
   * -1 if the sun never reaches it. */
  private computePatch(
    t: number,
    back: boolean,
    patch: number,
    axis: number,
    gu: number,
    gv: number
  ): number {
    const { positions: v, normals, sun, lit, known } = this.scene;
    const { tri, pt, patchPts, tracer } = this;
    const n3 = 3 * t,
      p9 = 9 * t;
    const nx = normals[n3],
      ny = normals[n3 + 1],
      nz = normals[n3 + 2];
    const a = (axis + 1) % 3,
      b = (axis + 2) % 3;
    const invNAxis = 1 / normals[n3 + axis];
    tri.a.fromArray(v, p9);
    tri.b.fromArray(v, p9 + 3);
    tri.c.fromArray(v, p9 + 6);

    const bias = back ? -NORMAL_BIAS : NORMAL_BIAS;
    for (let k = 0; k < 4; k++) {
      const u = (gu + 0.25 + 0.5 * (k & 1)) * PATCH;
      const w = (gv + 0.25 + 0.5 * (k >> 1)) * PATCH;
      const offset = (u - v[p9 + a]) * normals[n3 + a] + (w - v[p9 + b]) * normals[n3 + b];
      pt.setComponent(a, u)
        .setComponent(b, w)
        .setComponent(axis, v[p9 + axis] - offset * invNAxis);
      tri.closestPointToPoint(pt, pt);
      patchPts[3 * k] = pt.x + bias * nx;
      patchPts[3 * k + 1] = pt.y + bias * ny;
      patchPts[3 * k + 2] = pt.z + bias * nz;
    }

    let reached = false,
      occluder = -1;
    const litBase = patch * HOURS;
    for (let h = 0; h < HOURS; h++) {
      const h3 = 3 * h;
      const dx = sun[h3],
        dy = sun[h3 + 1],
        dz = sun[h3 + 2];
      if (bias * (nx * dx + ny * dy + nz * dz) <= 0) continue;
      const ix = inverse(dx),
        iy = inverse(dy),
        iz = inverse(dz);
      let open = 0;
      for (let k = 0; k < 12; k += 3) {
        const px = patchPts[k],
          py = patchPts[k + 1],
          pz = patchPts[k + 2];
        if (occluder < 0 || !tracer.testOccluder(occluder, px, py, pz, dx, dy, dz, RANGE)) {
          const r = tracer.anyHit(px, py, pz, dx, dy, dz, ix, iy, iz, RANGE);
          if (r < 0) open++;
          else occluder = r;
        }
      }
      lit[litBase + h] = open;
      if (open !== 0) reached = true;
    }

    const side = back ? 2 : 1;
    // Racing workers write the same bytes.
    Atomics.or(known, patch, reached ? side | (side << 2) : side);
    return reached ? patch : -1;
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
    const pu = Math.max(0, Math.min(width - 1, Math.floor(pa / PATCH) - u0));
    const pv = Math.max(0, Math.min(height - 1, Math.floor(pb / PATCH) - v0));
    const patch = patches[o + 5] + pv * width + pu;
    const side = back ? 2 : 1;
    const flags = Atomics.load(this.scene.known, patch);
    if (!(flags & side)) return this.computePatch(t, back, patch, axis, u0 + pu, v0 + pv);
    return flags & (side << 2) ? patch : -1;
  }

  /** A random neighbour of a point, picked by its weight there. */
  private beside(hx: number, hy: number, hz: number, random: number): number {
    const { probes, weights } = this;
    const count = this.lookup(this.cell(hx, hy, hz, this.pt), probes, weights);
    let total = 0;
    for (let k = 0; k < count; k++) total += weights[k];
    let left = random * total;
    for (let k = 0; k < count; k++) {
      left -= weights[k];
      if (left <= 0) return probes[k];
    }
    return -1;
  }

  /** Add the light arriving at the tracer's origin to the faces in a bit mask: direct light to
   * `sum`, the rest to `received`.
   *
   * Allocate nothing per ray: shared memory counts towards each worker's heap, so gigabytes of
   * garbage would build up before it is collected. */
  private traceShared(probe: number, faces: number, set: SharedRaySet): void {
    const { tracer, sum, seen, received } = this;
    const { normals, albedo: albedos, levelNormals, sun, lit } = this.scene;
    const px = tracer.ox,
      py = tracer.oy,
      pz = tracer.oz;
    const probeHash = Math.imul(probe + 1, 0x27d4eb2d);
    const { count, dirs, sector, face: faceA, gain: gainA, aboveCount } = set;
    for (let i = 0; i < count; i++) {
      const r = 3 * i,
        end = r + 3;
      if (!((faces >> faceA[r]) & 1 || (faces >> faceA[r + 1]) & 1 || (faces >> faceA[r + 2]) & 1))
        continue;

      const o = 6 * i,
        dx = dirs[o],
        dy = dirs[o + 1],
        dz = dirs[o + 2];
      if (!tracer.firstHit(dx, dy, dz, dirs[o + 3], dirs[o + 4], dirs[o + 5], RANGE)) {
        const sec = sector[i];
        if (sec >= 0)
          for (let q = r; q < end; q++)
            if ((faces >> faceA[q]) & 1) {
              sum[faceA[q] * TERMS + sec] += gainA[q];
              seen[faceA[q]]++;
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
        const litBase = patch * HOURS;
        const albQ = albedo * 0.25;
        for (let k = 0; k < HOURS; k++) {
          const c = nx * sun[3 * k] + ny * sun[3 * k + 1] + nz * sun[3 * k + 2];
          if (c <= 0 || lit[litBase + k] === 0) continue;
          const rad = albQ * c * lit[litBase + k];
          for (let q = r; q < end; q++)
            if ((faces >> faceA[q]) & 1) sum[faceA[q] * TERMS + SECTORS + k] += gainA[q] * rad;
        }
      }

      // A hash, as `Rng` slows the whole bake by a fifth.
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
        const off = this.getSlot(src) * FACES,
          w = albedo * c * c;
        for (let q = r; q < end; q++)
          if ((faces >> faceA[q]) & 1) received[off + faceA[q]] += gainA[q] * w;
      }
    }
    for (let face = 0; face < FACES; face++)
      if ((faces >> face) & 1)
        this.gather.access[probe * FACES + face] = aboveCount[face]
          ? seen[face] / aboveCount[face]
          : 0;
  }

  /** Trace every face of a probe, each of them once. */
  private traceFaces(probe: number, bank: RayBank): void {
    for (let i = 0; i < this.found; i++) this.slot[this.sources[i]] = -1;
    this.found = 0;
    this.sum.fill(0);
    this.seen.fill(0);

    const m = this.scene.transform;
    const { x, y, z } = this.at(this.gather.sites[probe], this.pt);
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
      this.tracer.setOrigin(x + m[col] * scale, y + m[col + 1] * scale, z + m[col + 2] * scale);
      this.traceShared(probe, 1 << face, bank.half);
    }
    if (free !== 0) {
      this.tracer.setOrigin(x, y, z);
      this.traceShared(probe, free, bank.shared);
    }
  }

  /** Add to `sum` what a probe receives of the light at its sources. */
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

  /** Measure direct light with coarse rays, and keep what links the probe to others. */
  measure(probe: number): void {
    this.traceFaces(probe, this.coarse);
    this.gather.direct.set(this.sum, probe * FACES * TERMS);
    this.measured.push({
      probe,
      sources: this.sources.slice(0, this.found),
      received: Float32Array.from(this.received.subarray(0, this.found * FACES)),
    });
  }

  /** Add a bounce to every probe which this gatherer measured. */
  bounce(previous: Float32Array, next: Float32Array): void {
    const direct = this.gather.direct,
      sum = this.sum;
    for (const link of this.measured) {
      const off = link.probe * FACES * TERMS;
      for (let k = 0; k < FACES * TERMS; k++) sum[k] = direct[off + k];
      this.follow(link.sources, link.received, link.sources.length, previous);
      next.set(sum, off);
    }
  }

  /** Whether a probe sees so little sky that it needs a room's rays. */
  private inRoom(probe: number): boolean {
    for (let f = probe * FACES; f < (probe + 1) * FACES; f++)
      if (this.gather.access[f] >= ROOM_SKY) return false;
    return true;
  }

  /** Put rooms first in the last pass: they take the longest, so none should start late. */
  orderLast(): void {
    const { lastOrder } = this.gather;
    let lo = 0,
      hi = lastOrder.length;
    for (let probe = 0; probe < lastOrder.length; probe++)
      lastOrder[this.inRoom(probe) ? lo++ : --hi] = probe;
  }

  /** Add the last bounce, with fine rays. */
  last(probe: number, previous: Float32Array, next: Float32Array): void {
    this.traceFaces(probe, this.inRoom(probe) ? this.room : this.fine);
    this.follow(this.sources, this.received, this.found, previous);
    next.set(this.sum, probe * FACES * TERMS);
  }
}
