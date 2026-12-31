import { BARY_EPS } from './math.ts';
import type { StaticWorld } from './static-world.ts';

/** A spatial kd-tree over triangles. Bounds are implicit in the traversal interval: an interior node
 * costs one split, not two box tests. A triangle is in every leaf it reaches.
 * Each node is 8 bytes (2 int32 slots in one buffer):
 * - Interior: nodesI32[node] = (rightNode << 1) | dim (non-negative; dim in 0..2),
 *             nodesF32[node + 1] = split coordinate. Left child is node + 2.
 * - Leaf:     nodesI32[node] = ~count (negative),
 *             nodesI32[node + 1] = start index in refs.
 * Each ref is (compactTriId << 2) | dominantAxis.
 */
export interface BoxTree {
  nodesI32: Int32Array;
  nodesF32: Float32Array;
  refs: Int32Array;
  /** Compact triangle index -> original StaticWorld triangle index. */
  origTri: Int32Array;
}
export interface RayTree extends BoxTree {
  /** Per compact triangle (10 floats): [X, Y, Z, D, pu, pv, fv/n, -fu/n, -ev/n, eu/n]. */
  planes: Float64Array;
}
/** Triangles for a ray to pass through, asked only of those it hits. */
export interface RayFilter {
  rejects(tri: number): boolean;
}

/** No path from the root is longer. */
export const MAX_DEPTH = 32;
const BINS = 16;
const LEAF_SIZE = 4;
const EXACT_N = 32;
const EMPTY_BONUS = 0.5;
const MIN_EXTENT = 0.001;
const PADDING = 1e-5;

// The triangles, then the polygons cut from them for the nodes being built. Nodes list them by index,
// so only a cut copies coordinates. End offsets index packed coordinates.
class Pieces {
  count = 0;
  ids: Int32Array;
  end: Int32Array;
  bounds: Float64Array;
  xyz: Float64Array;
  constructor(capacity: number) {
    this.ids = new Int32Array(capacity);
    this.end = new Int32Array(capacity);
    this.bounds = new Float64Array(capacity * 6);
    this.xyz = new Float64Array(capacity * 9);
  }
  append(id: number, src: Float32Array | Float64Array, start: number, end: number): number {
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
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      this.bounds[6 * i + d] = lo;
      this.bounds[6 * i + 3 + d] = hi;
    }
    return i;
  }
}
function partition(
  pieces: Pieces,
  list: number[],
  d: number,
  cut: number,
  left: number[],
  right: number[],
  a: Float64Array,
  b: Float64Array
): void {
  for (let i = 0; i < list.length; i++) {
    const piece = list[i];
    if (pieces.bounds[6 * piece + 3 + d] < cut) {
      left.push(piece);
      continue;
    }
    if (pieces.bounds[6 * piece + d] >= cut) {
      right.push(piece);
      continue;
    }
    const v = pieces.xyz,
      id = pieces.ids[piece],
      start = piece ? pieces.end[piece - 1] : 0,
      end = pieces.end[piece];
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
    if (na >= 9) left.push(pieces.append(id, a, 0, na));
    if (nb >= 9) right.push(pieces.append(id, b, 0, nb));
  }
}

function sortEvents(evPos: Float64Array, evType: Int8Array, len: number): void {
  for (let i = 1; i < len; i++) {
    const p = evPos[i],
      t = evType[i];
    let j = i - 1;
    while (j >= 0 && evPos[j] > p) {
      evPos[j + 1] = evPos[j];
      evType[j + 1] = evType[j];
      j--;
    }
    evPos[j + 1] = p;
    evType[j + 1] = t;
  }
}

/** The axis a normal mostly points along. */
export function dominantAxis(x: number, y: number, z: number): number {
  const ax = Math.abs(x),
    ay = Math.abs(y),
    az = Math.abs(z);
  return ax >= ay ? (ax >= az ? 0 : 2) : ay >= az ? 1 : 2;
}

/** Finite for a zero component, so that a ray within a split plane meets it at 0 rather than NaN. */
export function inverse(d: number): number {
  return 1 / (d || 1e-30);
}

/** Write a triangle's plane equation, then its dominant-axis 2-D barycentric transform. Returns
 * that axis. */
