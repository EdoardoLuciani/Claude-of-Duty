import type { StaticWorld } from '../../src/physics/bvh.ts';
import { MASK } from '../../src/physics/surfaces.ts';

/** A spatial kd tree for many rays from each chart point. Bounds are implicit in
 * the traversal interval: an interior node costs one split, not two box tests. */
export interface RayTree {
  dimension: Int32Array;
  split: Float64Array;
  right: Int32Array;
  refs: Int32Array;
  planes: Float64Array;
  axes: Uint8Array;
}
interface Piece {
  id: number;
  vertices: number[];
  min: number[];
  max: number[];
}
function piece(id: number, vertices: number[]): Piece {
  const min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < vertices.length; i++) {
    const axis = i % 3;
    min[axis] = Math.min(min[axis], vertices[i]);
    max[axis] = Math.max(max[axis], vertices[i]);
  }
  return { id, vertices, min, max };
}
// Clip only the construction primitive. Leaves always refer to the original
// triangle/side/atlas, including when a polygon spans more than one leaf.
function partition(p: Piece, d: number, cut: number, left: Piece[], right: Piece[]): void {
  if (p.max[d] < cut) {
    left.push(p);
    return;
  }
  if (p.min[d] >= cut) {
    right.push(p);
    return;
  }
  const a: number[] = [],
    b: number[] = [],
    v = p.vertices;
  for (let j = 0, prev = v.length - 3; j < v.length; prev = j, j += 3) {
    const x = v[prev + d] - cut,
      y = v[j + d] - cut;
    if (x * y < 0)
      for (let k = 0; k < 3; k++) {
        const value = k === d ? cut : v[prev + k] + (x / (x - y)) * (v[j + k] - v[prev + k]);
        a.push(value);
        b.push(value);
      }
    if (y <= 0) a.push(v[j], v[j + 1], v[j + 2]);
    if (y >= 0) b.push(v[j], v[j + 1], v[j + 2]);
  }
  if (a.length >= 9) left.push(piece(p.id, a));
  if (b.length >= 9) right.push(piece(p.id, b));
}
const MAX_DEPTH = 40;
const PLANE = 10;
export function makeRayTree(w: StaticWorld): RayTree {
  const parts: Piece[] = [],
    dimension: number[] = [],
    split: number[] = [],
    right: number[] = [],
    refs: number[] = [];
  const planes = new Float64Array(new SharedArrayBuffer(w.triCount * PLANE * 8)),
    axes = new Uint8Array(new SharedArrayBuffer(w.triCount));
  for (let t = 0; t < w.triCount; t++) {
    if (!(w.mask[t] & MASK.SIGHT)) continue;
    const p = Array.from(w.pos.subarray(t * 9, t * 9 + 9));
    parts.push(piece(t, p));
    const e = [p[3] - p[0], p[4] - p[1], p[5] - p[2]],
      f = [p[6] - p[0], p[7] - p[1], p[8] - p[2]];
    const n = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
    let axis = 0;
    for (let i = 1; i < 3; i++) if (Math.abs(n[i]) > Math.abs(n[axis])) axis = i;
    const u = (axis + 1) % 3,
      v = (axis + 2) % 3;
    axes[t] = axis;
    // Plane equation followed by the dominant-axis 2-D barycentric transform.
    planes.set(
      [
        ...n,
        n[0] * p[0] + n[1] * p[1] + n[2] * p[2],
        p[u],
        p[v],
        f[v] / n[axis],
        -f[u] / n[axis],
        -e[v] / n[axis],
        e[u] / n[axis],
      ],
      PLANE * t
    );
  }
  const BINS = 16,
    starts = new Int32Array(BINS),
    ends = new Int32Array(BINS);
  function build(list: Piece[], lo: number[], hi: number[], depth: number): void {
    const idx = dimension.length;
    // Leaf: split/right encode the range in refs. Interior: the left child
    // follows its parent, right indexes the other child, split is a coordinate.
    dimension.push(-1);
    split.push(refs.length);
    right.push(list.length);
    const n = list.length,
      span = hi.map((v, i): number => v - lo[i]);
    // Binned surface-area heuristic including the cost of duplicated primitives.
    let best = (n - 1) * (span[0] * (span[1] + span[2]) + span[1] * span[2]),
      dim = -1,
      cut = 0;
    if (n > 5 && depth < MAX_DEPTH)
      for (let d = 0; d < 3; d++) {
        const len = span[d];
        if (len < 0.001) continue;
        starts.fill(0);
        ends.fill(0);
        const scale = BINS / len;
        for (const p of list) {
          starts[Math.min(BINS - 1, Math.max(0, Math.floor((p.min[d] - lo[d]) * scale)))]++;
          ends[Math.min(BINS - 1, Math.max(0, Math.floor((p.max[d] - lo[d]) * scale)))]++;
        }
        let l = 0,
          r = n;
        const u = span[(d + 1) % 3],
          v = span[(d + 2) % 3],
          cap = u * v;
        for (let b = 1; b < BINS; b++) {
          l += starts[b - 1];
          r -= ends[b - 1];
          const width = (len * b) / BINS,
            cost = (cap + width * (u + v)) * l + (cap + (len - width) * (u + v)) * r;
          if (cost < best) {
            best = cost;
            dim = d;
            cut = lo[d] + width;
          }
        }
      }
    if (dim < 0) {
      for (const p of list) refs.push(p.id);
      return;
    }
    const a: Piece[] = [],
      b: Piece[] = [];
    for (const p of list) partition(p, dim, cut, a, b);
    dimension[idx] = dim;
    split[idx] = cut;
    const h = hi.slice(),
      l = lo.slice();
    h[dim] = l[dim] = cut;
    build(a, lo, h, depth + 1);
    right[idx] = dimension.length;
    build(b, l, hi, depth + 1);
  }
  const b = w.nodeBounds;
  build(parts, [b[0], b[1], b[2]], [b[3], b[4], b[5]], 0);
  const integers = (values: number[]): Int32Array => {
    const a = new Int32Array(new SharedArrayBuffer(values.length * 4));
    a.set(values);
    return a;
  };
  const s = new Float64Array(new SharedArrayBuffer(split.length * 8));
  s.set(split);
  return {
    dimension: integers(dimension),
    right: integers(right),
    split: s,
    refs: integers(refs),
    axes,
    planes,
  };
}
interface RayHit {
  triangle: number;
  back: boolean;
  distance: number;
}
export function firstHit(
  tree: RayTree
): (x: number, y: number, z: number, dx: number, dy: number, dz: number, hit: RayHit) => boolean {
  const { dimension, right, split, refs, axes, planes } = tree,
    stack = new Int32Array(MAX_DEPTH + 1),
    lo = new Float64Array(stack.length),
    hi = new Float64Array(stack.length);
  return (x, y, z, dx, dy, dz, hit): boolean => {
    let node = 0,
      min = 0,
      max = 1000,
      sp = 0,
      best = max,
      triangle = -1,
      back = false;
    const ix = 1 / (dx || 1e-30),
      iy = 1 / (dy || 1e-30),
      iz = 1 / (dz || 1e-30);
    for (;;) {
      while (dimension[node] >= 0) {
        const d = dimension[node],
          inv = d === 0 ? ix : d === 1 ? iy : iz,
          t = (split[node] - (d === 0 ? x : d === 1 ? y : z)) * inv,
          left = node + 1,
          r = right[node],
          a = inv > 0 ? left : r,
          b = inv > 0 ? r : left;
        if (t <= min) node = b;
        else if (t >= max) node = a;
        else {
          stack[sp] = b;
          lo[sp] = t;
          hi[sp++] = max;
          node = a;
          max = t;
        }
      }
      const start = split[node],
        end = start + right[node];
      for (let j = start; j < end; j++) {
        const id = refs[j],
          p = id * PLANE,
          X = planes[p],
          Y = planes[p + 1],
          Z = planes[p + 2],
          det = X * dx + Y * dy + Z * dz;
        if (Math.abs(det) < 1e-12) continue;
        const t = (planes[p + 3] - (X * x + Y * y + Z * z)) / det;
        if (t < 0 || t >= best) continue;
        const a = axes[id],
          u = (a === 0 ? y + t * dy : a === 1 ? z + t * dz : x + t * dx) - planes[p + 4],
          v = (a === 0 ? z + t * dz : a === 1 ? x + t * dx : y + t * dy) - planes[p + 5];
        const e = planes[p + 6] * u + planes[p + 7] * v;
        if (e < -1e-6 || e > 1.000001) continue;
        const f = planes[p + 8] * u + planes[p + 9] * v;
        if (f < -1e-6 || e + f > 1.000001) continue;
        best = t;
        triangle = id;
        back = det > 0;
      }
      if (best <= max || !sp) break;
      sp--;
      node = stack[sp];
      min = lo[sp];
      max = hi[sp];
    }
    if (triangle < 0) return false;
    hit.triangle = triangle;
    hit.distance = best;
    hit.back = back;
    return true;
  };
}
