import type { StaticWorld } from '../../src/physics/bvh.ts';
import { BARY_EPS } from '../../src/physics/math.ts';
import { MASK } from '../../src/physics/surfaces.ts';
import { sharedFloat64, sharedInt32 } from './transfer-shared.ts';

/** Packed spatial kd-tree with DFS-ordered interleaved triangle plane+bary data.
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

const RANGE = 1000;
const MAX_DEPTH = 32;
const BINS = 16;
const LEAF_SIZE = 4;
const EXACT_N = 32;
const TRAVERSAL_COST = 2;
const EMPTY_BONUS = 0.5;
const MIN_EXTENT = 0.001;

// Append-only clipped polygons, pooled by tree depth.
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
    this.bounds[bo] = xlo;
    this.bounds[bo + 1] = ylo;
    this.bounds[bo + 2] = zlo;
    this.bounds[bo + 3] = xhi;
    this.bounds[bo + 4] = yhi;
    this.bounds[bo + 5] = zhi;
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
  const { xyz: v, bounds, ids, end: ends, count: n } = list;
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
        a[na++] = b[nb++] = d === 0 ? cut : v[prev] + s * (v[j] - v[prev]);
        a[na++] = b[nb++] = d === 1 ? cut : v[prev + 1] + s * (v[j + 1] - v[prev + 1]);
        a[na++] = b[nb++] = d === 2 ? cut : v[prev + 2] + s * (v[j + 2] - v[prev + 2]);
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

export function makeRayTree(w: StaticWorld): RayTree {
  const { triCount, pos: p, mask } = w;
  const parts = new Pieces(triCount);
  const tmpPlanes = new Float64Array(triCount * 10);
  const axes = new Uint8Array(triCount);
  let sightCount = 0;

  for (let t = 0; t < triCount; t++) {
    if (!(mask[t] & MASK.SIGHT)) continue;
    sightCount++;
    const start = 9 * t;
    parts.append(t, p, start, start + 9);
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
    const u0 = axis === 0 ? p0y : axis === 1 ? p0z : p0x;
    const v0 = axis === 0 ? p0z : axis === 1 ? p0x : p0y;
    const eu = axis === 0 ? ey : axis === 1 ? ez : ex;
    const ev = axis === 0 ? ez : axis === 1 ? ex : ey;
    const fu = axis === 0 ? fy : axis === 1 ? fz : fx;
    const fv = axis === 0 ? fz : axis === 1 ? fx : fy;
    tmpPlanes[d10 + 4] = u0;
    tmpPlanes[d10 + 5] = v0;
    tmpPlanes[d10 + 6] = fv * invN;
    tmpPlanes[d10 + 7] = -fu * invN;
    tmpPlanes[d10 + 8] = -ev * invN;
    tmpPlanes[d10 + 9] = eu * invN;
  }

  let nodeCap = Math.max(256, sightCount * 3);
  let nodeBuf = new ArrayBuffer(nodeCap * 8);
  let nodesI32 = new Int32Array(nodeBuf);
  let nodesF32 = new Float32Array(nodeBuf);
  let nodeLen = 0;

  let refCap = Math.max(256, sightCount * 5);
  let tmpRefs = new Int32Array(refCap);
  let refLen = 0;

  const starts = new Int32Array(BINS);
  const ends = new Int32Array(BINS);
  const evPos = new Float64Array(EXACT_N * 2);
  const evType = new Int8Array(EXACT_N * 2);
  const a = new Float64Array(3 * (3 + MAX_DEPTH));
  const b = new Float64Array(3 * (3 + MAX_DEPTH));
  const leftPool = Array.from({ length: MAX_DEPTH }, (): Pieces => new Pieces());
  const rightPool = Array.from({ length: MAX_DEPTH }, (): Pieces => new Pieces());
  const lo = new Float64Array([w.nodeBounds[0], w.nodeBounds[1], w.nodeBounds[2]]);
  const hi = new Float64Array([w.nodeBounds[3], w.nodeBounds[4], w.nodeBounds[5]]);

  function build(list: Pieces, depth: number): void {
    const node = nodeLen;
    nodeLen += 2;
    if (nodeLen > nodeCap * 2) {
      nodeCap *= 2;
      const nextBuf = new ArrayBuffer(nodeCap * 8);
      new Int32Array(nextBuf).set(nodesI32);
      nodeBuf = nextBuf;
      nodesI32 = new Int32Array(nextBuf);
      nodesF32 = new Float32Array(nextBuf);
    }

    const n = list.count;
    const s0 = hi[0] - lo[0],
      s1 = hi[1] - lo[1],
      s2 = hi[2] - lo[2];
    const totalSA = s0 * (s1 + s2) + s1 * s2;
    let best = n * totalSA;
    let dim = -1;
    let cut = 0;

    if (n > LEAF_SIZE && depth < MAX_DEPTH) {
      const bounds = list.bounds;
      for (let d = 0; d < 3; d++) {
        const len = d === 0 ? s0 : d === 1 ? s1 : s2;
        if (len < MIN_EXTENT) continue;
        const lod = lo[d],
          hid = hi[d];
        const u = d === 0 ? s1 : d === 1 ? s2 : s0;
        const v = d === 0 ? s2 : d === 1 ? s0 : s1;
        const cap = u * v,
          uv = u + v;

        if (n <= EXACT_N) {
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
          let tmin = Infinity,
            tmax = -Infinity;
          starts.fill(0);
          ends.fill(0);
          const scale = BINS / len;
          for (let i = 0; i < n; i++) {
            const bo = 6 * i + d;
            const b0 = bounds[bo],
              b1 = bounds[bo + 3];
            if (b0 < tmin) tmin = b0;
            if (b1 > tmax) tmax = b1;
            starts[Math.min(BINS - 1, Math.max(0, Math.floor((b0 - lod) * scale)))]++;
            ends[Math.min(BINS - 1, Math.max(0, Math.floor((b1 - lod) * scale)))]++;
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
          let l = 0,
            r = n;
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

    if (dim < 0) {
      nodesI32[node] = ~n;
      nodesI32[node + 1] = refLen;
      if (refLen + n > refCap) {
        while (refCap < refLen + n) refCap *= 2;
        const next = new Int32Array(refCap);
        next.set(tmpRefs);
        tmpRefs = next;
      }
      for (let i = 0; i < n; i++) {
        const orig = list.ids[i];
        tmpRefs[refLen++] = (orig << 2) | axes[orig];
      }
      return;
    }

    const l = leftPool[depth],
      r = rightPool[depth];
    partition(list, dim, cut, l, r, a, b);
    nodesF32[node + 1] = cut;
    const prevMin = lo[dim],
      prevMax = hi[dim];
    hi[dim] = cut;
    build(l, depth + 1);
    hi[dim] = prevMax;
    nodesI32[node] = (nodeLen << 1) | dim;
    lo[dim] = cut;
    build(r, depth + 1);
    lo[dim] = prevMin;
  }

  build(parts, 0);

  // Copy nodes into shared buffer and compact triangles into DFS leaf order.
  const sharedNodeBuf = new SharedArrayBuffer(nodeLen * 4);
  const outI32 = new Int32Array(sharedNodeBuf);
  outI32.set(nodesI32.subarray(0, nodeLen));
  const refs = sharedInt32(refLen);
  const planes = sharedFloat64(sightCount * 10);
  const origTri = sharedInt32(sightCount);
  const remap = new Int32Array(triCount).fill(-1);
  let compact = 0;
  for (let i = 0; i < refLen; i++) {
    const ref = tmpRefs[i];
    const orig = ref >> 2;
    let cid = remap[orig];
    if (cid < 0) {
      cid = compact++;
      remap[orig] = cid;
      origTri[cid] = orig;
      planes.set(tmpPlanes.subarray(orig * 10, orig * 10 + 10), cid * 10);
    }
    refs[i] = (cid << 2) | (ref & 3);
  }
  return { nodesI32: outI32, nodesF32: new Float32Array(sharedNodeBuf), refs, planes, origTri };
}

/** Ray tracer with fixed-origin root-to-leaf path caching and shadow occlusion. */
export class RayTracer {
  readonly nodesI32: Int32Array;
  readonly nodesF32: Float32Array;
  readonly refs: Int32Array;
  readonly planes: Float64Array;
  readonly origTri: Int32Array;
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
    this.nodesI32 = tree.nodesI32;
    this.nodesF32 = tree.nodesF32;
    this.refs = tree.refs;
    this.planes = tree.planes;
    this.origTri = tree.origTri;
  }

  /** Cache the root-to-leaf path for a shared ray origin. */
  setOrigin(x: number, y: number, z: number): void {
    this.ox = x;
    this.oy = y;
    this.oz = z;
    const { nodesI32, nodesF32, pathDim, pathDist, pathOther } = this;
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

  /** General first-hit ray from arbitrary origin without disturbing cached origin. */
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
    return this.traceFrom(x, y, z, dx, dy, dz, ix, iy, iz, 0, 0, limit, limit);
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
    const { pathDim, pathDist, pathOther, pathLen, stack, lo, hi } = this;
    let max = limit,
      sp = 0;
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
    return this.traceFrom(
      this.ox,
      this.oy,
      this.oz,
      dx,
      dy,
      dz,
      ix,
      iy,
      iz,
      this.originNode,
      sp,
      max,
      limit
    );
  }

  private traceFrom(
    x: number,
    y: number,
    z: number,
    dx: number,
    dy: number,
    dz: number,
    ix: number,
    iy: number,
    iz: number,
    startNode: number,
    startSp: number,
    startMax: number,
    limit: number
  ): boolean {
    const { nodesI32, nodesF32, refs, planes, stack, lo, hi } = this;
    let node = startNode,
      sp = startSp,
      max = startMax,
      min = 0,
      best = limit,
      bestCid = -1,
      back = false;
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
    const p = (ref >> 2) * 10,
      planes = this.planes;
    const X = planes[p],
      Y = planes[p + 1],
      Z = planes[p + 2];
    const det = X * dx + Y * dy + Z * dz;
    if (Math.abs(det) < 1e-12) return false;
    const t = (planes[p + 3] - (X * x + Y * y + Z * z)) / det;
    if (t < 0 || t >= RANGE) return false;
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
    iz: number
  ): number {
    const { nodesI32, nodesF32, refs, stack, lo, hi } = this;
    let node = 0,
      min = 0,
      max = RANGE,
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
            if (Math.abs(inv) < 1e12) max = min;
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
        if (this.testOccluder(refs[j], x, y, z, dx, dy, dz)) return refs[j];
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
