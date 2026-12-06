import type { StaticWorld } from '../../src/physics/bvh.ts';
import { SURFACE_NAMES, type SurfaceName } from '../../src/physics/surfaces.ts';
import { Celestial } from '../../src/sky/celestial.ts';
import { HOURS } from '../lib/transfer-format.ts';
import { shared } from './transfer-shared.ts';

export const NORMAL_BIAS = 0.025;
const PATCH = 0.5;
const SUBDIV = 4;
const FINE = PATCH / SUBDIV;
// Diffuse grey reflectances of the collision oracle, independent of the visual palette.
const ALBEDO: Record<SurfaceName, number> = {
  concrete: 0.27,
  metal: 0.1,
  wood: 0.16,
  dirt: 0.18,
  sand: 0.32,
  glass: 0.06,
  water: 0.04,
  foliage: 0.12,
  fabric: 0.14,
  flesh: 0.22,
  rubber: 0.04,
  plaster: 0.45,
};
export const REFLECTANCE = SURFACE_NAMES.map((s): number => ALBEDO[s]);

/** Samples of the authored sun path, concentrated near the two horizon crossings. */
export function sunClock(): { hours: Float32Array; directions: Float32Array } {
  const celestial = new Celestial();
  const hours = new Float32Array(HOURS),
    directions = new Float32Array(3 * HOURS);
  for (let h = 0; h < HOURS; h++) {
    const u = h / (HOURS - 1),
      hour = 4.15 + 15.7 * (u - (0.65 * Math.sin(2 * Math.PI * u)) / (2 * Math.PI));
    hours[h] = hour;
    const sun = celestial.setHour(hour).sun;
    sun
      .setY(Math.max(0.006, sun.y))
      .normalize()
      .toArray(directions, 3 * h);
  }
  return { hours, directions };
}

// Each half-plane adds at most one vertex to a convex polygon. A triangle
// clipped to a patch and then a sub-patch sees at most eight half-planes.
const polygon = (): Float64Array => new Float64Array(2 * (3 + 8));
function clip(
  p: Float64Array,
  count: number,
  out: Float64Array,
  axis: number,
  bound: number,
  sign: number
): number {
  let size = 0;
  for (let i = 0, a = 2 * (count - 1); i < 2 * count; a = i, i += 2) {
    const da = (p[a + axis] - bound) * sign,
      db = (p[i + axis] - bound) * sign;
    if (da >= 0 !== db >= 0) {
      const t = da / (da - db);
      out[size++] = p[a] + (p[i] - p[a]) * t;
      out[size++] = p[a + 1] + (p[i + 1] - p[a + 1]) * t;
    }
    if (db >= 0) {
      out[size++] = p[i];
      out[size++] = p[i + 1];
    }
  }
  return size / 2;
}
function strip(
  p: Float64Array,
  count: number,
  tmp: Float64Array,
  out: Float64Array,
  axis: number,
  lo: number,
  size: number
): number {
  return clip(tmp, clip(p, count, tmp, axis, lo, 1), out, axis, lo + size, -1);
}
function centroid(p: Float64Array, count: number, center: Float64Array): number {
  let area = 0,
    x = 0,
    y = 0;
  for (let a = 2; a + 2 < 2 * count; a += 2) {
    const z = (p[a] - p[0]) * (p[a + 3] - p[1]) - (p[a + 1] - p[1]) * (p[a + 2] - p[0]);
    area += z;
    x += z * (p[0] + p[a] + p[a + 2]);
    y += z * (p[1] + p[a + 1] + p[a + 3]);
  }
  if (Math.abs(area) < 1e-16) return 0;
  center[0] = x / (3 * area);
  center[1] = y / (3 * area);
  return Math.abs(area);
}
// Gather needs only these two arrays; do not retain or post the sun radiance.
export interface AtlasLayout {
  layouts: Int32Array;
  address: Int32Array;
}
export interface Atlas extends AtlasLayout {
  radiance: Float16Array;
}
// Per triangle: dominant axis, projected min U,V, width, height, rectangle offset.
interface PatchScratch {
  tri: Float64Array;
  row: Float64Array;
  patch: Float64Array;
  tmp: Float64Array;
  center: Float64Array;
}
function patchScratch(): PatchScratch {
  return {
    tri: polygon(),
    row: polygon(),
    patch: polygon(),
    tmp: polygon(),
    center: new Float64Array(2),
  };
}
function patches(
  w: StaticWorld,
  l: Int32Array,
  tr: number,
  scratch: PatchScratch,
  visit: (slot: number, u: number, v: number, vertices: number) => void
): void {
  const i = tr * 6,
    axis = l[i],
    a = (axis + 1) % 3,
    b = (axis + 2) % 3,
    off = 9 * tr;
  const { tri, row, patch, tmp, center } = scratch;
  for (let j = 0; j < 3; j++) {
    tri[2 * j] = w.pos[off + 3 * j + a];
    tri[2 * j + 1] = w.pos[off + 3 * j + b];
  }
  for (let y = 0; y < l[i + 4]; y++) {
    const v = (l[i + 2] + y) * PATCH,
      nr = strip(tri, 3, tmp, row, 1, v, PATCH);
    if (nr < 3) continue;
    for (let x = 0; x < l[i + 3]; x++) {
      const u = (l[i + 1] + x) * PATCH,
        np = strip(row, nr, tmp, patch, 0, u, PATCH);
      if (centroid(patch, np, center)) visit(l[i + 5] + y * l[i + 3] + x, u, v, np);
    }
  }
}
export function makeAtlas(w: StaticWorld): Atlas {
  const layouts = shared(Int32Array, w.triCount * 6);
  let slots = 0,
    count = 0;
  for (let tr = 0; tr < w.triCount; tr++) {
    const n = 3 * tr;
    let axis = 0;
    for (let a = 1; a < 3; a++) if (Math.abs(w.nrm[n + a]) > Math.abs(w.nrm[n + axis])) axis = a;
    const i = tr * 9,
      a = i + ((axis + 1) % 3),
      b = i + ((axis + 2) % 3),
      p = w.pos;
    const u = Math.floor(Math.min(p[a], p[a + 3], p[a + 6]) / PATCH),
      v = Math.floor(Math.min(p[b], p[b + 3], p[b + 6]) / PATCH);
    const nu = Math.floor(Math.max(p[a], p[a + 3], p[a + 6]) / PATCH) - u + 1,
      nv = Math.floor(Math.max(p[b], p[b + 3], p[b + 6]) / PATCH) - v + 1;
    layouts.set([axis, u, v, nu, nv, slots], 6 * tr);
    slots += nu * nv;
  }
  const address = shared(Int32Array, slots).fill(-1),
    scratch = patchScratch();
  const assign = (slot: number): void => {
    address[slot] = count++;
  };
  for (let tr = 0; tr < w.triCount; tr++) patches(w, layouts, tr, scratch, assign);
  return {
    layouts,
    address,
    radiance: shared(Float16Array, count * 2 * HOURS),
  };
}
export interface Footprints {
  points: Float32Array;
  counts: Uint8Array;
}
export const POINT_STRIDE = 4 * SUBDIV * SUBDIV;
export function emitterFootprints(atlas: Atlas): Footprints {
  const count = atlas.radiance.length / (2 * HOURS);
  return {
    points: shared(Float32Array, count * POINT_STRIDE),
    counts: shared(Uint8Array, count),
  };
}
/** Keep the clipped sub-point centroids and normalized areas once, in atlas order.
 * Both sides reuse the footprint, but never direct-light values or normal biases. */