function writePlane(p: Float32Array, start: number, planes: Float64Array, at: number): number {
  const e = [0, 1, 2].map((k): number => p[start + 3 + k] - p[start + k]),
    f = [0, 1, 2].map((k): number => p[start + 6 + k] - p[start + k]),
    x = e[1] * f[2] - e[2] * f[1],
    y = e[2] * f[0] - e[0] * f[2],
    z = e[0] * f[1] - e[1] * f[0],
    axis = dominantAxis(x, y, z),
    u = (axis + 1) % 3,
    v = (axis + 2) % 3,
    inv = 1 / [x, y, z][axis];
  planes[at] = x;
  planes[at + 1] = y;
  planes[at + 2] = z;
  planes[at + 3] = x * p[start] + y * p[start + 1] + z * p[start + 2];
  planes[at + 4] = p[start + u];
  planes[at + 5] = p[start + v];
  planes[at + 6] = f[v] * inv;
  planes[at + 7] = -f[u] * inv;
  planes[at + 8] = -e[v] * inv;
  planes[at + 9] = e[u] * inv;
  return axis;
}

/** Build a tree over the triangles in a mask. `traversalCost` is the cost of a node in triangle
 * tests: a low one gives faster rays, and a high one a faster build and a smaller tree. */
export function makeRayTree(
  w: Pick<StaticWorld, 'triCount' | 'pos' | 'mask' | 'aabb'>,
  layers: number,
  traversalCost: number
): RayTree {
  const { triCount, pos, mask } = w,
    pieces = new Pieces(triCount),
    all: number[] = [],
    // As in `RayTree`, but leaves refer to original triangles.
    nodes: number[] = [],
    leaves: number[] = [];
  for (let t = 0; t < triCount; t++)
    if (mask[t] & layers) all.push(pieces.append(t, pos, 9 * t, 9 * t + 9));

  const starts = new Int32Array(BINS);
  const ends = new Int32Array(BINS);
  const evPos = new Float64Array(EXACT_N * 2);
  const evType = new Int8Array(EXACT_N * 2);
  // A half-space clips a convex polygon to at most one additional vertex.
  const a = new Float64Array(3 * (3 + MAX_DEPTH));
  const b = new Float64Array(3 * (3 + MAX_DEPTH));
  const { minx, miny, minz, maxx, maxy, maxz } = w.aabb;
  // Splits are stored as float32, so the outer bounds must be too.
  const lo = Float64Array.of(minx, miny, minz).map((v): number => Math.fround(v - PADDING));
  const hi = Float64Array.of(maxx, maxy, maxz).map((v): number => Math.fround(v + PADDING));

  function build(list: number[], depth: number): void {
    const node = nodes.length;
    const n = list.length;
    nodes.push(~n, leaves.length);
    const s0 = hi[0] - lo[0],
      s1 = hi[1] - lo[1],
      s2 = hi[2] - lo[2];
    // Surface-area heuristic including the cost of duplicated primitives: exact for few pieces,
    // binned for many.
    const totalSA = s0 * (s1 + s2) + s1 * s2;
    let best = n * totalSA;
    let dim = -1;
    let cut = 0;

    if (n > LEAF_SIZE && depth < MAX_DEPTH) {
      const { bounds } = pieces;
      for (let d = 0; d < 3; d++) {
        const len = d === 0 ? s0 : d === 1 ? s1 : s2;
        if (len < MIN_EXTENT) continue;
        const lod = lo[d],
          hid = hi[d];
        const u = d === 0 ? s1 : d === 1 ? s2 : s0;
        const v = d === 0 ? s2 : d === 1 ? s0 : s1;
        const cap = u * v,
          uv = u + v;
        /** Cut at a coordinate if that costs least so far, with `l` pieces before it and `r` after,
         * each side as wide as given. */
        const consider = (
          at: number,
          before: number,
          after: number,
          l: number,
          r: number
        ): void => {
          const c = Math.fround(at);
          if (c <= lod || c >= hid) return;
          let cost = traversalCost * totalSA + (cap + before * uv) * l + (cap + after * uv) * r;
          if (l === 0 || r === 0) cost *= EMPTY_BONUS;
          if (cost >= best) return;
          best = cost;
          dim = d;
          cut = c;
        };

        if (n <= EXACT_N) {
          let ec = 0;
          for (let i = 0; i < n; i++) {
            const bo = 6 * list[i] + d;
            const b0 = bounds[bo],
              b1 = bounds[bo + 3];
            if (b0 === b1) {
              evPos[ec] = b0;
              evType[ec++] = 0;
            } else {
              evPos[ec] = b0;
              evType[ec++] = 1;
              evPos[ec] = b1;
              evType[ec++] = -1;
            }
          }
          sortEvents(evPos, evType, ec);
          let l = 0,
            r = n;
          for (let i = 0; i < ec;) {
            const posC = evPos[i];
            let endsHere = 0,
              planarHere = 0,
              startsHere = 0;
            while (i < ec && evPos[i] === posC) {
              const ty = evType[i++];
              if (ty < 0) endsHere++;
              else if (ty > 0) startsHere++;
              else planarHere++;
            }
            r -= endsHere;
            const width = Math.fround(posC) - lod;
            consider(posC, width, len - width, l, r);
            l += startsHere + planarHere;
            r -= planarHere;
          }
        } else {
          let tmin = Infinity,
            tmax = -Infinity;
          starts.fill(0);
          ends.fill(0);
          const scale = BINS / len;
          for (let i = 0; i < n; i++) {
            const bo = 6 * list[i] + d;
            const b0 = bounds[bo],
              b1 = bounds[bo + 3];
            if (b0 < tmin) tmin = b0;
            if (b1 > tmax) tmax = b1;
            starts[Math.min(BINS - 1, ((b0 - lod) * scale) | 0)]++;
            ends[Math.min(BINS - 1, ((b1 - lod) * scale) | 0)]++;
          }
          if (tmin > lod + MIN_EXTENT) consider(tmin, 0, hid - Math.fround(tmin), 0, n);
          if (tmax < hid - MIN_EXTENT) consider(tmax, Math.fround(tmax) - lod, 0, n, 0);
          let l = 0,
            r = n;
          for (let bi = 1; bi < BINS; bi++) {
            l += starts[bi - 1];
            r -= ends[bi - 1];
            const width = (len * bi) / BINS;
            consider(lod + width, width, len - width, l, r);
          }
        }
      }
    }

    if (dim < 0) {
      for (let i = 0; i < n; i++) leaves.push(pieces.ids[list[i]]);
      return;
    }

    const l: number[] = [],
      r: number[] = [],
      kept = pieces.count;
    partition(pieces, list, dim, cut, l, r, a, b);
    nodes[node + 1] = cut;
    const prevMin = lo[dim],
      prevMax = hi[dim];
    hi[dim] = cut;
    build(l, depth + 1);
    hi[dim] = prevMax;
    nodes[node] = (nodes.length << 1) | dim;
    lo[dim] = cut;
    build(r, depth + 1);
    lo[dim] = prevMin;
    pieces.count = kept;
  }

  build(all, 0);

  const nodesI32 = new Int32Array(nodes.length),
    nodesF32 = new Float32Array(nodesI32.buffer);
  for (let i = 0; i < nodes.length; i += 2) {
    nodesI32[i] = nodes[i];
    (nodes[i] < 0 ? nodesI32 : nodesF32)[i + 1] = nodes[i + 1];
  }
  // Number the triangles as the leaves first reach them, so near ones share cache lines.
  const refs = new Int32Array(leaves.length),
    planes = new Float64Array(all.length * 10),
    origTri = new Int32Array(all.length),
    known = new Int32Array(triCount).fill(-1);
  let compact = 0;
  for (let i = 0; i < leaves.length; i++) {
    const t = leaves[i];
    if (known[t] < 0) {
      origTri[compact] = t;
      known[t] = (compact << 2) | writePlane(pos, 9 * t, planes, 10 * compact);
      compact++;
    }
    refs[i] = known[t];
  }
  return { nodesI32, nodesF32, refs, planes, origTri };
}

