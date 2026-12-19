import { HOURS } from '../../src/core/sky-transfer-grid.ts';
import type { StaticWorld } from '../../src/physics/bvh.ts';
import { REFLECTANCE } from '../../src/physics/diffuse-reflectance.ts';
import { BARY_EPS } from '../../src/physics/math.ts';
import { MASK } from '../../src/physics/surfaces.ts';
import { type Atlas, type Footprints, NORMAL_BIAS, POINT_STRIDE } from './transfer-atlas.ts';

// Tile size affects list length and build cost, not the quadrature resolution.
const CELL = 0.125;
// One guard tile covers biased edge samples. Keep the second tile in the
// projection origin: shifting it changes rounding at coplanar depth ties.
const TILE_PADDING = 2;
interface LightView {
  dx: number;
  dy: number;
  dz: number;
  ux: number;
  uz: number;
  vx: number;
  vy: number;
  vz: number;
  u0: number;
  v0: number;
  width: number;
  height: number;
}
function lightView(b: Float32Array, dx: number, dy: number, dz: number): LightView {
  const l = Math.hypot(dx, dz),
    ux = (l ? dz / l : 1) / CELL,
    uz = (l ? -dx / l : 0) / CELL,
    vx = dy * uz,
    vy = l / CELL,
    vz = -dy * ux;
  let umin = Infinity,
    umax = -Infinity,
    vmin = Infinity,
    vmax = -Infinity;
  for (const x of [b[0], b[3]])
    for (const y of [b[1], b[4]])
      for (const z of [b[2], b[5]]) {
        const u = ux * x + uz * z,
          v = vx * x + vy * y + vz * z;
        umin = Math.min(umin, u);
        umax = Math.max(umax, u);
        vmin = Math.min(vmin, v);
        vmax = Math.max(vmax, v);
      }
  const u0 = Math.floor(umin) - TILE_PADDING,
    v0 = Math.floor(vmin) - TILE_PADDING,
    W = Math.ceil(umax) - u0 + TILE_PADDING,
    H = Math.ceil(vmax) - v0 + TILE_PADDING;

  return { dx, dy, dz, ux, uz, vx, vy, vz, u0, v0, width: W, height: H };
}

