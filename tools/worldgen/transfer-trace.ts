import {
  SCATTER_AZ,
  SCATTER_Y,
  SCATTER_BINS,
  encodeScatter,
  encodeOct,
} from '../../src/core/sky-transfer-grid.ts';
import { HOURS, LOBES } from '../../src/core/sky-transfer-grid.ts';
import { apertureSky } from './transfer-aperture.ts';
import { hitPatch, type AtlasLayout } from './transfer-atlas.ts';
import type { EmitterCurves } from './transfer-curves.ts';
import { incidentLookup, type IncidentCache } from './transfer-incident.ts';
import type { Receivers } from './transfer-jobs.ts';
import { firstHit, type RayTree } from './transfer-ray-tree.ts';

const TRACE_RANGE = 1000;
const SMALL_APERTURE = Math.PI / 8;
const MIN_BOUNCE = 1e-5;
const SPARSE = 1024;
const EXACT = 4; // The first pass integrated and stored the aperture cones.
const MID = 4096;
const DENSE = 12288;
/** Equal-solid-angle Fibonacci quadrature, ordered by octant and angular tile
 * for cache locality. Reordering changes neither directions nor their weights. */
function sphere(rays: number, phase = 0.737): Float64Array {
  const out = new Float64Array(4 * rays),
    order = new Uint32Array(rays),
    keys = new Uint32Array(rays);
  for (let i = 0; i < rays; i++) {
    const y = ((i + 0.5) * 2) / rays - 1,
      a = i * 2.399963229728653 + phase,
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
        off = (row * LOBES + k) * 6;
      out.setUint16(off, encodeOct(s[j], s[j + 1], s[j + 2]), true);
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
  rows: Receivers,
  normals: Float32Array,
  reflectance: Float32Array,
  cache: IncidentCache,
  final: boolean
): (row: number) => void {
  const aperture = apertureSky(tree),
    intersect = firstHit(tree, TRACE_RANGE),
    sparse = sphere(SPARSE),
    mid = sphere(MID - SPARSE, 2.19),
    broad = sphere(MID),
    dense = sphere(DENSE);
  const base = palette.values.length / HOURS,
    lookup = final ? incidentLookup(cache, rows.frames) : null;
  const weights = new Float64Array(base + cache.keys.length),
    touched = new Uint32Array(weights.length),
    reflected = new Float64Array(SCATTER_BINS),
    scatterView = new DataView(rows.scatter.buffer),
    bins = new Float64Array(512 * 5),
    apertureBins = new Float64Array(bins.length),
    sums = new Float64Array(HOURS),
    hit = { triangle: 0, distance: 0, back: false },
    xyz = new Float64Array(3),
    cones = coneEncoder(new DataView(rows.sky.buffer, rows.sky.byteOffset, rows.sky.byteLength));
  // Sample the rendering equation in reverse. Direct sky and the first solar
  // reflection use every primary ray. Continue a stratified subset at hits;
  // cosine sampling cancels the Lambertian cosine and π at subsequent vertices.
  const randomDirs = sphere(8192);
  let invDistance = 0;
  function gather(
    row: number,
    dirs: Float64Array,
    stride: number,
    stream = Math.imul(row + 1, 0x27d4eb2d)
  ): number {
    let used = 0,
      sky = 0;
    const i = row * 6,
      f = rows.frames,
      x = f[i],
      y = f[i + 1],
      z = f[i + 2],
      nx = f[i + 3],
      ny = f[i + 4],
      nz = f[i + 5];
    for (let j = 0; j < dirs.length; j += 4) {
      const dx = dirs[j],
        dy = dirs[j + 1],
        dz = dirs[j + 2],
        cos = nx * dx + ny * dy + nz * dz;
      if (cos <= 0) continue;
      if (intersect(x, y, z, dx, dy, dz, hit)) {
        if (!final) invDistance += cos / Math.max(0.01, hit.distance);
        let px = x,
          py = y,
          pz = z,
          vx = dx,
          vy = dy,
          vz = dz,
          throughput = cos;
        let seed = Math.imul((j >>> 2) + 1, 0x9e3779b1) ^ stream;
        for (let bounce = 0; ; bounce++) {
          px += hit.distance * vx;
          py += hit.distance * vy;
          pz += hit.distance * vz;
          xyz[0] = px;
          xyz[1] = py;
          xyz[2] = pz;
          const tr = hit.triangle,
            patch = hitPatch(atlas, tr, xyz, hit.back),
            id = patch < 0 ? -1 : palette.index[patch];
          if (id >= 0) {
            if (weights[id] === 0) touched[used++] = id;
            weights[id] += throughput;
          }
          const refl = reflectance[tr];
          if (refl === 0) break;
          throughput *= refl;
          const sign = hit.back ? -1 : 1,
            hx = sign * normals[3 * tr],
            hy = sign * normals[3 * tr + 1],
            hz = sign * normals[3 * tr + 2];
          if (lookup) {
            const next = lookup(px, py, pz, hx, hy, hz);
            if (next >= 0) {
              const id = base + next;
              if (weights[id] === 0) touched[used++] = id;
              weights[id] += throughput / Math.PI;
              break;
            }
          }
          if (bounce === 0) {
            if ((j >>> 2) % stride !== 0) break;
            throughput *= stride;
          }
          seed = Math.imul(seed ^ (seed >>> 16), 0x21f0aaad);
          seed = Math.imul(seed ^ (seed >>> 15), 0x735a2d97);
          seed ^= seed >>> 15;
          if (bounce >= 1) {
            if (seed >>> 0 >= refl * 4294967296) break;
            throughput /= refl;
          }
          const k = 4 * ((seed >>> 12) & 8191);
          // Normal plus uniform sphere direction, normalized, is cosine distributed.
          vx = hx + randomDirs[k];
          vy = hy + randomDirs[k + 1];
          vz = hz + randomDirs[k + 2];
          const inv = 1 / Math.sqrt(vx * vx + vy * vy + vz * vz);
          vx *= inv;
          vy *= inv;
          vz *= inv;
          px += hx * 0.001;
          py += hy * 0.001;
          pz += hz * 0.001;
          if (!intersect(px, py, pz, vx, vy, vz, hit)) {
            if (vy > 0) {
              const az = Math.atan2(vz, vx) / (2 * Math.PI) + 0.5;
              const bin =
                (Math.floor(az * SCATTER_AZ) % SCATTER_AZ) +
                SCATTER_AZ * Math.min(SCATTER_Y - 1, Math.floor(vy * SCATTER_Y));
              reflected[bin] += throughput;
            }
            break;
          }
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
      if (id < base) {
        const p = id * HOURS;
        for (let h = 0; h < HOURS; h++) sums[h] += w * palette.values[p + h];
      } else {
        const r = id - base,
          p = r * HOURS;
        for (let h = 0; h < HOURS; h++) sums[h] += w * cache.curves[p + h];
        for (let b = 0; b < SCATTER_BINS; b++) reflected[b] += w * cache.sky[r * SCATTER_BINS + b];
      }
    }
    return sky;
  }
  return (row): void => {
    sums.fill(0);
    bins.fill(0);
    reflected.fill(0);
    invDistance = 0;
    // The first pass already measured primary visibility. Pick the final budget
    // from that observation rather than dispatching and discarding a pilot.
    let rays = SPARSE,
      sky: number,
      enclosed: boolean,
      bounced = false;
    if (final) {
      const pilot = cache.pilot[row] & 3;
      enclosed = pilot === 3;
      rays = pilot >= 2 ? DENSE : pilot === 1 ? MID : SPARSE;
      // Neighbours with the same continuation stream can all miss the same
      // small opening. Pooling or interpolating those estimates won't recover
      // its light. In enclosed cells, continue every cache miss and scramble
      // by chart address so the pooled samples have independent directions.
      sky = gather(
        row,
        rays === DENSE ? dense : rays === MID ? broad : sparse,
        enclosed ? 1 : 4,
        Math.imul(enclosed ? cache.keys[row] : 1, 0x85ebca77)
      );
    } else {
      sky = gather(row, sparse, 2);
      let maxSum = 0;
      for (let h = 0; h < HOURS; h++) if (sums[h] > maxSum) maxSum = sums[h];
      const visibility = (sky * 4 * Math.PI) / SPARSE,
        peak = (maxSum * 4 * Math.PI) / SPARSE;
      enclosed = visibility < 0.05 && peak < 0.015;
      bounced =
        peak > MIN_BOUNCE ||
        reflected.some((v): boolean => (v * 4 * Math.PI) / SPARSE > MIN_BOUNCE);
      cache.pilot[row] =
        visibility < SMALL_APERTURE && (sky > 0 || bounced)
          ? enclosed
            ? 3
            : visibility < 0.05
              ? 2
              : 1
          : 0;
      if (enclosed && (sky > 0 || bounced)) {
        sky += gather(row, mid, 2);
        rays = MID;
      }
    }
    const area = (4 * Math.PI) / rays;
    for (let k = 0; k < HOURS; k++) sums[k] *= area;
    for (let k = 0; k < SCATTER_BINS; k++) reflected[k] *= area;
    if (final)
      bounced =
        sums.some((v): boolean => v > MIN_BOUNCE) || reflected.some((v): boolean => v > MIN_BOUNCE);
    const exact =
      !(cache.pilot[row] & EXACT) &&
      sky * area < 0.05 &&
      (sky > 0 || bounced) &&
      rows.frames[6 * row + 4] > -0.999999 &&
      aperture(rows.frames, 6 * row, apertureBins);
    if (exact) {
      cones(apertureBins, row, 4 * Math.PI);
      cache.pilot[row] |= EXACT;
    }
    if (!final) {
      const direct = exact ? apertureBins : bins,
        solid = exact ? 1 : area;
      cache.radiusSq[row] = Math.min(0.7, (0.15 * Math.PI) / (area * invDistance)) ** 2;
      for (let b = 0; b < 512; b++) {
        const y = (Math.floor(b / 32) + 0.5) / 16,
          a = ((b % 32) + 16) % 32;
        reflected[Math.floor(y * SCATTER_Y) * SCATTER_AZ + Math.floor((a * SCATTER_AZ) / 32)] +=
          direct[5 * b + 3] * solid;
      }
      cache.sky.set(reflected, row * SCATTER_BINS);
      cache.curves.set(sums, row * HOURS);
      return;
    }
    encodeScatter(scatterView, row, reflected);
    rows.curves.set(sums, row * HOURS);
    if (!(cache.pilot[row] & EXACT)) cones(bins, row, rays);
  };
}
