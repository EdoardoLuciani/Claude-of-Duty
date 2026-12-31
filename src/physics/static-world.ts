/** Allocation-free queries over world-space triangles, by way of one kd-tree.
 * Per triangle: 9 position floats, 3 normal floats, Uint8 surface, Uint16 mask, Int32 owner.
 * Queries borrow scratch.
 */

import * as THREE from 'three';

import { validateTriangleGeometry } from '../core/geometry-validation.ts';
import { EPS, inverse, makeClosest, makeHitRecord, segTriangleClosest } from './math.ts';
import { makeRayTree, MAX_DEPTH, type RayFilter, RayTracer, type RayTree } from './ray-tree.ts';
import { solidIds } from './solids.ts';
import { LAYER, MASK, surfaceIndex } from './surfaces.ts';
import type { SurfaceName } from './surfaces.ts';

/** Favours loading over ray speed, unlike the sky bake: a frame casts few rays. */
const TRAVERSAL_COST = 20;
/** A longer list is left to the native sort. */
const INSERTION_SORT_MAX = 64;
/** Conservative-advancement tolerance, metres. */
const CA_TOL = 1e-4;
const CA_ITERS = 48;

const _m4 = new THREE.Matrix4();
interface StaticObject {
  source: { readonly name: string };
  surface: number;
  mask: number;
  tris: Float32Array;
  triCount: number;
  solids: Int32Array;
  ballisticSurface: number | null;
  sheetThickness: number;
}
interface BakedMesh {
  pos: Float32Array;
  solids: Int32Array;
  count: number;
}
export interface StaticMeshOptions {
  ballisticSurface?: SurfaceName;
  sheetThickness?: number;
}
export interface WorldAabb {
  minx: number;
  miny: number;
  minz: number;
  maxx: number;
  maxy: number;
  maxz: number;
}
interface ContactBuffer {
  capacity: number;
  nx: Float32Array;
  ny: Float32Array;
  nz: Float32Array;
  depth: Float32Array;
  s: Float32Array;
  tri: Int32Array;
}

const EMPTY_TREE: RayTree = {
  nodesI32: Int32Array.of(~0, 0),
  nodesF32: new Float32Array(2),
  refs: new Int32Array(0),
  origTri: new Int32Array(0),
  planes: new Float64Array(0),
};

export class StaticWorld implements RayFilter {
  objects: StaticObject[] = [];
  triCount: number = 0;
  pos: Float32Array = new Float32Array(0);
  nrm: Float32Array = new Float32Array(0);
  surface: Uint8Array = new Uint8Array(0);
  mask: Uint16Array = new Uint16Array(0);
  object: Int32Array = new Int32Array(0);
  solid: Int32Array = new Int32Array(0);
  triBounds: Float32Array = new Float32Array(0);
  tree: Omit<RayTree, 'planes'> = EMPTY_TREE;
  buildMs: number = 0;
  private tracer = new RayTracer(EMPTY_TREE);
  // What the current ray passes through.
  private rayMask = 0;
  private ignoreObject = -1;
  private onlyObject = -1;
  private onlySolid = -1;
  private ignoreSolid = -1;
  // scratch
  private readonly stack = new Int32Array(MAX_DEPTH + 1);
  /** The last box query to find each triangle, as several leaves can hold it. */
  private found = new Uint32Array(0);
  private queries = 0;
  _cl: ReturnType<typeof makeClosest> = makeClosest();
  _cand: Int32Array = new Int32Array(4096);
  // shared contact buffer for overlap queries
  contacts: ContactBuffer = {
    capacity: 256,
    nx: new Float32Array(256),
    ny: new Float32Array(256),
    nz: new Float32Array(256),
    depth: new Float32Array(256),
    /** Parameter along the query segment where the contact sits, 0..1. */
    s: new Float32Array(256),
    tri: new Int32Array(256),
  };
  aabb: WorldAabb = { minx: 0, miny: 0, minz: 0, maxx: 0, maxy: 0, maxz: 0 };