interface DepthRaster {
  ids: Int32Array;
  links: Int32Array;
  rect: Int32Array;
  data: Float64Array;
  cover: Int32Array;
  head: Int32Array;
  low: Float64Array;
  high: Float64Array;
}
// Conservative orthographic scan conversion. Each nonempty tile keeps a full
// cover plane (if available) and only the fragments that can still be in front.
// Extents include off-chart casters and emitters.
function rasterize(w: StaticWorld, view: LightView, scratch: DepthRaster): void {
  const { dx, dy, dz, ux, uz, vx, vy, vz, u0, v0, width: W, height: H } = view,
    N = W * H,
    T = w.triCount,
    p = w.pos;
  const { data, rect, cover, head, low, high } = scratch;
  let { ids, links } = scratch;
  cover.fill(-1, 0, N);
  head.fill(-1, 0, N);
  low.fill(-Infinity, 0, N);
  high.fill(-Infinity, 0, N);
  let count = 0;
  // Rasterize conservatively. The minimum depth of a full cover and the maximum
  // of *any* fragment bound the front depth throughout the tile. In pass two,
  // discard fragments behind the guaranteed cover, not merely the centre depth.
  for (let pass = 0; pass < 2; pass++)
    for (let tr = 0; tr < T; tr++) {
      const at = tr * 9,
        r = tr * 4;
      if (pass === 0) {
        if (!(w.mask[tr] & MASK.SIGHT)) {
          rect[r + 2] = -1;
          continue;
        }
        const x = p[at],
          y = p[at + 1],
          z = p[at + 2],
          ax = ux * x + uz * z - u0,
          ay = vx * x + vy * y + vz * z - v0,
          az = dx * x + dy * y + dz * z;
        const x1 = p[at + 3] - x,
          y1 = p[at + 4] - y,
          z1 = p[at + 5] - z,
          x2 = p[at + 6] - x,
          y2 = p[at + 7] - y,
          z2 = p[at + 8] - z;
        const bx = ux * x1 + uz * z1,
          by = vx * x1 + vy * y1 + vz * z1,
          bz = dx * x1 + dy * y1 + dz * z1,
          cx = ux * x2 + uz * z2,
          cy = vx * x2 + vy * y2 + vz * z2,
          cz = dx * x2 + dy * y2 + dz * z2,
          det = bx * cy - by * cx;
        if (Math.abs(det) * CELL * CELL < 1e-12) {
          rect[r + 2] = -1;
          continue;
        }
        // Affine barycentrics and light-space depth as functions of raster (u,v).
        const ex = cy / det,
          ey = -cx / det,
          fx = -by / det,
          fy = bx / det;
        data[at] = ax;
        data[at + 1] = ay;
        data[at + 2] = az;
        data[at + 3] = ex;
        data[at + 4] = ey;
        data[at + 5] = fx;
        data[at + 6] = fy;
        data[at + 7] = ex * bz + fx * cz;
        data[at + 8] = ey * bz + fy * cz;
        rect[r] = Math.max(0, Math.floor(ax + Math.min(0, bx, cx) - 0.001));
        rect[r + 1] = Math.max(0, Math.floor(ay + Math.min(0, by, cy) - 0.001));
        rect[r + 2] = Math.min(W - 1, Math.floor(ax + Math.max(0, bx, cx) + 0.001));
        rect[r + 3] = Math.min(H - 1, Math.floor(ay + Math.max(0, by, cy) + 0.001));
      }
      const ax = data[at],
        ay = data[at + 1],
        az = data[at + 2],
        ex = data[at + 3],
        ey = data[at + 4],
        fx = data[at + 5],
        fy = data[at + 6],
        sx = data[at + 7],
        sy = data[at + 8],
        E = 0.5 * (Math.abs(ex) + Math.abs(ey)),
        F = 0.5 * (Math.abs(fx) + Math.abs(fy)),
        G = 0.5 * (Math.abs(ex + fx) + Math.abs(ey + fy)),
        Z = 0.5 * (Math.abs(sx) + Math.abs(sy)) + 1e-8;
      for (let j = rect[r + 1]; j <= rect[r + 3]; j++) {
        const v = j + 0.5 - ay;
        for (let i = rect[r]; i <= rect[r + 2]; i++) {
          const u = i + 0.5 - ax,
            e = u * ex + v * ey,
            f = u * fx + v * fy,
            g = e + f;
          if (e + E < -BARY_EPS || f + F < -BARY_EPS || g - G > 1 + BARY_EPS) continue;
          const k = j * W + i,
            zc = az + sx * u + sy * v;
          if (pass === 0) {
            if (zc + Z > high[k]) high[k] = zc + Z;
            if (e >= E && f >= F && g + G <= 1 && zc - Z > low[k]) {
              low[k] = zc - Z;
              cover[k] = at;
            }
          } else if (at !== cover[k] && zc + Z >= low[k]) {
            if (count === ids.length) {
              const a = new Int32Array(ids.length * 2),
                b = new Int32Array(a.length);
              a.set(ids);
              b.set(links);
              ids = a;
              links = b;
            }
            ids[count] = at;
            links[count] = head[k];
            head[k] = count++;
          }
        }
      }
    }

  scratch.ids = ids;
  scratch.links = links;
}