/** Ray tracer with fixed-origin root-to-leaf path caching and shadow occlusion. */
export class RayTracer {
  private readonly tree: RayTree;
  private readonly stack = new Int32Array(MAX_DEPTH + 2);
  private readonly lo = new Float64Array(MAX_DEPTH + 2);
  private readonly hi = new Float64Array(MAX_DEPTH + 2);
  private readonly pathDim = new Uint8Array(MAX_DEPTH + 2);
  private readonly pathDist = new Float64Array(MAX_DEPTH + 2);
  private readonly pathOther = new Int32Array(MAX_DEPTH + 2);

  ox = 0;
  oy = 0;
  oz = 0;
  private originNode = 0;
  private pathLen = 0;

  hitTri = -1;
  hitDist = 0;
  hitBack = false;

  constructor(tree: RayTree) {
    this.tree = tree;
  }

  /** Cache the root-to-leaf path for a shared ray origin. */
  setOrigin(x: number, y: number, z: number): void {
    this.ox = x;
    this.oy = y;
    this.oz = z;
    const { pathDim, pathDist, pathOther } = this,
      { nodesI32, nodesF32 } = this.tree;
    let node = 0,
      len = 0;
    for (;;) {
      const meta = nodesI32[node];
      if (meta < 0) break;
      const d = meta & 3;
      const dist = nodesF32[node + 1] - (d === 0 ? x : d === 1 ? y : z);
      if (dist === 0) break;
      pathDim[len] = d;
      pathDist[len] = dist;
      const right = (meta >> 1) & ~1;
      if (dist > 0) {
        pathOther[len++] = right;
        node = node + 2;
      } else {
        pathOther[len++] = node + 2;
        node = right;
      }
    }
    this.originNode = node;
    this.pathLen = len;
  }

