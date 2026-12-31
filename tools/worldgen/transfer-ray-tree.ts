import type { StaticWorld } from '../../src/physics/bvh.ts';
import { BARY_EPS } from '../../src/physics/math.ts';
import { MASK } from '../../src/physics/surfaces.ts';
import { sharedFloat64, sharedInt32 } from './transfer-shared.ts';

/** Packed spatial kd-tree with interleaved DFS-ordered triangle plane+bary data.
 * Each node is 8 bytes (2 int32 slots in one SharedArrayBuffer):
 * - Interior: nodesI32[node] = (rightNode << 1) | dim (non-negative; dim in 0..2),
 *             nodesF32[node + 1] = split coordinate. Left child is node + 2.
 * - Leaf:     nodesI32[node] = ~count (negative),
 *             nodesI32[node + 1] = start index in refs.
 * Each ref is (compactTriId << 2) | dominantAxis.
 */
export interface RayTree {
  nodesI32: Int32Array;
  nodesF32: Float32Array;
  refs: Int32Array;
  /** Per compact triangle (10 floats): [X, Y, Z, D, pu, pv, fv/n, -fu/n, -ev/n, eu/n]. */
  planes: Float64Array;
  /** Compact triangle index -> original StaticWorld triangle index. */
  origTri: Int32Array;
}

export interface SubtreeTask {
  slot: number;
  depth: number;
  count: number;
  lo: Float64Array;
  hi: Float64Array;
  ids: Int32Array;
  end: Int32Array;
  bounds: Float64Array;
  xyz: Float64Array;
}

export interface SubtreeResult {
  slot: number;
  nodesI32: Int32Array;
  refs: Int32Array;
}

export interface TopSplit {
  triCount: number;
  sightCount: number;
  tmpPlanes: Float64Array;
  axes: Uint8Array;
  topNodesI32: Int32Array;
  topRefs: Int32Array;
  tasks: SubtreeTask[];
}

const RANGE = 1000;
const MAX_DEPTH = 32;
const BINS = 16;
const LEAF_SIZE = 4;
const EXACT_N = 32;
const TRAVERSAL_COST = 2;
const EMPTY_BONUS = 0.5;
const MIN_EXTENT = 0.001;
const PARALLEL_DEPTH = 8;
const PARALLEL_MIN_TRIS = 2048;
const FRONTIER_META = -0x40000000;