  /**
   * Bake a mesh (or InstancedMesh) into world-space triangles.
   * Returns the object id, or -1 if the mesh had no usable geometry.
   */
  addMesh(
    mesh: THREE.Mesh | THREE.InstancedMesh,
    surface: SurfaceName,
    mask = LAYER.STATIC,
    opts: StaticMeshOptions = {}
  ): number {
    const visibleSurface = surfaceIndex(surface);
    const baked = bakeMesh(mesh);
    if (!baked || baked.count === 0) return -1;
    const ballisticSurface: unknown =
      opts.ballisticSurface === undefined ? mesh.userData.ballisticSurface : opts.ballisticSurface;
    const sheetThickness: unknown = opts.sheetThickness ?? mesh.userData.sheetThickness;
    const ballisticIndex = ballisticSurface === undefined ? null : surfaceIndex(ballisticSurface);

    const obj: StaticObject = {
      source: { name: mesh.name },
      surface: visibleSurface,
      mask,
      tris: baked.pos,
      triCount: baked.count,
      solids: baked.solids,
      ballisticSurface: ballisticIndex,
      sheetThickness: typeof sheetThickness === 'number' ? sheetThickness : 0,
    };
    return this.objects.push(obj) - 1;
  }

  build(): void {
    const t0 = performance.now();
    let total = 0;
    for (const o of this.objects) total += o.triCount;

    if (total === 0) return;

    if (this.pos.length < total * 9) {
      this.pos = new Float32Array(total * 9);
      this.nrm = new Float32Array(total * 3);
      this.surface = new Uint8Array(total);
      this.mask = new Uint16Array(total);
      this.object = new Int32Array(total);
      this.solid = new Int32Array(total);
      this.triBounds = new Float32Array(total * 6);
    }

    const pos = this.pos;
    const solid = this.solid;
    let w = 0;
    for (const [id, o] of this.objects.entries()) {
      const n = o.triCount;
      pos.set(o.tris.subarray(0, n * 9), w * 9);
      solid.set(o.solids.subarray(0, n), w);
      o.tris = pos.subarray(w * 9, (w + n) * 9);
      o.solids = solid.subarray(w, w + n);
      this.surface.fill(o.surface, w, w + n);
      this.mask.fill(o.mask, w, w + n);
      this.object.fill(id, w, w + n);
      w += n;
    }
    this.triCount = total;

    // Per-triangle normals and bounds.
    const ta = this.triBounds;
    const nrm = this.nrm;
    const worldMin = new Float64Array(3).fill(Infinity);
    const worldMax = new Float64Array(3).fill(-Infinity);
    for (let i = 0; i < total; i++) {
      const p = i * 9;
      const ax = pos[p],
        ay = pos[p + 1],
        az = pos[p + 2];
      const bx = pos[p + 3],
        by = pos[p + 4],
        bz = pos[p + 5];
      const cx = pos[p + 6],
        cy = pos[p + 7],
        cz = pos[p + 8];
      const e1x = bx - ax,
        e1y = by - ay,
        e1z = bz - az;
      const e2x = cx - ax,
        e2y = cy - ay,
        e2z = cz - az;
      let nx = e1y * e2z - e1z * e2y;
      let ny = e1z * e2x - e1x * e2z;
      let nz = e1x * e2y - e1y * e2x;
      const l = Math.hypot(nx, ny, nz);
      if (l > EPS) {
        nx /= l;
        ny /= l;
        nz /= l;
      } else {
        nx = 0;
        ny = 1;
        nz = 0;
      }
      nrm[i * 3] = nx;
      nrm[i * 3 + 1] = ny;
      nrm[i * 3 + 2] = nz;

      for (let axis = 0; axis < 3; axis++) {
        const min = Math.min(pos[p + axis], pos[p + 3 + axis], pos[p + 6 + axis]);
        const max = Math.max(pos[p + axis], pos[p + 3 + axis], pos[p + 6 + axis]);
        ta[i * 6 + axis] = min;
        ta[i * 6 + 3 + axis] = max;
        if (min < worldMin[axis]) worldMin[axis] = min;
        if (max > worldMax[axis]) worldMax[axis] = max;
      }
    }
    this.aabb.minx = worldMin[0];
    this.aabb.miny = worldMin[1];
    this.aabb.minz = worldMin[2];
    this.aabb.maxx = worldMax[0];
    this.aabb.maxy = worldMax[1];
    this.aabb.maxz = worldMax[2];

    const tree = makeRayTree(this, MASK.ALL, TRAVERSAL_COST);
    this.tree = tree;
    this.tracer = new RayTracer(tree);
    this.buildMs = performance.now() - t0;
  }

