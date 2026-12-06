import type { StaticWorld } from '../../src/physics/bvh.ts';
import { MASK, SURFACE_NAMES, type SurfaceName } from '../../src/physics/surfaces.ts';
import { Celestial } from '../../src/sky/celestial.ts';
import { HOURS } from '../lib/transfer-format.ts';

type Point = [number, number];
const PATCH = 0.5;
const FINE = PATCH / 4;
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
const REFLECTANCE = SURFACE_NAMES.map((s): number => ALBEDO[s]);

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

function clip(p: Point[], axis: 0 | 1, bound: number, sign: number): Point[] {
  const out: Point[] = [];
  if (!p.length) return out;
  let a = p[p.length - 1],
    da = (a[axis] - bound) * sign;
  for (const b of p) {
    const db = (b[axis] - bound) * sign;
    if (da >= 0 !== db >= 0) {
      const t = da / (da - db);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
    if (db >= 0) out.push(b);
    a = b;
    da = db;
  }
  return out;
}
function strip(p: Point[], axis: 0 | 1, lo: number, size: number): Point[] {
  return clip(clip(p, axis, lo, 1), axis, lo + size, -1);
}
function centroid(p: Point[]): [number, number, number] {
  let area = 0,
    x = 0,
    y = 0;
  for (let j = 1; j + 1 < p.length; j++) {
    const o = p[0],
      a = p[j],
      b = p[j + 1],
      z = (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    area += z;
    x += z * (o[0] + a[0] + b[0]);
    y += z * (o[1] + a[1] + b[1]);
  }
  return Math.abs(area) < 1e-16 ? [0, 0, 0] : [x / (3 * area), y / (3 * area), Math.abs(area)];
}
export interface Atlas {
  layouts: Int32Array;
  address: Int32Array;
  radiance: Float16Array;
}
// Per triangle: dominant axis, projected min U,V, width, height, rectangle offset.
function patches(
  w: StaticWorld,
  l: Int32Array,
  tr: number,
  visit: (slot: number, u: number, v: number, poly: Point[]) => void
): void {
  const i = tr * 6,
    axis = l[i],
    a = (axis + 1) % 3,
    b = (axis + 2) % 3,
    off = 9 * tr;
  const tri: Point[] = [0, 3, 6].map((j): Point => [w.pos[off + j + a], w.pos[off + j + b]]);
  for (let y = 0; y < l[i + 4]; y++) {
    const v = (l[i + 2] + y) * PATCH,
      row = strip(tri, 1, v, PATCH);
    if (row.length < 3) continue;
    for (let x = 0; x < l[i + 3]; x++) {
      const u = (l[i + 1] + x) * PATCH,
        p = strip(row, 0, u, PATCH);
      if (centroid(p)[2]) visit(l[i + 5] + y * l[i + 3] + x, u, v, p);
    }
  }
}
export function makeAtlas(w: StaticWorld): Atlas {
  const layouts = new Int32Array(new SharedArrayBuffer(w.triCount * 24));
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
  const address = new Int32Array(new SharedArrayBuffer(slots * 4)).fill(-1);
  for (let tr = 0; tr < w.triCount; tr++)
    patches(w, layouts, tr, (slot): void => {
      address[slot] = count++;
    });
  return {
    layouts,
    address,
    radiance: new Float16Array(new SharedArrayBuffer(count * 2 * HOURS * 2)),
  };
}
/** Positive/negative triangle sides never share a direct-light value. Averages are by clipped area, not texel count. */
export function shadeTriangle(w: StaticWorld, atlas: Atlas, tr: number, dirs: Float32Array): void {
  const { layouts, address, radiance } = atlas,
    axis = layouts[tr * 6],
    a = (axis + 1) % 3,
    b = (axis + 2) % 3,
    n = w.nrm.subarray(3 * tr, 3 * tr + 3),
    origin = w.pos.subarray(9 * tr, 9 * tr + 3),
    point = [0, 0, 0];
  const inc = new Float32Array(HOURS),
    rho = REFLECTANCE[w.surface[tr]];
  for (let h = 0; h < HOURS; h++)
    inc[h] =
      (rho * (dirs[h * 3] * n[0] + dirs[h * 3 + 1] * n[1] + dirs[h * 3 + 2] * n[2])) / Math.PI;
  const fine = new Float32Array(16 * 4);
  patches(w, layouts, tr, (slot, u, v, poly): void => {
    let ct = 0,
      total = 0;
    for (let y = 0; y < 4; y++) {
      const row = strip(poly, 1, v + y * FINE, FINE);
      if (row.length < 3) continue;
      for (let x = 0; x < 4; x++) {
        const [px, py, area] = centroid(strip(row, 0, u + x * FINE, FINE));
        if (!area) continue;
        point[a] = px;
        point[b] = py;
        point[axis] = origin[axis] - ((px - origin[a]) * n[a] + (py - origin[b]) * n[b]) / n[axis];
        fine.set(point, ct * 4);
        fine[ct * 4 + 3] = area;
        ct++;
        total += area;
      }
    }
    // A sliver can survive the coarse polygon test while every fine piece is
    // below the centroid area epsilon. It has no quadrature point: use the
    // ordinary same-triangle boundary redirect, never divide by zero.
    if (ct === 0) {
      address[slot] = -1;
      return;
    }
    for (let h = 0; h < HOURS; h++) {
      const d = 3 * h,
        bias = inc[h] < 0 ? -0.025 : 0.025,
        bx = n[0] * bias,
        by = n[1] * bias,
        bz = n[2] * bias;
      let lit = 0;
      for (let i = 0; i < ct * 4; i += 4)
        if (
          !w.raycastAny(
            fine[i] + bx,
            fine[i + 1] + by,
            fine[i + 2] + bz,
            dirs[d],
            dirs[d + 1],
            dirs[d + 2],
            1000,
            MASK.SIGHT
          )
        )
          lit += fine[i + 3];
      radiance[(address[slot] * 2 + Number(bias < 0)) * HOURS + h] =
        (Math.abs(inc[h]) * lit) / total;
    }
  });
}
export function hitPatch(atlas: Atlas, tr: number, xyz: number[], back: boolean): number {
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