  /** Find the nearest hit from the origin, given a direction and its `inverse`s. */
  firstHit(
    dx: number,
    dy: number,
    dz: number,
    ix: number,
    iy: number,
    iz: number,
    limit: number,
    filter: RayFilter | null = null
  ): boolean {
    const { pathDim, pathDist, pathOther, pathLen, stack, lo, hi, ox: x, oy: y, oz: z } = this,
      { nodesI32, nodesF32, refs, planes, origTri } = this.tree;
    let node = this.originNode,
      sp = 0,
      min = 0,
      max = limit,
      best = limit,
      bestCid = -1,
      back = false;
    for (let k = 0; k < pathLen; k++) {
      const d = pathDim[k];
      const t = pathDist[k] * (d === 0 ? ix : d === 1 ? iy : iz);
      if (t > 0 && t < max) {
        stack[sp] = pathOther[k];
        lo[sp] = t;
        hi[sp++] = max;
        max = t;
      }
    }
    for (;;) {
      let meta = nodesI32[node];
      while (meta >= 0) {
        const d = meta & 3;
        const inv = d === 0 ? ix : d === 1 ? iy : iz;
        const dist = nodesF32[node + 1] - (d === 0 ? x : d === 1 ? y : z);
        const t = dist * inv;
        const left = node + 2;
        const r = (meta >> 1) & ~1;
        const a = inv > 0 ? left : r;
        const b = inv > 0 ? r : left;
        if (t <= min) {
          if (dist === 0) {
            stack[sp] = b;
            lo[sp] = min;
            hi[sp++] = max;
            node = a;
            if (Math.abs(inv) < 1e12) max = min; // It leaves this side at once, unless parallel.
          } else node = b;
        } else if (t >= max) node = a;
        else {
          stack[sp] = b;
          lo[sp] = t;
          hi[sp++] = max;
          node = a;
          max = t;
        }
        meta = nodesI32[node];
      }
      const start = nodesI32[node + 1];
      const end = start + ~meta;
      for (let j = start; j < end; j++) {
        const ref = refs[j];
        const cid = ref >> 2;
        const p = cid * 10;
        const X = planes[p],
          Y = planes[p + 1],
          Z = planes[p + 2];
        const det = X * dx + Y * dy + Z * dz;
        if (Math.abs(det) < 1e-12) continue;
        const t = (planes[p + 3] - (X * x + Y * y + Z * z)) / det;
        if (t < 0 || t >= best) continue;
        const a = ref & 3;
        let u: number, v: number;
        if (a === 0) {
          u = y + t * dy - planes[p + 4];
          v = z + t * dz - planes[p + 5];
        } else if (a === 1) {
          u = z + t * dz - planes[p + 4];
          v = x + t * dx - planes[p + 5];
        } else {
          u = x + t * dx - planes[p + 4];
          v = y + t * dy - planes[p + 5];
        }
        const e = planes[p + 6] * u + planes[p + 7] * v;
        if (e < -BARY_EPS || e > 1 + BARY_EPS) continue;
        const f = planes[p + 8] * u + planes[p + 9] * v;
        if (f < -BARY_EPS || e + f > 1 + BARY_EPS) continue;
        if (filter?.rejects(origTri[cid])) continue;
        best = t;
        bestCid = cid;
        back = det > 0;
      }
      // A ray within a split plane has both sides pending over the same interval, so a hit on one
      // side does not end the search.
      while (sp > 0 && lo[sp - 1] >= best) sp--;
      if (sp === 0) break;
      sp--;
      node = stack[sp];
      min = lo[sp];
      max = hi[sp];
    }
    if (bestCid < 0) return false;
    this.hitTri = origTri[bestCid];
    this.hitDist = best;
    this.hitBack = back;
    return true;
  }