  /**
   * Closest-hit ray query. `out` is a hit record (see math.makeHitRecord).
   * Returns true on hit. Both faces are tested — bullet penetration needs the
   * backface exit hit. ignoreSolid narrows ignoreObject to one authored solid.
   * Without `out` the first triangle found ends the search, whichever is closest.
   */
  raycast(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxDist: number,
    mask: number,
    out: ReturnType<typeof makeHitRecord> | null,
    ignoreObject = -1,
    onlyObject = -1,
    onlySolid = -1,
    ignoreSolid = -1
  ): boolean {
    this.rayMask = mask;
    this.ignoreObject = ignoreObject;
    this.onlyObject = onlyObject;
    this.onlySolid = onlySolid;
    this.ignoreSolid = ignoreSolid;
    const { tracer } = this,
      ix = inverse(dx),
      iy = inverse(dy),
      iz = inverse(dz);
    if (!out) return tracer.anyHit(ox, oy, oz, dx, dy, dz, ix, iy, iz, maxDist, this) >= 0;
    out.hit = false;
    tracer.setOrigin(ox, oy, oz);
    if (!tracer.firstHit(dx, dy, dz, ix, iy, iz, maxDist, this)) return false;
    const { hitTri: tri, hitDist: t } = tracer;
    out.hit = true;
    out.t = t;
    out.px = ox + dx * t;
    out.py = oy + dy * t;
    out.pz = oz + dz * t;
    out.nx = this.nrm[tri * 3];
    out.ny = this.nrm[tri * 3 + 1];
    out.nz = this.nrm[tri * 3 + 2];
    out.tri = tri;
    out.surface = this.surface[tri];
    out.object = this.object[tri];
    out.frontFace = !tracer.hitBack;
    // Face the normal against the incoming ray so callers can always use it
    // directly for reflection / decal orientation.
    if (out.nx * dx + out.ny * dy + out.nz * dz > 0) {
      out.nx = -out.nx;
      out.ny = -out.ny;
      out.nz = -out.nz;
    }
    return true;
  }

  /** Whether the current ray passes through a triangle. */
  rejects(tri: number): boolean {
    const { ignoreObject, onlyObject, onlySolid, ignoreSolid } = this;
    return (
      (this.mask[tri] & this.rayMask) === 0 ||
      (ignoreObject >= 0 &&
        this.object[tri] === ignoreObject &&
        (ignoreSolid < 0 || this.solid[tri] === ignoreSolid)) ||
      (onlyObject >= 0 && this.object[tri] !== onlyObject) ||
      (onlySolid >= 0 && this.solid[tri] !== onlySolid)
    );
  }

  /** Any-hit shadow/visibility ray: the first triangle found ends the search. */
  raycastAny(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxDist: number,
    mask: number
  ): boolean {
    return this.raycast(ox, oy, oz, dx, dy, dz, maxDist, mask, null);
  }

  /** Gather the triangles which reach the query box into `candidates`, and perhaps others whose own
   * box overlaps it. They are in ascending order: equal-time sweeps and contact resolution depend on
   * the order, and it must not depend on the tree. */
  queryAabb(
    minx: number,
    miny: number,
    minz: number,
    maxx: number,
    maxy: number,
    maxz: number,
    mask: number
  ): number {
    const { nodesI32, nodesF32, refs, origTri } = this.tree,
      { stack, triBounds } = this;
    if (this.found.length < this.triCount) this.found = new Uint32Array(this.triCount);
    const { found } = this,
      query = ++this.queries;
    let sp = 1,
      n = 0,
      cand = this._cand;
    stack[0] = 0;
    while (sp > 0) {
      let node = stack[--sp],
        meta = nodesI32[node];
      while (meta >= 0) {
        const d = meta & 3,
          split = nodesF32[node + 1],
          right = (meta >> 1) & ~1;
        if ((d === 0 ? maxx : d === 1 ? maxy : maxz) < split) node += 2;
        else {
          // Triangles on the left may touch the split, so a box which starts there needs both sides.
          if ((d === 0 ? minx : d === 1 ? miny : minz) <= split) stack[sp++] = node + 2;
          node = right;
        }
        meta = nodesI32[node];
      }
      const start = nodesI32[node + 1],
        end = start + ~meta;
      for (let i = start; i < end; i++) {
        const tri = origTri[refs[i] >> 2];
        if (found[tri] === query) continue;
        found[tri] = query;
        if ((this.mask[tri] & mask) === 0) continue;
        if (!overlapsBounds(triBounds, tri, minx, miny, minz, maxx, maxy, maxz)) continue;
        if (n >= cand.length) {
          const bigger = new Int32Array(cand.length * 2);
          bigger.set(cand);
          this._cand = cand = bigger;
        }
        cand[n++] = tri;
      }
    }
    if (n > INSERTION_SORT_MAX) cand.subarray(0, n).sort();
    else
      for (let i = 1; i < n; i++) {
        const tri = cand[i];
        let j = i;
        for (; j > 0 && cand[j - 1] > tri; j--) cand[j] = cand[j - 1];
        cand[j] = tri;
      }
    return n;
  }

