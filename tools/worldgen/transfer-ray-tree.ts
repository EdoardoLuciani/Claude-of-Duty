import type { StaticWorld } from '../../src/physics/bvh.ts';
import { BARY_EPS } from '../../src/physics/math.ts';
import { MASK } from '../../src/physics/surfaces.ts';
import { sharedFloat64, sharedInt32, sharedUint8 } from './transfer-shared.ts';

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
const MAX_DEPTH = 32,
  PLANE = 10,
  BINS = 16,
  LEAF_SIZE = 4,
  TRAVERSAL_COST = 2,
  EMPTY_BONUS = 0.8,
  MIN_EXTENT = 0.001;
// Append-only clipped polygons, pooled by tree depth. End offsets index packed
// coordinates; leaves always refer to the original triangle/side.
class Pieces {
  count = 0;
  ids: Int32Array;
  end: Int32Array;
  bounds: Float64Array;
  xyz: Float64Array;
  constructor(capacity = 8) {
    this.ids = new Int32Array(capacity);
    this.end = new Int32Array(capacity);
    this.bounds = new Float64Array(capacity * 6);
    this.xyz = new Float64Array(capacity * 9);
  }
  append(id: number, src: Float32Array | Float64Array, start: number, end: number): void {
    const i = this.count++,
      at = i ? this.end[i - 1] : 0,
      next = at + end - start;
    if (i === this.ids.length) {
      const ids = new Int32Array(i * 2),
        ends = new Int32Array(i * 2),
        bounds = new Float64Array(i * 12);
      ids.set(this.ids);
      ends.set(this.end);
      bounds.set(this.bounds);
      this.ids = ids;
      this.end = ends;
      this.bounds = bounds;
    }
    if (next > this.xyz.length) {
      const xyz = new Float64Array(Math.max(next, this.xyz.length * 2));
      xyz.set(this.xyz);
      this.xyz = xyz;
    }
    this.ids[i] = id;
    this.end[i] = next;
    for (let d = 0; d < 3; d++) {
      let lo = Infinity,
        hi = -Infinity;
      for (let j = start + d; j < end; j += 3) {
        const v = src[j];
        this.xyz[at + j - start] = v;
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
      }
      this.bounds[6 * i + d] = lo;
      this.bounds[6 * i + 3 + d] = hi;
    }
  }
}
function partition(
  list: Pieces,
  d: number,
  cut: number,
  left: Pieces,
  right: Pieces,
  a: Float64Array,
  b: Float64Array
): void {
  left.count = right.count = 0;
  const v = list.xyz;
  for (let i = 0; i < list.count; i++) {
    const start = i ? list.end[i - 1] : 0,
      id = list.ids[i],
      end = list.end[i];
    if (list.bounds[6 * i + 3 + d] < cut) {
      left.append(id, v, start, end);
      continue;
    }
    if (list.bounds[6 * i + d] >= cut) {
      right.append(id, v, start, end);
      continue;
    }
    let na = 0,
      nb = 0;
    for (let j = start, prev = end - 3; j < end; prev = j, j += 3) {
      const x = v[prev + d] - cut,
        y = v[j + d] - cut;
      if (x * y < 0)
        for (let k = 0; k < 3; k++) {
          const value = k === d ? cut : v[prev + k] + (x / (x - y)) * (v[j + k] - v[prev + k]);
          a[na++] = b[nb++] = value;
        }
      if (y <= 0) for (let k = 0; k < 3; k++) a[na++] = v[j + k];
      if (y >= 0) for (let k = 0; k < 3; k++) b[nb++] = v[j + k];
    }
    if (na >= 9) left.append(id, a, 0, na);
    if (nb >= 9) right.append(id, b, 0, nb);
  }
}
export function makeRayTree(w: StaticWorld): RayTree {
  const parts = new Pieces(w.triCount),
    dimension: number[] = [],
    split: number[] = [],
    right: number[] = [],
    refs: number[] = [];
  const planes = sharedFloat64(w.triCount * PLANE),
    axes = sharedUint8(w.triCount);
  const p = w.pos,
    e = new Float64Array(3),
    f = new Float64Array(3),
    n = new Float64Array(3);
  for (let t = 0; t < w.triCount; t++) {
    if (!(w.mask[t] & MASK.SIGHT)) continue;
    const start = 9 * t;
    parts.append(t, p, start, start + 9);
    for (let i = 0; i < 3; i++) {
      e[i] = p[start + 3 + i] - p[start + i];
      f[i] = p[start + 6 + i] - p[start + i];
    }
    for (let i = 0; i < 3; i++) {
      const u = (i + 1) % 3,
        v = (i + 2) % 3;
      n[i] = e[u] * f[v] - e[v] * f[u];
    }
    let axis = 0;
    for (let i = 1; i < 3; i++) if (Math.abs(n[i]) > Math.abs(n[axis])) axis = i;
    const u = (axis + 1) % 3,
      v = (axis + 2) % 3;
    axes[t] = axis;
    // Plane equation followed by the dominant-axis 2-D barycentric transform.
    const at = PLANE * t;
    planes.set(n, at);
    planes[at + 3] = n[0] * p[start] + n[1] * p[start + 1] + n[2] * p[start + 2];
    planes[at + 4] = p[start + u];
    planes[at + 5] = p[start + v];
    planes[at + 6] = f[v] / n[axis];
    planes[at + 7] = -f[u] / n[axis];
    planes[at + 8] = -e[v] / n[axis];
    planes[at + 9] = e[u] / n[axis];
  }
  const starts = new Int32Array(BINS),
    ends = new Int32Array(BINS);
  // A half-space clips a convex polygon to at most one additional vertex.
  const a = new Float64Array(3 * (3 + MAX_DEPTH)),
    b = new Float64Array(a.length);
  const left: Pieces[] = [],
    other: Pieces[] = [],
    root = w.nodeBounds.subarray(0, 6);
  const lo = Float64Array.from(root.subarray(0, 3)),
    hi = Float64Array.from(root.subarray(3)),
    span = new Float64Array(3);
  function build(list: Pieces, depth: number): void {
    const idx = dimension.length;
    // Leaf: split/right encode the range in refs. Interior: the left child
    // follows its parent, right indexes the other child, split is a coordinate.
    dimension.push(-1);
    split.push(refs.length);
    const n = list.count;
    right.push(n);
    for (let i = 0; i < 3; i++) span[i] = hi[i] - lo[i];
    // Binned surface-area heuristic including the cost of duplicated primitives.
    const totalSA = span[0] * (span[1] + span[2]) + span[1] * span[2];
    let best = n * totalSA,
      dim = -1,
      cut = 0;
    if (n > LEAF_SIZE && depth < MAX_DEPTH)
      for (let d = 0; d < 3; d++) {
        const len = span[d];
        if (len < MIN_EXTENT) continue;
        starts.fill(0);
        ends.fill(0);
        const scale = BINS / len;
        for (let i = 0; i < n; i++) {
          starts[
            Math.min(BINS - 1, Math.max(0, Math.floor((list.bounds[6 * i + d] - lo[d]) * scale)))
          ]++;
          ends[
            Math.min(
              BINS - 1,
              Math.max(0, Math.floor((list.bounds[6 * i + 3 + d] - lo[d]) * scale))
            )
          ]++;
        }
        let l = 0,
          r = n;
        const u = span[(d + 1) % 3],
          v = span[(d + 2) % 3],
          cap = u * v;
        for (let b = 1; b < BINS; b++) {
          l += starts[b - 1];
          r -= ends[b - 1];
          const width = (len * b) / BINS;
          let cost =
            TRAVERSAL_COST * totalSA +
            (cap + width * (u + v)) * l +
            (cap + (len - width) * (u + v)) * r;
          if (l === 0 || r === 0) cost *= EMPTY_BONUS;
          if (cost < best) {
            best = cost;
            dim = d;
            cut = lo[d] + width;
          }
        }
      }
    if (dim < 0) {
      for (let i = 0; i < n; i++) refs.push(list.ids[i]);
      return;
    }
    const l = (left[depth] ??= new Pieces()),
      r = (other[depth] ??= new Pieces());
    partition(list, dim, cut, l, r, a, b);
    dimension[idx] = dim;
    split[idx] = cut;
    const min = lo[dim],
      max = hi[dim];
    hi[dim] = cut;
    build(l, depth + 1);
    hi[dim] = max;
    right[idx] = dimension.length;
    lo[dim] = cut;
    build(r, depth + 1);
    lo[dim] = min;
  }
  build(parts, 0);
  const integers = (values: number[]): Int32Array => {
    const a = sharedInt32(values.length);
    a.set(values);
    return a;
  };
  const s = sharedFloat64(split.length);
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
  tree: RayTree,
  range: number
): (
  x: number,
  y: number,
  z: number,
  dx: number,
  dy: number,
  dz: number,
  hit: RayHit,
  limit?: number
) => boolean {
  const { dimension, right, split, refs, axes, planes } = tree,
    stack = new Int32Array(MAX_DEPTH + 1),
    lo = new Float64Array(stack.length),
    hi = new Float64Array(stack.length);
  return (x, y, z, dx, dy, dz, hit, limit = range): boolean => {
    let node = 0,
      min = 0,
      max = limit,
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
      // Leaf offsets share the double split array; an integer index keeps refs[j] fast.
      const start = split[node] | 0,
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
        if (e < -BARY_EPS || e > 1 + BARY_EPS) continue;
        const f = planes[p + 8] * u + planes[p + 9] * v;
        if (f < -BARY_EPS || e + f > 1 + BARY_EPS) continue;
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
