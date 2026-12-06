import { HOURS, LOBES } from '../lib/transfer-constants.ts';
import { hitPatch, type AtlasLayout } from './transfer-atlas.ts';
import type { EmitterCurves } from './transfer-curves.ts';
import type { Receivers } from './transfer-jobs.ts';
import { firstHit, type RayTree } from './transfer-ray-tree.ts';

const TRACE_RANGE = 1000;
const SMALL_APERTURE = Math.PI / 8;
const MIN_BOUNCE = 1e-5;
const SPARSE = 2048;
const DENSE = 32768;
/** Equal-solid-angle Fibonacci quadrature, ordered by octant and angular tile
 * for cache locality. Reordering changes neither directions nor their weights. */
function sphere(rays: number): Float64Array {
  const out = new Float64Array(4 * rays),
    order = new Uint32Array(rays),
    keys = new Uint32Array(rays);
  for (let i = 0; i < rays; i++) {
    const y = ((i + 0.5) * 2) / rays - 1,
      a = i * 2.399963229728653 + 0.737,
      r = Math.sqrt(1 - y * y),
      x = r * Math.cos(a),
      z = r * Math.sin(a);
    const az = Math.atan2(z, x) / (2 * Math.PI);
    out.set([x, y, z, Math.floor(y * 16) * 32 + Math.floor((az - Math.floor(az)) * 32)], 4 * i);
    order[i] = i;
    keys[i] =
      (Number(y < 0) * 4 + Number(x < 0) * 2 + Number(z < 0)) * 4096 +
      Math.floor((az + 0.5) * 64) * 32 +
      Math.floor((y + 1) * 16);
  }
  order.sort((a, b): number => keys[a] - keys[b]);
  const sorted = new Float64Array(out.length);
  for (let j = 0; j < rays; j++) sorted.set(out.subarray(4 * order[j], 4 * order[j] + 4), 4 * j);
  return sorted;
}
// Weighted spherical Lloyd fit over visible equal-solid-angle bins. Moment fields: xyz, cosine mass, unweighted count.
function coneEncoder(out: DataView): (bins: Float64Array, row: number, rays: number) => void {
  const active: number[] = [],
    unit = new Float64Array(512 * 5),
    c = new Float64Array(3 * LOBES),
    s = new Float64Array(5 * LOBES),
    dist = new Float64Array(512);
  function dot(k: number, j: number): number {
    return c[3 * k] * unit[j] + c[3 * k + 1] * unit[j + 1] + c[3 * k + 2] * unit[j + 2];
  }
  return (bins, row, rays): void => {
    active.length = 0;
    s.fill(0);
    dist.fill(1);
    for (let j = 0; j < bins.length; j += 5)
      if (bins[j + 3]) {
        active.push(j);
        const len = Math.hypot(bins[j], bins[j + 1], bins[j + 2]);
        for (let a = 0; a < 3; a++) unit[j + a] = bins[j + a] / len;
      }
    if (active.length) {
      for (let k = 0; k < LOBES; k++) {
        let best = 0;
        for (let t = 1; t < active.length; t++)
          if (dist[t] * bins[active[t] + 3] > dist[best] * bins[active[best] + 3]) best = t;
        for (let a = 0; a < 3; a++) c[3 * k + a] = unit[active[best] + a];
        for (let t = 0; t < active.length; t++) dist[t] = Math.min(dist[t], 1 - dot(k, active[t]));
      }
      for (let it = 0; it < 12; it++) {
        s.fill(0);
        for (const j of active) {
          let best = 0,
            score = dot(0, j);
          for (let k = 1; k < LOBES; k++) {
            const v = dot(k, j);
            if (v > score) {
              score = v;
              best = k;
            }
          }
          for (let a = 0; a < 5; a++) s[best * 5 + a] += bins[j + a];
        }
        let move = 0;
        for (let k = 0; k < LOBES; k++) {
          const j = k * 5,
            len = Math.hypot(s[j], s[j + 1], s[j + 2]);
          if (!len) continue;
          move++;
          for (let a = 0; a < 3; a++) {
            const v = s[j + a] / len;
            move -= v * c[3 * k + a];
            c[3 * k + a] = v;
          }
        }
        if (move < 1e-8) break;
      }
    }
    for (let k = 0; k < LOBES; k++) {
      const j = 5 * k,
        len = Math.abs(s[j]) + Math.abs(s[j + 1]) + Math.abs(s[j + 2]) || 1;
      const off = (row * LOBES + k) * 6;
      out.setUint8(off, Math.round(127.5 * (1 + s[j] / len)));
      out.setUint8(off + 1, Math.round(127.5 * (1 + s[j + 2] / len)));
      out.setUint16(off + 2, Math.round((65535 * s[j + 4]) / (rays / 2)), true);
      out.setFloat16(off + 4, s[j + 3] * ((4 * Math.PI) / rays), true);
    }
  };
}
/** Open surfaces use the coarse gather. Refine a non-negligible signal seen
 * through less than an eighth of the cosine hemisphere: a few bright hits
 * through an opening otherwise dominate the relative error. No clock holdout,
 * map identity or probe position enters the decision. */
