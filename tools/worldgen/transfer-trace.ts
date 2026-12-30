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
import { firstHit, type RayTree } from './transfer-ray-tree.ts';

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

export interface Scene {
  tree: RayTree;
  normals: Float32Array;
  positions: Float32Array;
  reflectance: Float32Array;
  /** Level space to world, rigid. */
  transform: readonly number[];
  origin: Int32Array;
  size: Int32Array;
  /** Where players can stand, in level space: minimum then maximum corner. */
  playable: readonly number[];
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
}
export interface Gather {
  sites: Uint32Array;
  /** Probe of each lattice site, or -1. */
  index: Int32Array;
  reach: Uint32Array;
  /** What each probe face measures of direct light, then in alternate passes. */
  direct: Float32Array;
  passes: [Float32Array, Float32Array];
  /** Visible fraction of the sky above each face's plane. */
  access: Float32Array;
}

/** Equal-solid-angle directions, sorted into octants so successive rays share tree nodes. */
function sphere(rays: number): Float64Array {
  const dirs = Array.from({ length: rays }, (_, i): [number, number, number] => {
    const y = ((i + 0.5) * 2) / rays - 1,
      a = i * Math.PI * (3 - Math.sqrt(5)),
      r = Math.sqrt(1 - y * y);
    return [r * Math.cos(a), y, r * Math.sin(a)];
  });
  const key = ([x, y, z]: number[]): number =>
    ((Number(x < 0) * 4 + Number(y < 0) * 2 + Number(z < 0)) * 8 + Math.floor(4 * Math.abs(y))) *
      8 +
    Math.floor(8 * Math.abs(x));
  return Float64Array.from(dirs.sort((a, b): number => key(a) - key(b)).flat());
}
function siteAxes({ transform: m }: Scene): number[] {
  return [0, 1, 2, 4, 5, 6, 8, 9, 10].map((i): number => m[i]);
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
export function cellOf(
  scene: Pick<Scene, 'transform' | 'origin'>
): (x: number, y: number, z: number, out: Vector3) => Vector3 {
  const inverse = new Matrix4().fromArray(scene.transform).invert(),
    [ox, oy, oz] = scene.origin;
  return (x, y, z, out) => {
    out.set(x, y, z).applyMatrix4(inverse);
    return out.set(out.x - ox - 0.5, out.y - oy - 0.5, out.z - oz - 0.5);
  };
}

/** Look around from every site at eye height above a floor, and mark the probes that lighting
 * the view, or a character standing there, would read. */
export function viewer(scene: Scene, { wanted }: Lattice): (site: number) => void {
  const { normals, size, origin, playable } = scene,
    [w, h] = size,
    intersect = firstHit(scene.tree),
    dirs = sphere(VIEW_RAYS),
    at = sitePosition(scene),
    cell = cellOf(scene),
    p = new Vector3(),
    q = new Vector3(),
    hit = { triangle: 0, distance: 0, back: false };
  const mark = (x: number, y: number, z: number): void => {
    if (x >= 0 && y >= 0 && z >= 0 && x < size[0] && y < size[1] && z < size[2])
      wanted[(z * h + y) * w + x] = 1;
  };
  return (site): void => {
    const x = site % w,
      y = Math.floor(site / w) % h,
      z = Math.floor(site / (w * h));
    if (
      [x, y, z].some(
        (c, k): boolean => c + origin[k] < playable[k] || c + origin[k] >= playable[k + 3]
      )
    )
      return;
    at(site, p);
    if (!intersect(p.x, p.y, p.z, 0, -1, 0, hit, 2) || hit.back || hit.distance < 1) return;
    for (let k = 0; k < 36; k++)
      mark(x + (k % 3) - 1, y + (Math.floor(k / 3) % 4) - 2, z + Math.floor(k / 12) - 1);
    for (let j = 0; j < dirs.length; j += 3) {
      const dx = dirs[j],
        dy = dirs[j + 1],
        dz = dirs[j + 2];
      if (!intersect(p.x, p.y, p.z, dx, dy, dz, hit) || hit.back) continue;
      const n = 3 * hit.triangle;
      cell(
        p.x + hit.distance * dx + LOOKUP_BIAS * normals[n],
        p.y + hit.distance * dy + LOOKUP_BIAS * normals[n + 1],
        p.z + hit.distance * dz + LOOKUP_BIAS * normals[n + 2],
        q
      ).floor();
      for (let k = 0; k < 8; k++) mark(q.x + (k & 1), q.y + ((k >> 1) & 1), q.z + (k >> 2));
    }
  };
}

/** Keep the wanted sites in free space, and measure their reach. */
export function classifier(scene: Scene, { wanted, reach }: Lattice): (site: number) => void {
  const intersect = firstHit(scene.tree),
    dirs = sphere(CLASSIFY_RAYS),
    axes = siteAxes(scene),
    at = sitePosition(scene),
    p = new Vector3(),
    hit = { triangle: 0, distance: 0, back: false };
  return (site): void => {
    if (!wanted[site]) return;
    at(site, p);
    let back = 0;
    for (let j = 0; j < dirs.length; j += 3)
      if (intersect(p.x, p.y, p.z, dirs[j], dirs[j + 1], dirs[j + 2], hit) && hit.back) back++;
    // Seeing the backs of surfaces means standing inside something.
    if (4 * back > CLASSIFY_RAYS) {
      wanted[site] = 0;
      return;
    }
    let word = 0;
    for (let face = 0; face < FACES; face++) {
      const a = 3 * (face >> 1),
        s = face & 1 ? 1 : -1;
      // Slightly past the next probe, so as not to miss a wall which lies exactly on it.
      if (intersect(p.x, p.y, p.z, s * axes[a], s * axes[a + 1], s * axes[a + 2], hit, 1.01))
        word |= (REACH_MAX - Math.round((REACH_MAX - 1) * hit.distance)) << (REACH_BITS * face);
    }
    reach[site] = word;
  };
}

/** Find the hours of one side of a half-metre patch in `lit`, tracing its four points on first use,
 * or -1 if the sun never reaches it. */
function patchHours(
  scene: Scene
): (triangle: number, back: boolean, x: number, y: number, z: number) => number {
  const { patches, positions: v, normals, sun, lit, known } = scene,
    intersect = firstHit(scene.tree),
    hit = { triangle: 0, distance: 0, back: false },
    corners = new Triangle(),
    points = Array.from({ length: 4 }, (): Vector3 => new Vector3());
  return (t, back, x, y, z): number => {
    const o = 6 * t,
      axis = patches[o],
      u0 = patches[o + 1],
      v0 = patches[o + 2],
      width = patches[o + 3],
      height = patches[o + 4],
      n = 3 * t,
      nx = normals[n],
      ny = normals[n + 1],
      nz = normals[n + 2],
      a = (axis + 1) % 3,
      b = (axis + 2) % 3,
      pu = clamp(Math.floor((a === 0 ? x : a === 1 ? y : z) / PATCH) - u0, 0, width - 1),
      pv = clamp(Math.floor((b === 0 ? x : b === 1 ? y : z) / PATCH) - v0, 0, height - 1),
      patch = patches[o + 5] + pv * width + pu,
      side = back ? 2 : 1,
      flags = Atomics.load(known, patch);
    if (flags & side) return flags & (side << 2) ? patch * HOURS : -1;
    corners.a.fromArray(v, 9 * t);
    corners.b.fromArray(v, 9 * t + 3);
    corners.c.fromArray(v, 9 * t + 6);
    for (const [k, p] of points.entries()) {
      const u = (u0 + pu + 0.25 + 0.5 * (k & 1)) * PATCH,
        w = (v0 + pv + 0.25 + 0.5 * (k >> 1)) * PATCH;
      p.setComponent(a, u).setComponent(b, w);
      p.setComponent(
        axis,
        corners.a.getComponent(axis) -
          ((u - corners.a.getComponent(a)) * normals[n + a] +
            (w - corners.a.getComponent(b)) * normals[n + b]) /
            normals[n + axis]
      );
      corners.closestPointToPoint(p, p);
    }
    const bias = back ? -NORMAL_BIAS : NORMAL_BIAS;
    let reached = false;
    for (let h = 0; h < HOURS; h++) {
      const dx = sun[3 * h],
        dy = sun[3 * h + 1],
        dz = sun[3 * h + 2];
      if (bias * (nx * dx + ny * dy + nz * dz) <= 0) continue;
      let open = 0;
      for (const p of points)
        if (!intersect(p.x + bias * nx, p.y + bias * ny, p.z + bias * nz, dx, dy, dz, hit)) open++;
      lit[patch * HOURS + h] = open;
      if (open) reached = true;
    }
    // Racing workers write the same bytes.
    Atomics.or(known, patch, reached ? side | (side << 2) : side);
    return reached ? patch * HOURS : -1;
  };
}

/** Project each triangle's bounding rectangle onto its dominant axis, in patches. */
export function layoutPatches(positions: Float32Array, normals: Float32Array): [number[], number] {
  const layout: number[] = [];
  let count = 0;
  for (let t = 0; t < normals.length / 3; t++) {
    const size = [0, 1, 2].map((k): number => Math.abs(normals[3 * t + k])),
      axis = size.indexOf(Math.max(...size)),
      [[u0, u1], [v0, v1]] = [(axis + 1) % 3, (axis + 2) % 3].map((k): number[] => {
        const c = [0, 3, 6].map((i): number => positions[9 * t + i + k]);
        return [Math.floor(Math.min(...c) / PATCH), Math.floor(Math.max(...c) / PATCH) + 1];
      });
    layout.push(axis, u0, v0, u1 - u0, v1 - v0, count);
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

/** Gather the light arriving at a probe. A hit reflects the sun on its patch, plus whatever the
 * previous pass measured at a probe beside it: each pass adds one bounce. The first passes share
 * their rays, so only `direct` traces them.
 *
 * A face with a wall within reach behind it mostly lights that wall, so it gathers where that wall
 * looks up its light: across an alley, the light at the probe can be nothing like it. */
export function gatherer(
  scene: Scene,
  { sites, index, reach, direct, access }: Gather
): {
  /** Measure direct light with coarse rays, and keep what links the probe to others. */
  direct: (probe: number) => void;
  /** Add a bounce to every probe which this gatherer measured. */
  bounce: (previous: Float32Array, next: Float32Array) => void;
  /** Add the last bounce, with fine rays. */
  last: (probe: number, previous: Float32Array, next: Float32Array) => void;
} {
  const { size, normals, reflectance, sun, lit } = scene,
    intersect = firstHit(scene.tree),
    lookup = probeLookup(size, index, reach),
    probes = new Int32Array(8),
    weights = new Float64Array(8),
    patchAt = patchHours(scene),
    at = sitePosition(scene),
    cell = cellOf(scene),
    axes = siteAxes(scene),
    // For the faces which share their rays, and for each which has its own.
    [coarse, fine, room] = [COARSE_RAYS, FINE_RAYS, ROOM_RAYS].map((rays): Float64Array[] => [
      sphere(rays),
      sphere(rays / 2),
    ]),
    p = new Vector3(),
    q = new Vector3(),
    hit = { triangle: 0, distance: 0, back: false },
    // Per face, how much one ray counts: its solid angle times the cosine.
    gain = new Float64Array(FACES),
    sum = new Float64Array(FACES * TERMS),
    seen = new Float64Array(FACES),
    above = new Float64Array(FACES),
    // Rays land beside the same few probe faces: how much of the light at each such source every
    // face of the probe receives. Each ray finds at most three sources.
    slots = new Int32Array(sites.length * FACES).fill(-1),
    sources = new Int32Array(3 * ROOM_RAYS * (1 + FACES / 2)),
    received = new Float64Array(sources.length * FACES),
    measured: { probe: number; end: number }[] = [];
  let found = 0,
    // The links of measured probes, one after another: a source and a face, and the gain.
    ends = new Int32Array(1 << 16),
    gains = new Float32Array(ends.length),
    linked = 0;
  // A random neighbour of a point, picked by its weight there.
  const beside = (random: number): number => {
    const count = lookup(q, probes, weights);
    let total = 0;
    for (let k = 0; k < count; k++) total += weights[k];
    let left = random * total;
    for (let k = 0; k < count; k++) if ((left -= weights[k]) <= 0) return probes[k];
    return -1;
  };
  /** Add the light arriving at `p` to the faces in a bit mask: direct light to `sum`, the rest to
   * `received`. */
  const trace = (probe: number, dirs: Float64Array, faces: number): void => {
    const area = (4 * Math.PI) / (dirs.length / 3);
    // Allocate nothing per ray: shared memory counts towards each worker's heap, so it would let
    // hundreds of megabytes of garbage build up.
    for (let j = 0; j < dirs.length; j += 3) {
      const dx = dirs[j],
        dy = dirs[j + 1],
        dz = dirs[j + 2];
      let facing = false;
      gain.fill(0);
      for (let a = 0; a < 3; a++) {
        const c = dx * axes[3 * a] + dy * axes[3 * a + 1] + dz * axes[3 * a + 2],
          face = 2 * a + Number(c > 0);
        if (!((faces >> face) & 1)) continue;
        facing = true;
        gain[face] = area * Math.abs(c);
        if (dy > 0) above[face]++;
      }
      if (!facing) continue;
      if (!intersect(p.x, p.y, p.z, dx, dy, dz, hit)) {
        if (dy <= 0) continue;
        let row = 0;
        while (dy > SKY_ROWS[row + 1]) row++;
        const az = Math.floor((Math.atan2(dz, dx) / (2 * Math.PI) + 0.5) * SKY_AZ) % SKY_AZ,
          sector = row * SKY_AZ + az;
        for (let face = 0; face < FACES; face++)
          if (gain[face] > 0) {
            sum[face * TERMS + sector] += gain[face];
            seen[face]++;
          }
        continue;
      }
      const t = hit.triangle,
        albedo = reflectance[t] / Math.PI;
      if (!albedo) continue;
      const side = hit.back ? -1 : 1,
        nx = side * normals[3 * t],
        ny = side * normals[3 * t + 1],
        nz = side * normals[3 * t + 2],
        x = p.x + hit.distance * dx,
        y = p.y + hit.distance * dy,
        z = p.z + hit.distance * dz,
        patch = patchAt(t, hit.back, x, y, z);
      if (patch >= 0)
        for (let k = 0; k < HOURS; k++) {
          const c = nx * sun[3 * k] + ny * sun[3 * k + 1] + nz * sun[3 * k + 2];
          if (c <= 0 || !lit[patch + k]) continue;
          const radiance = (albedo * c * lit[patch + k]) / 4;
          for (let face = 0; face < FACES; face++)
            sum[face * TERMS + SECTORS + k] += gain[face] * radiance;
        }
      cell(x + LOOKUP_BIAS * nx, y + LOOKUP_BIAS * ny, z + LOOKUP_BIAS * nz, q);
      // A hash, as `Rng` slows the whole bake by a fifth.
      const random = (Math.imul(j + 1, 0x9e3779b1) ^ Math.imul(probe + 1, 0x27d4eb2d)) >>> 0,
        neighbour = beside(random / 2 ** 32);
      if (neighbour < 0) continue;
      for (let a = 0; a < 3; a++) {
        const c = nx * axes[3 * a] + ny * axes[3 * a + 1] + nz * axes[3 * a + 2],
          source = neighbour * FACES + 2 * a + Number(c > 0);
        if (c * c <= 1e-4) continue;
        let slot = slots[source];
        if (slot < 0) {
          slot = slots[source] = found++;
          sources[slot] = source;
          received.fill(0, slot * FACES, (slot + 1) * FACES);
        }
        for (let face = 0; face < FACES; face++)
          received[slot * FACES + face] += gain[face] * albedo * c * c;
      }
    }
  };
  /** Trace every face of a probe. */
  const traceFaces = (probe: number, [shared, single]: Float64Array[]): void => {
    for (let slot = 0; slot < found; slot++) slots[sources[slot]] = -1;
    found = 0;
    sum.fill(0);
    seen.fill(0);
    above.fill(0);
    let free = 0;
    for (let face = 0; face < FACES; face++) {
      const bits = (reach[probe] >>> (REACH_BITS * (face ^ 1))) & REACH_MAX,
        back = (REACH_MAX - bits) / (REACH_MAX - 1) - LOOKUP_BIAS;
      if (!bits || back <= 0) {
        free |= 1 << face;
        continue;
      }
      q.fromArray(axes, 3 * (face >> 1));
      at(sites[probe], p).addScaledVector(q, face & 1 ? -back : back);
      trace(probe, single, 1 << face);
    }
    at(sites[probe], p);
    trace(probe, shared, free);
    for (let face = 0; face < FACES; face++)
      access[probe * FACES + face] = above[face] ? seen[face] / above[face] : 0;
  };
  const follow = (source: number, face: number, gain: number, previous: Float32Array): void => {
    const from = source * TERMS,
      to = face * TERMS;
    for (let k = 0; k < TERMS; k++) sum[to + k] += gain * previous[from + k];
  };
  return {
    direct: (probe): void => {
      traceFaces(probe, coarse);
      direct.set(sum, probe * FACES * TERMS);
      if (linked + found * FACES > ends.length) {
        const [oldEnds, oldGains] = [ends, gains];
        ends = new Int32Array(2 * (linked + found * FACES));
        gains = new Float32Array(ends.length);
        ends.set(oldEnds);
        gains.set(oldGains);
      }
      for (let i = 0; i < found * FACES; i++) {
        if (!received[i]) continue;
        ends[linked] = sources[Math.floor(i / FACES)] * FACES + (i % FACES);
        gains[linked++] = received[i];
      }
      measured.push({ probe, end: linked });
    },
    bounce: (previous, next): void => {
      let i = 0;
      for (const { probe, end } of measured) {
        const at = probe * FACES * TERMS;
        sum.set(direct.subarray(at, at + sum.length));
        for (; i < end; i++)
          follow(Math.floor(ends[i] / FACES), ends[i] % FACES, gains[i], previous);
        next.set(sum, at);
      }
    },
    last: (probe, previous, next): void => {
      const dim = Math.max(...access.subarray(probe * FACES, (probe + 1) * FACES)) < ROOM_SKY;
      traceFaces(probe, dim ? room : fine);
      for (let i = 0; i < found * FACES; i++)
        if (received[i]) follow(sources[Math.floor(i / FACES)], i % FACES, received[i], previous);
      next.set(sum, probe * FACES * TERMS);
    },
  };
}
