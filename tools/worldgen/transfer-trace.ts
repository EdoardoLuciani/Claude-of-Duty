import type { StaticWorld } from '../../src/physics/bvh.ts';
import { makeHitRecord } from '../../src/physics/math.ts';
import { MASK } from '../../src/physics/surfaces.ts';
import { HOURS, LOBES } from '../lib/transfer-constants.ts';
import { hitPatch, type Atlas } from './transfer-atlas.ts';
import type { Receivers } from './transfer-jobs.ts';

const RAYS = 32768;
function sphere(): Float64Array {
  const out = new Float64Array(4 * RAYS);
  for (let i = 0; i < RAYS; i++) {
    const y = ((i + 0.5) * 2) / RAYS - 1,
      a = i * 2.399963229728653 + 0.737,
      r = Math.sqrt(1 - y * y),
      x = r * Math.cos(a),
      z = r * Math.sin(a);
    let az = Math.atan2(z, x) / (2 * Math.PI);
    az -= Math.floor(az);
    out.set([x, y, z, Math.floor(y * 16) * 32 + Math.floor(az * 32)], 4 * i);
  }
  return out;
}
// Weighted spherical Lloyd fit over visible equal-solid-angle bins. Moment fields: xyz, cosine mass, unweighted count.
function coneEncoder(out: DataView): (bins: Float64Array, row: number) => void {
  const active: number[] = [],
    unit = new Float64Array(512 * 5),
    c = new Float64Array(3 * LOBES),
    s = new Float64Array(5 * LOBES),
    dist = new Float64Array(512);
  function dot(k: number, j: number): number {
    return c[3 * k] * unit[j] + c[3 * k + 1] * unit[j + 1] + c[3 * k + 2] * unit[j + 2];
  }
  return (bins, row): void => {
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
      out.setUint16(off + 2, Math.round((65535 * s[j + 4]) / (RAYS / 2)), true);
      out.setFloat16(off + 4, s[j + 3] * ((4 * Math.PI) / RAYS), true);
    }
  };
}
/** Reuse the same scratch for the entire shard. Sparse-reset the direct-index accumulator
 * in first-hit order; no per-receiver Map, boxed weights or per-edge iterator tuples. */
export function receiverTracer(
  w: StaticWorld,
  atlas: Atlas,
  rows: Receivers
): (row: number) => void {
  const dirs = sphere(),
    weights = new Float64Array(atlas.radiance.length / HOURS),
    touched = new Uint32Array(RAYS),
    bins = new Float64Array(512 * 5),
    sums = new Float64Array(HOURS),
    hit = makeHitRecord(),
    xyz = [0, 0, 0],
    cones = coneEncoder(new DataView(rows.sky.buffer, rows.sky.byteOffset, rows.sky.byteLength));
  return (row: number): void => {
    bins.fill(0);
    sums.fill(0);
    let used = 0;
    const i = 6 * row,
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
      if (w.raycast(x, y, z, dx, dy, dz, 1000, MASK.SIGHT, hit)) {
        xyz[0] = hit.px;
        xyz[1] = hit.py;
        xyz[2] = hit.pz;
        const id = hitPatch(atlas, hit.tri, xyz, !hit.frontFace);
        if (id >= 0) {
          if (weights[id] === 0) touched[used++] = id;
          weights[id] += cos * ((4 * Math.PI) / RAYS);
        }
      } else if (dy > 0) {
        const b = dirs[j + 3] * 5;
        bins[b] += cos * dx;
        bins[b + 1] += cos * dy;
        bins[b + 2] += cos * dz;
        bins[b + 3] += cos;
        bins[b + 4]++;
      }
    }
    for (let k = 0; k < used; k++) {
      const id = touched[k],
        wgt = weights[id],
        p = id * HOURS;
      weights[id] = 0;
      for (let h = 0; h < HOURS; h++) sums[h] += wgt * atlas.radiance[p + h];
    }
    rows.curves.set(sums, row * HOURS);
    cones(bins, row);
  };
}