  /** Test a single cached occluder triangle ref ((cid << 2) | axis). */
  testOccluder(
    ref: number,
    x: number,
    y: number,
    z: number,
    dx: number,
    dy: number,
    dz: number,
    limit: number
  ): boolean {
    const p = (ref >> 2) * 10,
      { planes } = this.tree;
    const X = planes[p],
      Y = planes[p + 1],
      Z = planes[p + 2];
    const det = X * dx + Y * dy + Z * dz;
    if (Math.abs(det) < 1e-12) return false;
    const t = (planes[p + 3] - (X * x + Y * y + Z * z)) / det;
    if (t < 0 || t >= limit) return false;
    const a = ref & 3;
    const u = (a === 0 ? y + t * dy : a === 1 ? z + t * dz : x + t * dx) - planes[p + 4];
    const v = (a === 0 ? z + t * dz : a === 1 ? x + t * dx : y + t * dy) - planes[p + 5];
    const e = planes[p + 6] * u + planes[p + 7] * v;
    if (e < -BARY_EPS || e > 1 + BARY_EPS) return false;
    const f = planes[p + 8] * u + planes[p + 9] * v;
    return f >= -BARY_EPS && e + f <= 1 + BARY_EPS;
  }

  /** Shadow occlusion ray: returns hitting ref >= 0 immediately on any hit, else -1. */
  anyHit(
    x: number,
    y: number,
    z: number,
    dx: number,
    dy: number,
    dz: number,
    ix: number,
    iy: number,
    iz: number,
    limit: number,
    filter: RayFilter | null = null
  ): number {
    const { stack, lo, hi } = this,
      { nodesI32, nodesF32, refs, origTri } = this.tree;
    let node = 0,
      min = 0,
      max = limit,
      sp = 0;
    for (;;) {
      let meta = nodesI32[node];
      while (meta >= 0) {
        const d = meta & 3;
        const inv = d === 0 ? ix : d === 1 ? iy : iz;
        const dist = nodesF32[node + 1] - (d === 0 ? x : d === 1 ? y : z);
        const t = dist * inv;
        const left = node + 2,
          r = (meta >> 1) & ~1;
        const a = inv > 0 ? left : r,
          b = inv > 0 ? r : left;
        if (t <= min) {
          if (dist === 0) {
            stack[sp] = b;
            lo[sp] = min;
            hi[sp++] = max;
            node = a;
            if (Math.abs(inv) < 1e12) max = min; // It leaves this side at once, unless parallel.
          } else node = b;
        } else if (t >= max) node = a;
        else {
          stack[sp] = b;
          lo[sp] = t;
          hi[sp++] = max;
          node = a;
          max = t;
        }
        meta = nodesI32[node];
      }
      const start = nodesI32[node + 1],
        end = start + ~meta;
      for (let j = start; j < end; j++) {
        const ref = refs[j];
        if (
          this.testOccluder(ref, x, y, z, dx, dy, dz, limit) &&
          !filter?.rejects(origTri[ref >> 2])
        )
          return ref;
      }
      if (sp === 0) return -1;
      sp--;
      node = stack[sp];
      min = lo[sp];
      max = hi[sp];
    }
  }
}