  get candidates(): Int32Array {
    return this._cand;
  }

  /**
   * Swept capsule against the static world. The capsule translates linearly;
   * per candidate triangle we run conservative advancement on the exact
   * segment/triangle distance function, which is convex under linear motion —
   * so the result is a true time of impact with no tunnelling at any speed.
   */
  sweepCapsule(
    p0x: number,
    p0y: number,
    p0z: number,
    p1x: number,
    p1y: number,
    p1z: number,
    radius: number,
    dx: number,
    dy: number,
    dz: number,
    maxDist: number,
    mask: number,
    out: ReturnType<typeof makeHitRecord>
  ): boolean {
    out.hit = false;
    const ex = dx * maxDist,
      ey = dy * maxDist,
      ez = dz * maxDist;
    const r = radius + 0.002;
    const minx = Math.min(p0x, p1x, p0x + ex, p1x + ex) - r;
    const miny = Math.min(p0y, p1y, p0y + ey, p1y + ey) - r;
    const minz = Math.min(p0z, p1z, p0z + ez, p1z + ez) - r;
    const maxx = Math.max(p0x, p1x, p0x + ex, p1x + ex) + r;
    const maxy = Math.max(p0y, p1y, p0y + ey, p1y + ey) + r;
    const maxz = Math.max(p0z, p1z, p0z + ez, p1z + ez) + r;
    const n = this.queryAabb(minx, miny, minz, maxx, maxy, maxz, mask);
    if (n === 0) return false;

    const cand = this._cand;
    const pos = this.pos;
    const nrm = this.nrm;
    const cl = this._cl;
    let best = maxDist;
    let bestTri = -1;
    let bnx = 0,
      bny = 1,
      bnz = 0;
    let bpx = 0,
      bpy = 0,
      bpz = 0;

    for (let c = 0; c < n; c++) {
      const tri = cand[c];
      const p = tri * 9;
      const ax = pos[p],
        ay = pos[p + 1],
        az = pos[p + 2];
      const bx = pos[p + 3],
        by = pos[p + 4],
        bz = pos[p + 5];
      const cx = pos[p + 6],
        cy = pos[p + 7],
        cz = pos[p + 8];

      // Cheap plane-slab prefilter. The min signed distance over the capsule
      // axis is linear in t, so the whole sweep can be rejected with two dots.
      const tnx = nrm[tri * 3],
        tny = nrm[tri * 3 + 1],
        tnz = nrm[tri * 3 + 2];
      const sdA = (p0x - ax) * tnx + (p0y - ay) * tny + (p0z - az) * tnz;
      const sdB = (p1x - ax) * tnx + (p1y - ay) * tny + (p1z - az) * tnz;
      const vd = (dx * tnx + dy * tny + dz * tnz) * best;
      const lo = Math.min(sdA, sdB) + Math.min(0, vd);
      const hi = Math.max(sdA, sdB) + Math.max(0, vd);
      if (lo > radius || hi < -radius) continue;

      let t = 0;
      let hitT = -1;
      for (let iter = 0; iter < CA_ITERS; iter++) {
        const ox = dx * t,
          oy = dy * t,
          oz = dz * t;
        segTriangleClosest(
          p0x + ox,
          p0y + oy,
          p0z + oz,
          p1x + ox,
          p1y + oy,
          p1z + oz,
          ax,
          ay,
          az,
          bx,
          by,
          bz,
          cx,
          cy,
          cz,
          cl
        );
        const sl = Math.sqrt(cl.d2);
        const dist = sl - radius;
        // separating axis: capsule axis point -> triangle point
        let sx = cl.bx - cl.ax,
          sy = cl.by - cl.ay,
          sz = cl.bz - cl.az;
        if (sl < 1e-12) {
          hitT = t;
          break;
        } // axis passes through the face
        sx /= sl;
        sy /= sl;
        sz /= sl;
        const closing = dx * sx + dy * sy + dz * sz;
        if (dist <= CA_TOL) {
          // Already touching. Only a *blocking* contact counts — a capsule
          // resting on the floor must still be able to slide along it, or the
          // controller stalls the instant it stands on anything.
          if (closing > 1e-6) hitT = t;
          break;
        }
        if (closing <= 1e-7) break; // convex distance is non-decreasing -> miss
        const step = dist / closing;
        t += step > 1e-7 ? step : 1e-7;
        if (t >= best) break;
      }
      if (hitT < 0 || hitT >= best) continue;

      // The accepting iteration already retained the closest points at hitT.
      let nx = cl.ax - cl.bx,
        ny = cl.ay - cl.by,
        nz = cl.az - cl.bz;
      const nl = Math.hypot(nx, ny, nz);
      if (nl > 1e-7) {
        nx /= nl;
        ny /= nl;
        nz /= nl;
      } else {
        nx = tnx;
        ny = tny;
        nz = tnz;
      }
      // Never return a normal we are travelling away from.
      if (nx * dx + ny * dy + nz * dz > 0) {
        if (tnx * dx + tny * dy + tnz * dz < 0) {
          nx = tnx;
          ny = tny;
          nz = tnz;
        } else {
          nx = -tnx;
          ny = -tny;
          nz = -tnz;
        }
      }
      best = hitT;
      bestTri = tri;
      bnx = nx;
      bny = ny;
      bnz = nz;
      bpx = cl.bx;
      bpy = cl.by;
      bpz = cl.bz;
    }

    if (bestTri < 0) return false;
    out.hit = true;
    out.t = best;
    out.px = bpx;
    out.py = bpy;
    out.pz = bpz;
    out.nx = bnx;
    out.ny = bny;
    out.nz = bnz;
    out.tri = bestTri;
    out.surface = this.surface[bestTri];
    out.object = this.object[bestTri];
    out.frontFace = true;
    return true;
  }