// Append-only clipped polygons, pooled by tree depth. End offsets index packed
// coordinates; leaves always refer to the original triangle.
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

  appendTri(id: number, src: Float32Array, start: number): void {
    const i = this.count++;
    const at = i ? this.end[i - 1] : 0;
    const next = at + 9;
    this.ids[i] = id;
    this.end[i] = next;
    const xyz = this.xyz;
    const bounds = this.bounds;
    const x0 = src[start],
      y0 = src[start + 1],
      z0 = src[start + 2];
    const x1 = src[start + 3],
      y1 = src[start + 4],
      z1 = src[start + 5];
    const x2 = src[start + 6],
      y2 = src[start + 7],
      z2 = src[start + 8];
    xyz[at] = x0;
    xyz[at + 1] = y0;
    xyz[at + 2] = z0;
    xyz[at + 3] = x1;
    xyz[at + 4] = y1;
    xyz[at + 5] = z1;
    xyz[at + 6] = x2;
    xyz[at + 7] = y2;
    xyz[at + 8] = z2;
    const bo = 6 * i;
    bounds[bo] = x0 < x1 ? (x0 < x2 ? x0 : x2) : x1 < x2 ? x1 : x2;
    bounds[bo + 1] = y0 < y1 ? (y0 < y2 ? y0 : y2) : y1 < y2 ? y1 : y2;
    bounds[bo + 2] = z0 < z1 ? (z0 < z2 ? z0 : z2) : z1 < z2 ? z1 : z2;
    bounds[bo + 3] = x0 > x1 ? (x0 > x2 ? x0 : x2) : x1 > x2 ? x1 : x2;
    bounds[bo + 4] = y0 > y1 ? (y0 > y2 ? y0 : y2) : y1 > y2 ? y1 : y2;
    bounds[bo + 5] = z0 > z1 ? (z0 > z2 ? z0 : z2) : z1 > z2 ? z1 : z2;
  }

  append(id: number, src: Float64Array, start: number, end: number): void {
    const i = this.count++;
    const at = i ? this.end[i - 1] : 0;
    const next = at + end - start;
    if (i === this.ids.length) {
      const cap = i * 2;
      const ids = new Int32Array(cap);
      const ends = new Int32Array(cap);
      const bounds = new Float64Array(cap * 6);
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
    const xyz = this.xyz;
    let xlo = Infinity,
      ylo = Infinity,
      zlo = Infinity;
    let xhi = -Infinity,
      yhi = -Infinity,
      zhi = -Infinity;
    for (let j = start, dst = at; j < end; j += 3, dst += 3) {
      const x = src[j],
        y = src[j + 1],
        z = src[j + 2];
      xyz[dst] = x;
      xyz[dst + 1] = y;
      xyz[dst + 2] = z;
      if (x < xlo) xlo = x;
      if (x > xhi) xhi = x;
      if (y < ylo) ylo = y;
      if (y > yhi) yhi = y;
      if (z < zlo) zlo = z;
      if (z > zhi) zhi = z;
    }
    const bo = 6 * i;
    const bounds = this.bounds;
    bounds[bo] = xlo;
    bounds[bo + 1] = ylo;
    bounds[bo + 2] = zlo;
    bounds[bo + 3] = xhi;
    bounds[bo + 4] = yhi;
    bounds[bo + 5] = zhi;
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
  left.count = 0;
  right.count = 0;
  const v = list.xyz;
  const bounds = list.bounds;
  const ids = list.ids;
  const ends = list.end;
  const n = list.count;
  for (let i = 0; i < n; i++) {
    const start = i ? ends[i - 1] : 0;
    const id = ids[i];
    const end = ends[i];
    const bo = 6 * i;
    if (bounds[bo + 3 + d] < cut) {
      left.append(id, v, start, end);
      continue;
    }
    if (bounds[bo + d] >= cut) {
      right.append(id, v, start, end);
      continue;
    }
    let na = 0,
      nb = 0;
    for (let j = start, prev = end - 3; j < end; prev = j, j += 3) {
      const x = v[prev + d] - cut;
      const y = v[j + d] - cut;
      if (x * y < 0) {
        const s = x / (x - y);
        const vx = d === 0 ? cut : v[prev] + s * (v[j] - v[prev]);
        const vy = d === 1 ? cut : v[prev + 1] + s * (v[j + 1] - v[prev + 1]);
        const vz = d === 2 ? cut : v[prev + 2] + s * (v[j + 2] - v[prev + 2]);
        a[na++] = b[nb++] = vx;
        a[na++] = b[nb++] = vy;
        a[na++] = b[nb++] = vz;
      }
      if (y <= 0) {
        a[na++] = v[j];
        a[na++] = v[j + 1];
        a[na++] = v[j + 2];
      }
      if (y >= 0) {
        b[nb++] = v[j];
        b[nb++] = v[j + 1];
        b[nb++] = v[j + 2];
      }
    }
    if (na >= 9) left.append(id, a, 0, na);
    if (nb >= 9) right.append(id, b, 0, nb);
  }
}

function sortEvents(evPos: Float64Array, evType: Int8Array, len: number): void {
  for (let i = 1; i < len; i++) {
    const p = evPos[i],
      t = evType[i];
    let j = i - 1;
    while (j >= 0 && (evPos[j] > p || (evPos[j] === p && evType[j] > t))) {
      evPos[j + 1] = evPos[j];
      evType[j + 1] = evType[j];
      j--;
    }
    evPos[j + 1] = p;
    evType[j + 1] = t;
  }
}

class TreeBuilder {
  nodeCap: number;
  nodeBuf: ArrayBuffer;
  nodesI32: Int32Array;
  nodesF32: Float32Array;
  nodeLen = 0;

  refCap: number;
  refs: Int32Array;
  refLen = 0;

  readonly starts = new Int32Array(BINS);
  readonly ends = new Int32Array(BINS);
  readonly evPos = new Float64Array(EXACT_N * 2);
  readonly evType = new Int8Array(EXACT_N * 2);
  readonly a = new Float64Array(3 * (3 + MAX_DEPTH));
  readonly b = new Float64Array(3 * (3 + MAX_DEPTH));
  readonly leftPool: Pieces[] = [];
  readonly rightPool: Pieces[] = [];
  readonly axes: Uint8Array;

  constructor(axes: Uint8Array, estTris: number) {
    this.axes = axes;
    this.nodeCap = Math.max(256, estTris * 3);
    this.nodeBuf = new ArrayBuffer(this.nodeCap * 8);
    this.nodesI32 = new Int32Array(this.nodeBuf);
    this.nodesF32 = new Float32Array(this.nodeBuf);
    this.refCap = Math.max(256, estTris * 5);
    this.refs = new Int32Array(this.refCap);
    for (let i = 0; i < MAX_DEPTH; i++) {
      this.leftPool.push(new Pieces());
      this.rightPool.push(new Pieces());
    }
  }

  ensureNodes(need: number): void {
    if (need <= this.nodeCap * 2) return;
    while (this.nodeCap * 2 < need) this.nodeCap *= 2;
    const nextBuf = new ArrayBuffer(this.nodeCap * 8);
    new Int32Array(nextBuf).set(this.nodesI32);
    this.nodeBuf = nextBuf;
    this.nodesI32 = new Int32Array(nextBuf);
    this.nodesF32 = new Float32Array(nextBuf);
  }

  ensureRefs(need: number): void {
    if (need <= this.refCap) return;
    while (this.refCap < need) this.refCap *= 2;
    const next = new Int32Array(this.refCap);
    next.set(this.refs);
    this.refs = next;
  }

  findSplit(list: Pieces, lo: Float64Array, hi: Float64Array, depth: number): [number, number] {
    const n = list.count;
    const s0 = hi[0] - lo[0];
    const s1 = hi[1] - lo[1];
    const s2 = hi[2] - lo[2];
    const totalSA = s0 * (s1 + s2) + s1 * s2;
    let best = n * totalSA;
    let dim = -1;
    let cut = 0;

    if (n > LEAF_SIZE && depth < MAX_DEPTH) {
      const bounds = list.bounds;
      const starts = this.starts;
      const ends = this.ends;
      const evPos = this.evPos;
      const evType = this.evType;
      for (let d = 0; d < 3; d++) {
        const len = d === 0 ? s0 : d === 1 ? s1 : s2;
        if (len < MIN_EXTENT) continue;
        const lod = lo[d];
        const hid = hi[d];
        const u = d === 0 ? s1 : d === 1 ? s2 : s0;
        const v = d === 0 ? s2 : d === 1 ? s0 : s1;
        const cap = u * v;
        const uv = u + v;

        if (n <= EXACT_N) {
          // Exact O(n log n) event sweep on triangle AABB faces for small nodes.
          let ec = 0;
          for (let i = 0; i < n; i++) {
            const bo = 6 * i + d;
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
          let l = 0;
          let r = n;
          for (let i = 0; i < ec;) {
            const posC = evPos[i];
            let endsHere = 0;
            let planarHere = 0;
            let startsHere = 0;
            while (i < ec && evPos[i] === posC) {
              const ty = evType[i++];
              if (ty < 0) endsHere++;
              else if (ty > 0) startsHere++;
              else planarHere++;
            }
            r -= endsHere;
            if (posC > lod && posC < hid) {
              const c = Math.fround(posC);
              if (c > lod && c < hid) {
                const width = c - lod;
                let cost =
                  TRAVERSAL_COST * totalSA +
                  (cap + width * uv) * l +
                  (cap + (len - width) * uv) * r;
                if (l === 0 || r === 0) cost *= EMPTY_BONUS;
                if (cost < best) {
                  best = cost;
                  dim = d;
                  cut = c;
                }
              }
            }
            l += startsHere + planarHere;
            r -= planarHere;
          }
        } else {
          // Binned SAH plus tight-bound splits to snap off empty space around rooms and props.
          let tmin = Infinity;
          let tmax = -Infinity;
          starts.fill(0);
          ends.fill(0);
          const scale = BINS / len;
          for (let i = 0; i < n; i++) {
            const bo = 6 * i + d;
            const b0 = bounds[bo];
            const b1 = bounds[bo + 3];
            if (b0 < tmin) tmin = b0;
            if (b1 > tmax) tmax = b1;
            let sb = Math.floor((b0 - lod) * scale);
            if (sb < 0) sb = 0;
            else if (sb >= BINS) sb = BINS - 1;
            starts[sb]++;
            let eb = Math.floor((b1 - lod) * scale);
            if (eb < 0) eb = 0;
            else if (eb >= BINS) eb = BINS - 1;
            ends[eb]++;
          }
          if (tmin > lod + MIN_EXTENT && tmin < hid) {
            const c = Math.fround(tmin);
            if (c > lod && c < hid) {
              const cost = (TRAVERSAL_COST * totalSA + (cap + (hid - c) * uv) * n) * EMPTY_BONUS;
              if (cost < best) {
                best = cost;
                dim = d;
                cut = c;
              }
            }
          }
          if (tmax < hid - MIN_EXTENT && tmax > lod) {
            const c = Math.fround(tmax);
            if (c > lod && c < hid) {
              const cost = (TRAVERSAL_COST * totalSA + (cap + (c - lod) * uv) * n) * EMPTY_BONUS;
              if (cost < best) {
                best = cost;
                dim = d;
                cut = c;
              }
            }
          }
          let l = 0;
          let r = n;
          for (let bi = 1; bi < BINS; bi++) {
            l += starts[bi - 1];
            r -= ends[bi - 1];
            const width = (len * bi) / BINS;
            let cost =
              TRAVERSAL_COST * totalSA + (cap + width * uv) * l + (cap + (len - width) * uv) * r;
            if (l === 0 || r === 0) cost *= EMPTY_BONUS;
            if (cost < best) {
              const c = Math.fround(lod + width);
              if (c > lod && c < hid) {
                best = cost;
                dim = d;
                cut = c;
              }
            }
          }
        }
      }
    }
    return [dim, cut];
  }

  build(list: Pieces, lo: Float64Array, hi: Float64Array, depth: number): void {
    const node = this.nodeLen;
    this.nodeLen += 2;
    this.ensureNodes(this.nodeLen);

    const n = list.count;
    const [dim, cut] = this.findSplit(list, lo, hi, depth);

    if (dim < 0) {
      this.nodesI32[node] = ~n;
      this.nodesI32[node + 1] = this.refLen;
      this.ensureRefs(this.refLen + n);
      const ids = list.ids;
      const axes = this.axes;
      const refs = this.refs;
      for (let i = 0; i < n; i++) {
        const orig = ids[i];
        refs[this.refLen++] = (orig << 2) | axes[orig];
      }
      return;
    }

    const l = this.leftPool[depth];
    const r = this.rightPool[depth];
    partition(list, dim, cut, l, r, this.a, this.b);
    this.nodesF32[node + 1] = cut;
    const prevMin = lo[dim];
    const prevMax = hi[dim];
    hi[dim] = cut;
    this.build(l, lo, hi, depth + 1);
    hi[dim] = prevMax;
    const rightNode = this.nodeLen;
    this.nodesI32[node] = (rightNode << 1) | dim;
    lo[dim] = cut;
    this.build(r, lo, hi, depth + 1);
    lo[dim] = prevMin;
  }
}

/** Build one subtree task on a worker thread. */
export function buildSubtree(task: SubtreeTask, axes: Uint8Array): SubtreeResult {
  const list = new Pieces(0);
  list.count = task.count;
  list.ids = task.ids;
  list.end = task.end;
  list.bounds = task.bounds;
  list.xyz = task.xyz;
  const builder = new TreeBuilder(axes, task.count);
  builder.build(list, task.lo, task.hi, task.depth);
  return {
    slot: task.slot,
    nodesI32: builder.nodesI32.slice(0, builder.nodeLen),
    refs: builder.refs.slice(0, builder.refLen),
  };
}

/** Precompute triangle planes and either build the whole tree (small worlds) or split top levels
 * into independent subtree tasks for the worker pool. */
export function prepareRayTree(w: StaticWorld, parallel: boolean): TopSplit {
  const triCount = w.triCount;
  const parts = new Pieces(triCount);
  const p = w.pos;
  const mask = w.mask;
  const sight = MASK.SIGHT;

  const tmpPlanes = new Float64Array(triCount * 10);
  const axes = new Uint8Array(triCount);
  let sightCount = 0;

  for (let t = 0; t < triCount; t++) {
    if (!(mask[t] & sight)) continue;
    sightCount++;
    const start = 9 * t;
    parts.appendTri(t, p, start);
    const p0x = p[start],
      p0y = p[start + 1],
      p0z = p[start + 2];
    const ex = p[start + 3] - p0x,
      ey = p[start + 4] - p0y,
      ez = p[start + 5] - p0z;
    const fx = p[start + 6] - p0x,
      fy = p[start + 7] - p0y,
      fz = p[start + 8] - p0z;
    const nx = ey * fz - ez * fy;
    const ny = ez * fx - ex * fz;
    const nz = ex * fy - ey * fx;
    const anx = Math.abs(nx),
      any = Math.abs(ny),
      anz = Math.abs(nz);
    const axis = anx >= any ? (anx >= anz ? 0 : 2) : any >= anz ? 1 : 2;
    axes[t] = axis;
    const d10 = 10 * t;
    tmpPlanes[d10] = nx;
    tmpPlanes[d10 + 1] = ny;
    tmpPlanes[d10 + 2] = nz;
    tmpPlanes[d10 + 3] = nx * p0x + ny * p0y + nz * p0z;
    const invN = 1 / (axis === 0 ? nx : axis === 1 ? ny : nz);
    if (axis === 0) {
      tmpPlanes[d10 + 4] = p0y;
      tmpPlanes[d10 + 5] = p0z;
      tmpPlanes[d10 + 6] = fz * invN;
      tmpPlanes[d10 + 7] = -fy * invN;
      tmpPlanes[d10 + 8] = -ez * invN;
      tmpPlanes[d10 + 9] = ey * invN;
    } else if (axis === 1) {
      tmpPlanes[d10 + 4] = p0z;
      tmpPlanes[d10 + 5] = p0x;
      tmpPlanes[d10 + 6] = fx * invN;
      tmpPlanes[d10 + 7] = -fz * invN;
      tmpPlanes[d10 + 8] = -ex * invN;
      tmpPlanes[d10 + 9] = ez * invN;
    } else {
      tmpPlanes[d10 + 4] = p0x;
      tmpPlanes[d10 + 5] = p0y;
      tmpPlanes[d10 + 6] = fy * invN;
      tmpPlanes[d10 + 7] = -fx * invN;
      tmpPlanes[d10 + 8] = -ey * invN;
      tmpPlanes[d10 + 9] = ex * invN;
    }
  }

  const root = w.nodeBounds;
  const lo = new Float64Array([root[0], root[1], root[2]]);
  const hi = new Float64Array([root[3], root[4], root[5]]);

  if (!parallel || sightCount < PARALLEL_MIN_TRIS * 2) {
    const builder = new TreeBuilder(axes, sightCount);
    builder.build(parts, lo, hi, 0);
    return {
      triCount,
      sightCount,
      tmpPlanes,
      axes,
      topNodesI32: builder.nodesI32.subarray(0, builder.nodeLen),
      topRefs: builder.refs.subarray(0, builder.refLen),
      tasks: [],
    };
  }

  const builder = new TreeBuilder(axes, 512);
  const tasks: SubtreeTask[] = [];

  function buildTop(list: Pieces, depth: number): void {
    const n = list.count;
    if (depth >= PARALLEL_DEPTH || n <= PARALLEL_MIN_TRIS) {
      const node = builder.nodeLen;
      builder.nodeLen += 2;
      builder.ensureNodes(builder.nodeLen);
      const slot = tasks.length;
      builder.nodesI32[node] = FRONTIER_META;
      builder.nodesI32[node + 1] = slot;
      const xyzLen = n ? list.end[n - 1] : 0;
      tasks.push({
        slot,
        depth,
        count: n,
        lo: lo.slice(),
        hi: hi.slice(),
        ids: list.ids.slice(0, n),
        end: list.end.slice(0, n),
        bounds: list.bounds.slice(0, n * 6),
        xyz: list.xyz.slice(0, xyzLen),
      });
      return;
    }

    const node = builder.nodeLen;
    builder.nodeLen += 2;
    builder.ensureNodes(builder.nodeLen);
    const [dim, cut] = builder.findSplit(list, lo, hi, depth);
    if (dim < 0) {
      builder.nodesI32[node] = ~n;
      builder.nodesI32[node + 1] = builder.refLen;
      builder.ensureRefs(builder.refLen + n);
      for (let i = 0; i < n; i++) {
        const orig = list.ids[i];
        builder.refs[builder.refLen++] = (orig << 2) | axes[orig];
      }
      return;
    }

    const l = builder.leftPool[depth];
    const r = builder.rightPool[depth];
    partition(list, dim, cut, l, r, builder.a, builder.b);
    builder.nodesF32[node + 1] = cut;
    const prevMin = lo[dim];
    const prevMax = hi[dim];
    hi[dim] = cut;
    buildTop(l, depth + 1);
    hi[dim] = prevMax;
    const rightNode = builder.nodeLen;
    builder.nodesI32[node] = (rightNode << 1) | dim;
    lo[dim] = cut;
    buildTop(r, depth + 1);
    lo[dim] = prevMin;
  }

  buildTop(parts, 0);
  return {
    triCount,
    sightCount,
    tmpPlanes,
    axes,
    topNodesI32: builder.nodesI32.slice(0, builder.nodeLen),
    topRefs: builder.refs.slice(0, builder.refLen),
    tasks,
  };
}

/** Stitch completed subtrees into shared buffers and compact triangles into DFS leaf order. */
export function stitchRayTree(top: TopSplit, subtrees: SubtreeResult[]): RayTree {
  const bySlot = new Array<SubtreeResult>(top.tasks.length);
  let totalNodes = top.topNodesI32.length;
  let totalRefs = top.topRefs.length;
  for (const st of subtrees) {
    bySlot[st.slot] = st;
    totalNodes += st.nodesI32.length - 2;
    totalRefs += st.refs.length;
  }

  const sharedNodeBuf = new SharedArrayBuffer(totalNodes * 4);
  const outI32 = new Int32Array(sharedNodeBuf);
  const outRefs = sharedInt32(totalRefs);
  const planes = sharedFloat64(top.sightCount * 10);
  const origTri = sharedInt32(top.sightCount);
  const remap = new Int32Array(top.triCount).fill(-1);
  const tmpPlanes = top.tmpPlanes;
  let compactCount = 0;

  const remapRefs = (src: Int32Array, srcStart: number, len: number, dstStart: number): void => {
    for (let i = 0; i < len; i++) {
      const ref = src[srcStart + i];
      const orig = ref >> 2;
      let cid = remap[orig];
      if (cid < 0) {
        cid = compactCount++;
        remap[orig] = cid;
        origTri[cid] = orig;
        const op = orig * 10;
        const cp = cid * 10;
        for (let k = 0; k < 10; k++) planes[cp + k] = tmpPlanes[op + k];
      }
      outRefs[dstStart + i] = (cid << 2) | (ref & 3);
    }
  };

  if (top.tasks.length === 0) {
    outI32.set(top.topNodesI32);
    remapRefs(top.topRefs, 0, top.topRefs.length, 0);
    return {
      nodesI32: outI32,
      nodesF32: new Float32Array(sharedNodeBuf),
      refs: outRefs,
      planes,
      origTri,
    };
  }

  remapRefs(top.topRefs, 0, top.topRefs.length, 0);
  let nodeCursor = 0;
  let refCursor = top.topRefs.length;
  const topI32 = top.topNodesI32;

  function emitTop(oldNode: number): number {
    const meta = topI32[oldNode];
    if (meta === FRONTIER_META) {
      const st = bySlot[topI32[oldNode + 1]];
      const dstBase = nodeCursor;
      const refBase = refCursor;
      const srcN = st.nodesI32;
      const srcLen = srcN.length;
      for (let i = 0; i < srcLen; i += 2) {
        const m = srcN[i];
        if (m >= 0) {
          const oldRight = (m >> 1) & ~1;
          outI32[dstBase + i] = ((dstBase + oldRight) << 1) | (m & 3);
          outI32[dstBase + i + 1] = srcN[i + 1];
        } else {
          outI32[dstBase + i] = m;
          outI32[dstBase + i + 1] = srcN[i + 1] + refBase;
        }
      }
      nodeCursor += srcLen;
      remapRefs(st.refs, 0, st.refs.length, refBase);
      refCursor += st.refs.length;
      return dstBase;
    }
    if (meta < 0) {
      const dst = nodeCursor;
      nodeCursor += 2;
      outI32[dst] = meta;
      outI32[dst + 1] = topI32[oldNode + 1];
      return dst;
    }
    const dst = nodeCursor;
    nodeCursor += 2;
    outI32[dst + 1] = topI32[oldNode + 1];
    emitTop(oldNode + 2);
    const oldRight = (meta >> 1) & ~1;
    const newRight = emitTop(oldRight);
    outI32[dst] = (newRight << 1) | (meta & 3);
    return dst;
  }

  emitTop(0);
  return {
    nodesI32: outI32,
    nodesF32: new Float32Array(sharedNodeBuf),
    refs: outRefs,
    planes,
    origTri,
  };
}

export function makeRayTree(w: StaticWorld): RayTree {
  return stitchRayTree(prepareRayTree(w, false), []);
}

/** Monomorphic ray tracer with fixed-origin root-to-leaf path caching and shadow occlusion. */
export class RayTracer {
  readonly nodesI32: Int32Array;
  readonly nodesF32: Float32Array;
  readonly refs: Int32Array;
  readonly planes: Float64Array;
  readonly origTri: Int32Array;
  readonly stack: Int32Array;
  readonly lo: Float64Array;
  readonly hi: Float64Array;
  readonly pathDim: Uint8Array;
  readonly pathDist: Float64Array;
  readonly pathOther: Int32Array;

  ox = 0;
  oy = 0;
  oz = 0;
  originNode = 0;
  pathLen = 0;

  private cachedOct = -1;
  private readonly octDim = new Uint8Array(MAX_DEPTH + 2);
  private readonly octDist = new Float64Array(MAX_DEPTH + 2);
  private readonly octOther = new Int32Array(MAX_DEPTH + 2);
  private octLen = 0;

  hitTri = -1;
  hitDist = 0;
  hitBack = false;

  constructor(tree: RayTree) {
    this.nodesI32 = tree.nodesI32;
    this.nodesF32 = tree.nodesF32;
    this.refs = tree.refs;
    this.planes = tree.planes;
    this.origTri = tree.origTri;
    this.stack = new Int32Array(MAX_DEPTH + 2);
    this.lo = new Float64Array(MAX_DEPTH + 2);
    this.hi = new Float64Array(MAX_DEPTH + 2);
    this.pathDim = new Uint8Array(MAX_DEPTH + 2);
    this.pathDist = new Float64Array(MAX_DEPTH + 2);
    this.pathOther = new Int32Array(MAX_DEPTH + 2);
  }

  /** Cache the root-to-leaf path for a shared ray origin. */
  setOrigin(x: number, y: number, z: number): void {
    this.ox = x;
    this.oy = y;
    this.oz = z;
    this.cachedOct = -1;
    const nodesI32 = this.nodesI32;
    const nodesF32 = this.nodesF32;
    const pathDim = this.pathDim;
    const pathDist = this.pathDist;
    const pathOther = this.pathOther;
    let node = 0;
    let len = 0;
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

  /** Filter cached path to splits that rays in octant `oct` can cross (t > 0). */
  setOctant(oct: number): void {
    if (oct === this.cachedOct) return;
    this.cachedOct = oct;
    const sx = (oct & 4) === 0;
    const sy = (oct & 2) === 0;
    const sz = (oct & 1) === 0;
    const pathDim = this.pathDim;
    const pathDist = this.pathDist;
    const pathOther = this.pathOther;
    const octDim = this.octDim;
    const octDist = this.octDist;
    const octOther = this.octOther;
    const pathLen = this.pathLen;
    let len = 0;
    for (let k = 0; k < pathLen; k++) {
      const d = pathDim[k];
      const dist = pathDist[k];
      const pos = d === 0 ? sx : d === 1 ? sy : sz;
      if (pos ? dist > 0 : dist < 0) {
        octDim[len] = d;
        octDist[len] = dist;
        octOther[len++] = pathOther[k];
      }
    }
    this.octLen = len;
  }

  /** General first-hit ray from arbitrary origin without caching path. */
  firstHit(
    x: number,
    y: number,
    z: number,
    dx: number,
    dy: number,
    dz: number,
    ix: number,
    iy: number,
    iz: number,
    limit = RANGE
  ): boolean {
    const nodesI32 = this.nodesI32;
    const nodesF32 = this.nodesF32;
    const refs = this.refs;
    const planes = this.planes;
    const stack = this.stack;
    const lo = this.lo;
    const hi = this.hi;

    let node = 0;
    let min = 0;
    let max = limit;
    let sp = 0;
    let best = limit;
    let bestCid = -1;
    let back = false;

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
            if (Math.abs(inv) < 1e12) max = min;
          } else {
            node = b;
          }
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
        const X = planes[p];
        const Y = planes[p + 1];
        const Z = planes[p + 2];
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
        best = t;
        bestCid = cid;
        back = det > 0;
      }
      if (best <= max || sp === 0) break;
      sp--;
      node = stack[sp];
      min = lo[sp];
      max = hi[sp];
    }
    if (bestCid < 0) return false;
    this.hitTri = this.origTri[bestCid];
    this.hitDist = best;
    this.hitBack = back;
    return true;
  }

  /** Trace from cached origin with precomputed inverse direction. */
  firstHitOrigin(
    dx: number,
    dy: number,
    dz: number,
    ix: number,
    iy: number,
    iz: number,
    limit = RANGE
  ): boolean {
    const x = this.ox,
      y = this.oy,
      z = this.oz;
    const nodesI32 = this.nodesI32;
    const nodesF32 = this.nodesF32;
    const refs = this.refs;
    const planes = this.planes;
    const stack = this.stack;
    const lo = this.lo;
    const hi = this.hi;

    let max = limit;
    let sp = 0;
    if (this.cachedOct >= 0) {
      const octDim = this.octDim;
      const octDist = this.octDist;
      const octOther = this.octOther;
      const octLen = this.octLen;
      for (let k = 0; k < octLen; k++) {
        const d = octDim[k];
        const t = octDist[k] * (d === 0 ? ix : d === 1 ? iy : iz);
        if (t < max) {
          stack[sp] = octOther[k];
          lo[sp] = t;
          hi[sp++] = max;
          max = t;
        }
      }
    } else {
      const pathDim = this.pathDim;
      const pathDist = this.pathDist;
      const pathOther = this.pathOther;
      const pathLen = this.pathLen;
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
    }

    let node = this.originNode;
    let min = 0;
    let best = limit;
    let bestCid = -1;
    let back = false;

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
            if (Math.abs(inv) < 1e12) max = min;
          } else {
            node = b;
          }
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
        const X = planes[p];
        const Y = planes[p + 1];
        const Z = planes[p + 2];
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
        best = t;
        bestCid = cid;
        back = det > 0;
      }
      if (best <= max || sp === 0) break;
      sp--;
      node = stack[sp];
      min = lo[sp];
      max = hi[sp];
    }
    if (bestCid < 0) return false;
    this.hitTri = this.origTri[bestCid];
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
    dz: number
  ): boolean {
    const cid = ref >> 2;
    const p = cid * 10;
    const planes = this.planes;
    const X = planes[p];
    const Y = planes[p + 1];
    const Z = planes[p + 2];
    const det = X * dx + Y * dy + Z * dz;
    if (Math.abs(det) < 1e-12) return false;
    const t = (planes[p + 3] - (X * x + Y * y + Z * z)) / det;
    if (t < 0 || t >= RANGE) return false;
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
    iz: number
  ): number {
    const nodesI32 = this.nodesI32;
    const nodesF32 = this.nodesF32;
    const refs = this.refs;
    const planes = this.planes;
    const stack = this.stack;
    const lo = this.lo;
    const hi = this.hi;

    let node = 0;
    let min = 0;
    let max = RANGE;
    let sp = 0;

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
            if (Math.abs(inv) < 1e12) max = min;
          } else {
            node = b;
          }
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
        const X = planes[p];
        const Y = planes[p + 1];
        const Z = planes[p + 2];
        const det = X * dx + Y * dy + Z * dz;
        if (Math.abs(det) < 1e-12) continue;
        const t = (planes[p + 3] - (X * x + Y * y + Z * z)) / det;
        if (t < 0 || t >= RANGE) continue;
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

interface RayHit {
  triangle: number;
  back: boolean;
  distance: number;
}

export function firstHit(
  tree: RayTree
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
  const tracer = new RayTracer(tree);
  return (x, y, z, dx, dy, dz, hit, limit = RANGE): boolean => {
    if (
      !tracer.firstHit(
        x,
        y,
        z,
        dx,
        dy,
        dz,
        1 / (dx || 1e-30),
        1 / (dy || 1e-30),
        1 / (dz || 1e-30),
        limit
      )
    )
      return false;
    hit.triangle = tracer.hitTri;
    hit.distance = tracer.hitDist;
    hit.back = tracer.hitBack;
    return true;
  };
}