export function receiverTracer(
  tree: RayTree,
  atlas: AtlasLayout,
  palette: EmitterCurves,
  rows: Receivers
): (row: number) => void {
  const intersect = firstHit(tree, TRACE_RANGE),
    sparse = sphere(SPARSE),
    dense = sphere(DENSE);
  const weights = new Float64Array(palette.values.length / HOURS),
    touched = new Uint32Array(DENSE),
    bins = new Float64Array(512 * 5),
    sums = new Float64Array(HOURS),
    hit = { triangle: 0, distance: 0, back: false },
    xyz = [0, 0, 0],
    cones = coneEncoder(new DataView(rows.sky.buffer, rows.sky.byteOffset, rows.sky.byteLength));
  function gather(row: number, rays: number, dirs: Float64Array): number {
    sums.fill(0);
    bins.fill(0);
    let used = 0,
      sky = 0;
    const i = row * 6,
      f = rows.frames,
      x = f[i],
      y = f[i + 1],
      z = f[i + 2],
      nx = f[i + 3],
      ny = f[i + 4],
      nz = f[i + 5],
      area = (4 * Math.PI) / rays;
    for (let j = 0; j < dirs.length; j += 4) {
      const dx = dirs[j],
        dy = dirs[j + 1],
        dz = dirs[j + 2],
        cos = nx * dx + ny * dy + nz * dz;
      if (cos <= 0) continue;
      if (intersect(x, y, z, dx, dy, dz, hit)) {
        xyz[0] = x + hit.distance * dx;
        xyz[1] = y + hit.distance * dy;
        xyz[2] = z + hit.distance * dz;
        const patch = hitPatch(atlas, hit.triangle, xyz, hit.back),
          id = patch < 0 ? -1 : palette.index[patch];
        if (id >= 0) {
          if (weights[id] === 0) touched[used++] = id;
          weights[id] += cos * area;
        }
      } else if (dy > 0) {
        const b = dirs[j + 3] * 5;
        bins[b] += cos * dx;
        bins[b + 1] += cos * dy;
        bins[b + 2] += cos * dz;
        bins[b + 3] += cos;
        bins[b + 4]++;
        sky += cos;
      }
    }
    for (let k = 0; k < used; k++) {
      const id = touched[k],
        w = weights[id];
      weights[id] = 0;
      const p = id * HOURS;
      for (let h = 0; h < HOURS; h++) sums[h] += w * palette.values[p + h];
    }
    return sky * area;
  }
  return (row): void => {
    const sky = gather(row, SPARSE, sparse);
    const rays =
      sky < SMALL_APERTURE && (sky > 0 || sums.some((v): boolean => v > MIN_BOUNCE))
        ? DENSE
        : SPARSE;
    if (rays === DENSE) gather(row, rays, dense);
    rows.curves.set(sums, row * HOURS);
    cones(bins, row, rays);
  };
}