  /**
   * Collect penetration contacts for a capsule at rest. Fills `this.contacts`
   * (shared, valid until the next overlap query). Normals point out of the
   * surface, towards the capsule.
   */
  overlapCapsule(
    p0x: number,
    p0y: number,
    p0z: number,
    p1x: number,
    p1y: number,
    p1z: number,
    radius: number,
    mask: number
  ): number {
    const cts = this.contacts;
    const n = this.queryAabb(
      Math.min(p0x, p1x) - radius,
      Math.min(p0y, p1y) - radius,
      Math.min(p0z, p1z) - radius,
      Math.max(p0x, p1x) + radius,
      Math.max(p0y, p1y) + radius,
      Math.max(p0z, p1z) + radius,
      mask
    );
    if (n === 0) return 0;
    const cand = this._cand;
    const pos = this.pos;
    const nrm = this.nrm;
    const cl = this._cl;
    const r2 = radius * radius;
    let k = 0;
    for (let c = 0; c < n && k < cts.capacity; c++) {
      const tri = cand[c];
      const p = tri * 9;
      const tnx = nrm[tri * 3],
        tny = nrm[tri * 3 + 1],
        tnz = nrm[tri * 3 + 2];
      const sdA = (p0x - pos[p]) * tnx + (p0y - pos[p + 1]) * tny + (p0z - pos[p + 2]) * tnz;
      const sdB = (p1x - pos[p]) * tnx + (p1y - pos[p + 1]) * tny + (p1z - pos[p + 2]) * tnz;
      if ((sdA > radius && sdB > radius) || (sdA < -radius && sdB < -radius)) continue;
      const d2 = segTriangleClosest(
        p0x,
        p0y,
        p0z,
        p1x,
        p1y,
        p1z,
        pos[p],
        pos[p + 1],
        pos[p + 2],
        pos[p + 3],
        pos[p + 4],
        pos[p + 5],
        pos[p + 6],
        pos[p + 7],
        pos[p + 8],
        cl
      );
      if (d2 >= r2) continue;
      const d = Math.sqrt(d2);
      let nx, ny, nz;
      if (d > 1e-6) {
        nx = (cl.ax - cl.bx) / d;
        ny = (cl.ay - cl.by) / d;
        nz = (cl.az - cl.bz) / d;
        // Deep contacts can pick a normal pointing into the solid; fall back to
        // the face normal when the closest-point direction disagrees with it.
        const fn = nx * nrm[tri * 3] + ny * nrm[tri * 3 + 1] + nz * nrm[tri * 3 + 2];
        if (fn < 0.05) {
          nx = nrm[tri * 3];
          ny = nrm[tri * 3 + 1];
          nz = nrm[tri * 3 + 2];
        }
      } else {
        nx = nrm[tri * 3];
        ny = nrm[tri * 3 + 1];
        nz = nrm[tri * 3 + 2];
      }
      cts.nx[k] = nx;
      cts.ny[k] = ny;
      cts.nz[k] = nz;
      cts.depth[k] = radius - d;
      cts.s[k] = cl.s;
      cts.tri[k] = tri;
      k++;
    }
    return k;
  }
}