function shadeFootprints(
  w: StaticWorld,
  atlas: Atlas,
  samples: Footprints,
  h: number,
  view: LightView,
  grid: DepthRaster
): void {
  const { dx, dy, dz, ux, uz, vx, vy, vz, u0, v0, width: W } = view;
  const { data, cover, head, low, high, ids, links } = grid,
    T = w.triCount;
  // The light-facing side uses the original 2.5 cm hit-normal bias. A full
  // cover plane is always valid in the tile; only the other fragments need
  // barycentrics. This is a depth lookup, not a BVH ray per footprint/knot.
  const points = samples.points,
    rad = atlas.radiance,
    L = atlas.layouts;
  for (let tr = 0; tr < T; tr++) {
    const n = 3 * tr,
      nx = w.nrm[n],
      ny = w.nrm[n + 1],
      nz = w.nrm[n + 2],
      dot = dx * nx + dy * ny + dz * nz,
      bias = dot < 0 ? -NORMAL_BIAS : NORMAL_BIAS,
      bu = bias * (ux * nx + uz * nz) - u0,
      bv = bias * (vx * nx + vy * ny + vz * nz) - v0,
      bz = bias * dot,
      inc = Math.abs((REFLECTANCE[w.surface[tr]] * dot) / Math.PI),
      back = Number(dot < 0),
      i = 6 * tr,
      start = L[i + 5],
      end = start + L[i + 3] * L[i + 4];
    for (let slot = start; slot < end; slot++) {
      const id = atlas.address[slot];
      if (id < 0) continue;
      let lit = 0;
      for (let q = id * POINT_STRIDE, end = q + 4 * samples.counts[id]; q < end; q += 4) {
        const x = points[q],
          y = points[q + 1],
          z = points[q + 2],
          u = x * ux + z * uz + bu,
          v = x * vx + y * vy + z * vz + bv,
          t = x * dx + y * dy + z * dz + bz,
          k = (v | 0) * W + (u | 0);
        if (t < low[k]) continue;
        if (t <= high[k]) {
          const c = cover[k];
          if (
            c >= 0 &&
            c !== tr * 9 &&
            data[c + 2] + data[c + 7] * (u - data[c]) + data[c + 8] * (v - data[c + 1]) >= t
          )
            continue;
          let occluded = false;
          for (let p = head[k]; p >= 0; p = links[p]) {
            const a = ids[p];
            if (a === tr * 9) continue;
            const U = u - data[a],
              V = v - data[a + 1];
            if (data[a + 2] + data[a + 7] * U + data[a + 8] * V < t) continue;
            const e = data[a + 3] * U + data[a + 4] * V,
              f = data[a + 5] * U + data[a + 6] * V;
            if (e >= -BARY_EPS && e <= 1 + BARY_EPS && f >= -BARY_EPS && e + f <= 1 + BARY_EPS) {
              occluded = true;
              break;
            }
          }
          if (occluded) continue;
        }
        lit += points[q + 3];
      }
      rad[(2 * id + back) * HOURS + h] = inc * lit;
    }
  }
}
export function shadowRaster(
  w: StaticWorld,
  atlas: Atlas,
  samples: Footprints,
  dirs: Float32Array
): (hour: number) => void {
  // Worker-local projection scratch: one set per clock shard, not per knot.
  const bounds = w.nodeBounds.subarray(0, 6);
  const views = Array.from({ length: dirs.length / 3 }, (_, h): LightView =>
    lightView(bounds, dirs[3 * h], dirs[3 * h + 1], dirs[3 * h + 2])
  );
  const size = views.reduce((n, v): number => Math.max(n, v.width * v.height), 0);
  const grid: DepthRaster = {
    data: new Float64Array(w.triCount * 9),
    rect: new Int32Array(w.triCount * 4),
    ids: new Int32Array(2 ** 20),
    links: new Int32Array(2 ** 20),
    cover: new Int32Array(size),
    head: new Int32Array(size),
    low: new Float64Array(size),
    high: new Float64Array(size),
  };
  return (h): void => {
    const view = views[h];
    if (!view) return;
    rasterize(w, view, grid);
    shadeFootprints(w, atlas, samples, h, view, grid);
  };
}