export function footprintPreparer(
  w: StaticWorld,
  atlas: AtlasLayout,
  samples: Footprints
): (tr: number) => void {
  const coarse = patchScratch(),
    row = polygon(),
    cell = polygon();
  const { tmp, patch, center } = coarse,
    { layouts, address } = atlas;
  return (tr): void => {
    const axis = layouts[6 * tr],
      a = (axis + 1) % 3,
      b = (axis + 2) % 3,
      n = 3 * tr,
      o = 9 * tr;
    patches(w, layouts, tr, coarse, (slot, u, v, np): void => {
      const id = address[slot],
        base = id * POINT_STRIDE,
        points = samples.points;
      let ct = 0,
        total = 0;
      for (let y = 0; y < SUBDIV; y++) {
        const nr = strip(patch, np, tmp, row, 1, v + y * FINE, FINE);
        if (nr < 3) continue;
        for (let x = 0; x < SUBDIV; x++) {
          const area = centroid(cell, strip(row, nr, tmp, cell, 0, u + x * FINE, FINE), center);
          if (!area) continue;
          const j = base + 4 * ct++,
            px = center[0],
            py = center[1];
          points[j + a] = px;
          points[j + b] = py;
          points[j + axis] =
            w.pos[o + axis] -
            ((px - w.pos[o + a]) * w.nrm[n + a] + (py - w.pos[o + b]) * w.nrm[n + b]) /
              w.nrm[n + axis];
          points[j + 3] = area;
          total += area;
        }
      }
      // Slivers without a fine quadrature point use the same-triangle redirect.
      if (!ct) {
        address[slot] = -1;
        return;
      }
      samples.counts[id] = ct;
      for (let i = 0; i < ct; i++) points[base + 4 * i + 3] /= total;
    });
  };
}
export function hitPatch(atlas: AtlasLayout, tr: number, xyz: number[], back: boolean): number {
  const l = atlas.layouts,
    i = 6 * tr,
    a = (l[i] + 1) % 3,
    b = (l[i] + 2) % 3;
  const x = Math.min(l[i + 3] - 1, Math.max(0, Math.floor(xyz[a] / PATCH) - l[i + 1])),
    y = Math.min(l[i + 4] - 1, Math.max(0, Math.floor(xyz[b] / PATCH) - l[i + 2]));
  let patch = atlas.address[l[i + 5] + y * l[i + 3] + x];
  // The BVH accepts a barycentric epsilon at edges. Redirect within this triangle only.
  if (patch < 0) {
    let best = Infinity;
    for (let v = 0; v < l[i + 4]; v++)
      for (let u = 0; u < l[i + 3]; u++) {
        const id = atlas.address[l[i + 5] + v * l[i + 3] + u],
          d = (x - u) ** 2 + (y - v) ** 2;
        if (id >= 0 && d < best) {
          best = d;
          patch = id;
        }
      }
  }
  return patch < 0 ? -1 : 2 * patch + Number(back);
}