function overlapsBounds(
  triBounds: Float32Array,
  tri: number,
  minx: number,
  miny: number,
  minz: number,
  maxx: number,
  maxy: number,
  maxz: number
): boolean {
  const at = tri * 6;
  return !(
    triBounds[at] > maxx ||
    triBounds[at + 3] < minx ||
    triBounds[at + 1] > maxy ||
    triBounds[at + 4] < miny ||
    triBounds[at + 2] > maxz ||
    triBounds[at + 5] < minz
  );
}

/**
 * Flatten a Mesh / InstancedMesh into world-space triangles.
 * Handles indexed and non-indexed geometry and instancing.
 */
function bakeMesh(mesh: THREE.Mesh | THREE.InstancedMesh): BakedMesh | null {
  const geo = mesh.geometry;
  if (!geo.hasAttribute('position')) return null;
  validateTriangleGeometry(geo, '[physics] bakeMesh');
  const posAttr = geo.attributes.position;
  const index = geo.index;
  const triPerInstance = ((index ? index.count : posAttr.count) / 3) | 0;
  if (triPerInstance === 0) return null;

  const instancedMesh = mesh instanceof THREE.InstancedMesh ? mesh : null;
  const instances = instancedMesh ? instancedMesh.count : 1;
  if (instancedMesh && instances > instancedMesh.instanceMatrix.count)
    throw new RangeError('[physics] instance count must fit the instance matrix buffer');
  if (instances === 0) return null;
  const total = triPerInstance * instances;

  const out = new Float32Array(total * 9);
  const solids = new Int32Array(total);
  // Optional authored ids; three types getAttribute() as always present.
  const solidAttr = geo.hasAttribute('_solid') ? geo.getAttribute('_solid') : null;
  const components = solidAttr ? null : solidIds(geo);
  const ids = solidAttr ? solidAttr.array : components!.ids;
  let solidCount = components?.count ?? 0;
  if (solidAttr) for (let i = 0; i < ids.length; i++) solidCount = Math.max(solidCount, ids[i] + 1);

  mesh.updateWorldMatrix(true, false);

  const pos = posAttr.array;
  const stride = posAttr.itemSize;
  const idxArr = index ? index.array : null;

  for (let inst = 0; inst < instances; inst++) {
    if (instancedMesh) {
      instancedMesh.getMatrixAt(inst, _m4);
      _m4.premultiply(mesh.matrixWorld);
    } else {
      _m4.copy(mesh.matrixWorld);
    }
    const e = _m4.elements;
    const base = inst * triPerInstance;
    for (let t = 0; t < triPerInstance; t++) {
      const o = (base + t) * 9;
      for (let v = 0; v < 3; v++) {
        const vi = idxArr ? idxArr[t * 3 + v] : t * 3 + v;
        const px = pos[vi * stride];
        const py = pos[vi * stride + 1];
        const pz = pos[vi * stride + 2];
        out[o + v * 3] = e[0] * px + e[4] * py + e[8] * pz + e[12];
        out[o + v * 3 + 1] = e[1] * px + e[5] * py + e[9] * pz + e[13];
        out[o + v * 3 + 2] = e[2] * px + e[6] * py + e[10] * pz + e[14];
      }
      solids[base + t] = ids[idxArr ? idxArr[t * 3] : t * 3] + inst * solidCount;
    }
  }

  // Drop degenerate triangles (zero area) — they poison normals and planes.
  let w = 0;
  for (let t = 0; t < total; t++) {
    const p = t * 9;
    const e1x = out[p + 3] - out[p],
      e1y = out[p + 4] - out[p + 1],
      e1z = out[p + 5] - out[p + 2];
    const e2x = out[p + 6] - out[p],
      e2y = out[p + 7] - out[p + 1],
      e2z = out[p + 8] - out[p + 2];
    const cx = e1y * e2z - e1z * e2y;
    const cy = e1z * e2x - e1x * e2z;
    const cz = e1x * e2y - e1y * e2x;
    if (cx * cx + cy * cy + cz * cz < 1e-14) continue;
    if (w !== t) {
      out.copyWithin(w * 9, p, p + 9);
      solids[w] = solids[t];
    }
    w++;
  }

  return { pos: out, count: w, solids };
}
