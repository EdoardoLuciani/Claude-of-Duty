import { Matrix4, Triangle, Vector3 } from 'three';

import { chartCoords, chartKey, CLIPPED } from '../../src/core/sky-transfer-grid.ts';
import type { StaticWorld } from '../../src/physics/bvh.ts';
import { MASK } from '../../src/physics/surfaces.ts';
import type { BuildingInfo } from './buildings.ts';
import { firstHit, type RayTree } from './transfer-ray-tree.ts';
import { supportTracer } from './transfer-support.ts';

export const DEPTH_RANGE = 0.515;
export type Region = [number, number, number, number, number, number];

/** Keep the signed quarter-metre tangent lattice centred on each map. */
export function chartOrigin(bounds: Region): Int32Array {
  return Int32Array.from([0, 1, 2], (i): number => Math.round((bounds[i] + bounds[i + 3]) * 0.5));
}
export function openingRegions(buildings: BuildingInfo[], overheads: Region[]): Region[] {
  const boxes: Region[] = [];
  for (const { spec, facadeOpenings, balconies, awnings, floorY, roofY } of buildings) {
    if (!spec.enterable) continue;
    // Resolve grazing window light and occlusion gradients on playable floors
    // and ceilings, not only immediately beside the facade.
    boxes.push([
      spec.x - spec.w / 2,
      0,
      spec.z - spec.d / 2,
      spec.x + spec.w / 2,
      floorY[Math.max(1, spec.interiorFloors ?? 1)] ?? roofY,
      spec.z + spec.d / 2,
    ]);
    for (const o of facadeOpenings) {
      if (o.reserved || o.f >= Math.max(1, spec.interiorFloors ?? 1)) continue;
      const dx = o.side % 2 ? 1.55 : o.w / 2 + 0.7,
        dz = o.side % 2 ? o.w / 2 + 0.7 : 1.55;
      boxes.push([o.x - dx, o.y0 - 1.45, o.z - dz, o.x + dx, o.y1 + 1.25, o.z + dz]);
    }
    for (const q of [...balconies, ...awnings]) {
      const t = q.pm.elements,
        x = t[12] + t[0] * q.x,
        z = t[14] + t[2] * q.x,
        y = t[13] + q.y;
      // Crop physical overheads to the playable balcony/awning. Unbounded faces
      // here include entire upper storeys and roofs, not just the exterior lip.
      for (const h of overheads) {
        const r: Region = [
          Math.max(h[0], x - 2),
          Math.max(h[1], y - 3.5),
          Math.max(h[2], z - 2),
          Math.min(h[3], x + 2),
          Math.min(h[4], y + 0.6),
          Math.min(h[5], z + 2),
        ];
        if (r[0] < r[3] && r[1] < r[4] && r[2] < r[5]) boxes.push(r);
      }
    }
  }
  return boxes;
}
/** Bound overhead triangles in chart space before padding (not a rotated world AABB). */
export function overheadRegions(w: StaticWorld, transform: readonly number[]): Region[] {
  const boxes: Region[] = [];
  const inverse = new Matrix4().fromArray(transform).invert();
  const vertices = [new Vector3(), new Vector3(), new Vector3()];
  const normal = new Vector3();
  for (let tr = 0; tr < w.triCount; tr++) {
    normal.fromArray(w.nrm, 3 * tr).transformDirection(inverse);
    if (normal.y >= -0.92) continue;
    const [a, b, c] = vertices;
    for (let j = 0; j < 3; j++) vertices[j].fromArray(w.pos, 9 * tr + j * 3).applyMatrix4(inverse);
    const area = Math.abs((b.x - a.x) * (c.z - a.z) - (c.x - a.x) * (b.z - a.z)) / (-2 * normal.y);
    if (area <= 0.8 || Math.min(a.y, b.y, c.y) <= 1.5) continue;
    const lo = (k: number): number =>
        Math.min(a.getComponent(k), b.getComponent(k), c.getComponent(k)),
      hi = (k: number): number => Math.max(a.getComponent(k), b.getComponent(k), c.getComponent(k));
    boxes.push([lo(0) - 0.55, lo(1) - 3.7, lo(2) - 0.55, hi(0) + 0.55, hi(1) + 0.75, hi(2) + 0.55]);
  }
  return boxes;
}
export interface Chart {
  key: number;
  depth: number;
  surface: number;
  support?: number;
  source?: Chart;
  nx: number;
  ny: number;
  nz: number;
  x: number;
  y: number;
  z: number;
}
// Mesh edges, not triangle diagonals or material bounding boxes, delimit a sheet.
function sheetEdges(w: StaticWorld): {
  sheet: Int32Array;
  internal: Uint8Array;
  adjacent: Int32Array;
} {
  const sheet = Int32Array.from({ length: w.triCount }, (_, i): number => i),
    internal = new Uint8Array(3 * w.triCount),
    adjacent = new Int32Array(3 * w.triCount).fill(-1);
  const vertices = new Map<string, number>(),
    edges = new Map<number, number>();
  const root = (i: number): number => {
    while (i !== sheet[i]) i = sheet[i] = sheet[sheet[i]];
    return i;
  };
  for (let tr = 0; tr < w.triCount; tr++) {
    const ids = [0, 1, 2].map((j): number => {
      const p = 9 * tr + 3 * j;
      return vertices.getOrInsertComputed(
        w.pos[p] + ',' + w.pos[p + 1] + ',' + w.pos[p + 2],
        (): number => vertices.size
      );
    });
    for (let j = 0; j < 3; j++) {
      const a = ids[j],
        b = ids[(j + 1) % 3],
        key = Math.min(a, b) * (3 * w.triCount) + Math.max(a, b),
        prev = edges.get(key);
      if (prev === undefined) {
        edges.set(key, 3 * tr + j);
        continue;
      }
      const other = Math.floor(prev / 3),
        l = 3 * tr,
        k = 3 * other;
      const dot = w.nrm[l] * w.nrm[k] + w.nrm[l + 1] * w.nrm[k + 1] + w.nrm[l + 2] * w.nrm[k + 2];
      const same = w.surface[tr] === w.surface[other];
      if (same && dot > 0.99999) {
        internal[l + j] = internal[prev] = 1;
        sheet[root(tr)] = root(other);
        continue;
      }
      if (same && dot >= 0.9) {
        adjacent[l + j] = other;
        adjacent[prev] = tr;
      }
      edges.set(key, l + j);
    }
  }
  for (let i = 0; i < sheet.length; i++) sheet[i] = root(i);
  return { sheet, internal, adjacent };
}
export function chartNodes(
  w: StaticWorld,
  transform: readonly number[],
  extent: Region,
  regions: Region[],
  tree: RayTree
): Chart[] {
  // Chart layers and cells lie on the whole-metre lattice that covers the extent.
  const bounds = extent.map((v, i): number => (i < 3 ? Math.floor(v) : Math.ceil(v))),
    nodes: Chart[] = [],
    sampleHit = { triangle: 0, distance: 0, back: false },
    intersect = firstHit(tree, 2 * DEPTH_RANGE);
  const { sheet, internal, adjacent } = sheetEdges(w);
  const real = new Vector3(),
    virtual = new Vector3(),
    direction = new Vector3();
  const clearance = supportTracer(w, transform, tree);
  const placement = new Matrix4().fromArray(transform),
    inverse = placement.clone().invert();
  const corners = new Triangle(),
    point = new Vector3(),
    site = new Vector3(),
    normal = new Vector3(),
    localNormal = new Vector3();
  for (let face = 0; face < 6; face++) {
    const axis = face >> 1,
      a = axis === 0 ? 2 : 0,
      b = axis === 1 ? 2 : 1,
      sg = face % 2 ? -1 : 1,
      dx = transform[axis * 4] * sg,
      dy = transform[axis * 4 + 1] * sg,
      dz = transform[axis * 4 + 2] * sg;
    const local = [0, 0, 0];
    // A wall runs on into the ground, and a lattice row can fall on the buried part. Trace that
    // sample from just above the surface, or a black band climbs the foot of the wall.
    const surfaced = <T extends { x: number; y: number; z: number }>(p: T): T => {
      const foot = axis !== 1 && p.y < 1;
      if (foot && intersect(p.x, p.y, p.z, 0, 1, 0, sampleHit, 0.35) && sampleHit.back)
        p.y += sampleHit.distance + 0.02;
      return p;
    };
    const sampled = new Map<number, Chart[]>();
    const byKey = new Map<number, Chart>();
    function sample(layer: number, u: number, v: number, incomplete?: (q: Chart) => boolean): void {
      local[axis] = layer;
      local[a] = u * 0.5;
      local[b] = v * 0.5;
      const origin = (k: number): number =>
        transform[k + 12] +
        local[0] * transform[k] +
        local[1] * transform[4 + k] +
        local[2] * transform[8 + k];
      const ox = origin(0) + DEPTH_RANGE * dx,
        oy = origin(1) + DEPTH_RANGE * dy,
        oz = origin(2) + DEPTH_RANGE * dz;
      if (!intersect(ox, oy, oz, -dx, -dy, -dz, sampleHit) || sampleHit.back) return;
      const tr = sampleHit.triangle,
        hnx = w.nrm[3 * tr],
        hny = w.nrm[3 * tr + 1],
        hnz = w.nrm[3 * tr + 2];
      if (dx * hnx + dy * hny + dz * hnz < 0.55) return;
      const key = chartKey(face, layer, 2 * u, 2 * v);
      const t = sampleHit.distance;
      const node = surfaced({
        key,
        depth: sg * (DEPTH_RANGE - t),
        surface: w.surface[tr],
        nx: hnx,
        ny: hny,
        nz: hnz,
        x: ox - t * dx + 0.003 * hnx,
        y: oy - t * dy + 0.003 * hny,
        z: oz - t * dz + 0.003 * hnz,
      });
      // Masonry overlaps; a face inside a neighbouring block sees only that block's back.
      if (
        intersect(node.x, node.y, node.z, hnx, hny, hnz, sampleHit, DEPTH_RANGE) &&
        sampleHit.back
      )
        return;
      if (incomplete && !incomplete(node)) return;
      sampled.getOrInsertComputed(tr, (): Chart[] => []).push(node);
      nodes.push(node);
      byKey.set(key, node);
    }
    for (let j = bounds[axis]; j <= bounds[axis + 3]; j++)
      for (let v = bounds[b]; v <= bounds[b + 3]; v++)
        for (let u = bounds[a]; u <= bounds[a + 3]; u++) sample(j, 2 * u, 2 * v);
    const refined = new Set<number>();
    for (const box of regions) {
      for (
        let j = Math.max(bounds[axis], Math.ceil(box[axis] - DEPTH_RANGE));
        j <= Math.min(bounds[axis + 3], Math.floor(box[axis + 3] + DEPTH_RANGE));
        j++
      )
        for (
          let u = Math.max(2 * bounds[a], Math.floor(2 * box[a]));
          u <= Math.min(2 * bounds[a + 3], Math.ceil(2 * box[a + 3]));
          u++
        )
          for (
            let v = Math.max(2 * bounds[b], Math.floor(2 * box[b]));
            v <= Math.min(2 * bounds[b + 3], Math.ceil(2 * box[b + 3]));
            v++
          ) {
            const key = chartKey(face, j, 2 * u, 2 * v);
            if (refined.has(key)) continue;
            refined.add(key);
            if (u % 2 !== 0 || v % 2 !== 0) sample(j, u, v);
          }
    }
    // Rasterize the clipped footprint of each charted triangle. A lattice
    // address can lie outside the triangle: trace its closest on-face point,
    // but store the plane depth at the address (including on sloped faces).
    // Exact lattice hits take precedence; two edge proposals prefer the nearer.
    const sheets = new Map<number, Chart[]>();
    for (const [tr, sites] of sampled)
      sheets.getOrInsertComputed(sheet[tr], (): Chart[] => []).push(...sites);
    const padding = new Map<number, Chart[]>();
    // Full chartTap weight over a footprint (radius zero for a vertex).
    // As in the shader, a complete coarse stencil can supply a fine vertex.
    // 0: no sheet; 1: support ends within the footprint; 2: full weight.
    function coverage(
      x: number,
      y: number,
      z: number,
      u: number,
      v: number,
      radius: number
    ): number {
      let best = 0;
      function layerAt(layer: number): void {
        if (layer < bounds[axis] || layer > bounds[axis + 3]) return;
        const key = chartKey(face, layer, x * 4, y * 4);
        function consider(q: Chart): void {
          if (
            Math.abs(q.depth + layer - z) > 0.035 ||
            q.nx * normal.x + q.ny * normal.y + q.nz * normal.z < 0.9
          )
            return;
          const mask = (q.support ??= clearance(face, q.x, q.y, q.z, q.nx, q.ny, q.nz));
          best = Math.max(best, 1);
          for (const [i, d] of [x - u, u - x, y - v, v - y].entries()) {
            const limit = (mask >>> (4 * i)) & 15;
            if (limit !== 15 && limit - 0.6 < 14 * (d + radius)) return;
          }
          best = 2;
        }
        const q = byKey.get(key);
        if (q) consider(q);
        if (best < 2) padding.get(key)?.forEach(consider);
      }
      const layer = Math.round(z);
      layerAt(layer);
      if (best < 2 && Math.abs(z - layer) >= 0.44) layerAt(layer + Math.sign(z - layer));
      return best;
    }
    function coarse(
      x: number,
      y: number,
      plane: (x: number, y: number) => number,
      u: number,
      v: number,
      radius: number
    ): number {
      let lo = 2,
        hi = 0;
      for (const a of [Math.floor(x), Math.ceil(x)])
        for (const b of [Math.floor(y), Math.ceil(y)]) {
          const w = coverage(a, b, plane(a, b), u, v, radius);
          lo = Math.min(lo, w);
          hi = Math.max(hi, w);
        }
      return lo === 2 ? 2 : Math.min(1, hi);
    }
    for (let tr = 0; tr < w.triCount; tr++) {
      if (!(w.mask[tr] & MASK.SIGHT)) continue;
      const own = sheets.get(sheet[tr]);
      // A lattice ray can hit one side of a shallow fold and miss the other.
      // A shared edge seeds that facet's stencil, not its irradiance.
      const sites =
        own ?? [0, 1, 2].flatMap((j): Chart[] => sheets.get(sheet[adjacent[3 * tr + j]]) ?? []);
      if (!sites.length) continue;
      normal.fromArray(w.nrm, 3 * tr);
      localNormal.copy(normal).transformDirection(inverse);
      if (localNormal.getComponent(axis) * sg < 0.55) continue;
      const vertices = [corners.a, corners.b, corners.c];
      for (const [j, p] of vertices.entries())
        p.fromArray(w.pos, 9 * tr + j * 3).applyMatrix4(inverse);
      const z = corners.a.getComponent(axis),
        u0 = corners.a.getComponent(a),
        v0 = corners.a.getComponent(b);
      const plane = (u: number, v: number): number =>
        z -
        ((u - u0) * localNormal.getComponent(a) + (v - v0) * localNormal.getComponent(b)) /
          localNormal.getComponent(axis);
      for (const p of vertices) p.set(p.getComponent(a), p.getComponent(b), 0);
      const lx = Math.min(corners.a.x, corners.b.x, corners.c.x),
        hx = Math.max(corners.a.x, corners.b.x, corners.c.x),
        ly = Math.min(corners.a.y, corners.b.y, corners.c.y),
        hy = Math.max(corners.a.y, corners.b.y, corners.c.y);
      // Limit donors to the vicinity of this triangle. A disconnected sheet
      // in the same plane does not turn uncharted geometry into a receiver.
      const margin = own ? 0.01 : 0.5,
        agree = own ? 0.9 : 0.99999;
      const nearby = sites.filter((q): boolean => {
        const { u, v } = chartCoords(q.key);
        return (
          u / 4 >= lx - margin &&
          u / 4 <= hx + margin &&
          v / 4 >= ly - margin &&
          v / 4 <= hy + margin
        );
      });
      if (!nearby.length) continue;
      const fine =
          !own || nearby.some((q): boolean => (q.key & 3) !== 0 || ((q.key >>> 10) & 3) !== 0),
        step = fine ? 0.5 : 1;
      for (
        let v = Math.max(bounds[b], step * Math.floor(ly / step));
        v <= Math.min(bounds[b + 3], step * Math.ceil(hy / step));
        v += step
      )
        for (
          let u = Math.max(bounds[a], step * Math.floor(lx / step));
          u <= Math.min(bounds[a + 3], step * Math.ceil(hx / step));
          u += step
        ) {
          const dep = plane(u, v),
            layer = Math.round(dep);
          if (layer < bounds[axis] || layer > bounds[axis + 3]) continue;
          const key = chartKey(face, layer, 4 * u, 4 * v);
          if (!own && !refined.has(key)) continue;
          const existing = byKey.get(key);
          const owns = (q: Chart): boolean =>
            Math.abs(q.depth + layer - dep) < (q.surface === w.surface[tr] ? 0.035 : 0.004) &&
            q.nx * normal.x + q.ny * normal.y + q.nz * normal.z >= agree;
          // Regular receivers own their stencil even with millimetre relief.
          // A bent facet needs its own plane depth, even at an occupied address.
          if ((existing && owns(existing)) || padding.get(key)?.some(owns)) continue;
          if (
            own &&
            (!Number.isInteger(u) || !Number.isInteger(v)) &&
            coarse(u, v, plane, u, v, 0) === 2
          )
            continue;
          point.set(u, v, 0);
          corners.closestPointToPoint(point, site);
          const du = site.x - u,
            dv = site.y - v;
          if (Math.abs(du) >= step - 0.0001 || Math.abs(dv) >= step - 0.0001) continue;
          const boundary = vertices.some((p, j): boolean => {
            if (internal[3 * tr + j]) return false;
            const q = vertices[(j + 1) % 3],
              dx = q.x - p.x,
              dy = q.y - p.y;
            const t = Math.max(
              0,
              Math.min(1, ((u - p.x) * dx + (v - p.y) * dy) / (dx * dx + dy * dy))
            );
            return Math.abs(u - p.x - t * dx) < step && Math.abs(v - p.y - t * dy) < step;
          });
          if (!boundary) continue;
          const x = site.x,
            y = site.y;
          point
            .setComponent(axis, plane(x, y))
            .setComponent(a, x)
            .setComponent(b, y)
            .applyMatrix4(placement)
            .addScaledVector(normal, 0.003);
          real.copy(surfaced(point));
          virtual
            .setComponent(axis, dep)
            .setComponent(a, u)
            .setComponent(b, v)
            .applyMatrix4(placement)
            .addScaledVector(normal, 0.003);
          surfaced(virtual);
          const clear = (from: Vector3, to: Vector3): boolean => {
            direction.subVectors(to, from);
            const length = direction.length();
            return (
              length < 0.002 ||
              !intersect(
                from.x,
                from.y,
                from.z,
                direction.x / length,
                direction.y / length,
                direction.z / length,
                sampleHit,
                length
              )
            );
          };
          if (!clear(real, virtual)) continue;
          let source: Chart | undefined,
            dist = Infinity;
          for (const q of nearby) {
            const d = (point.x - q.x) ** 2 + (point.y - q.y) ** 2 + (point.z - q.z) ** 2;
            if (d < dist) {
              dist = d;
              source = q;
            }
          }
          // Do not extrapolate along a hidden continuation of an otherwise
          // charted plane. Native-pitch samples share transport within a cell.
          if (
            dist > 4.01 * step * step ||
            (dist > 2.01 * step * step && Math.abs(du) + Math.abs(dv) < 0.0001)
          )
            continue;
          const node: Chart = {
            key,
            depth: dep - layer,
            surface: w.surface[tr] | CLIPPED,
            nx: normal.x,
            ny: normal.y,
            nz: normal.z,
            x: point.x,
            y: point.y,
            z: point.z,
          };
          if (!source || (own && !clear(point.set(source.x, source.y, source.z), real))) continue;
          node.support = clearance(
            face,
            virtual.x,
            virtual.y,
            virtual.z,
            normal.x,
            normal.y,
            normal.z
          );
          if (own && dist <= 2.01 * step * step) node.source = source;
          padding.getOrInsertComputed(key, (): Chart[] => []).push(node);
        }
    }
    for (const [key, list] of padding) {
      nodes.push(...list);
      if (!byKey.has(key)) byKey.set(key, list[0]);
    }
    // Near real edges a half-cell can straddle a beam, pier, sill or opening.
    // A centre sample triangulates that cell without prolonging the other
    // surface across it. Smooth and unrefined cells keep their original mesh.
    const tested = new Set<number>();
    for (const key of refined) {
      const { layer, u, v } = chartCoords(key);
      if (u % 4 === 0 && v % 4 === 0) continue;
      for (let i = 0; i < 4; i++) {
        const a = u / 2 - (i & 1),
          b = v / 2 - (i >> 1),
          k = chartKey(face, layer, 2 * a + 1, 2 * b + 1);
        if (tested.has(k)) continue;
        tested.add(k);
        const missing = (p: Chart): boolean => {
          normal.set(p.nx, p.ny, p.nz);
          localNormal.copy(normal).transformDirection(inverse);
          const u = (2 * a + 1) * 0.25,
            v = (2 * b + 1) * 0.25;
          const plane = (x: number, y: number): number =>
            layer +
            p.depth -
            ((x - u) * localNormal.getComponent(axis === 0 ? 2 : 0) +
              (y - v) * localNormal.getComponent(axis === 1 ? 2 : 1)) /
              localNormal.getComponent(axis);
          let lo = 2,
            hi = 0;
          for (let i = 0; i < 4; i++) {
            const x = (a + (i & 1)) * 0.5,
              y = (b + (i >> 1)) * 0.5;
            let w = coverage(x, y, plane(x, y), u, v, 0.25);
            if (w < 2 && (!Number.isInteger(x) || !Number.isInteger(y)))
              w = Math.max(w, coarse(x, y, plane, u, v, 0.25));
            lo = Math.min(lo, w);
            hi = Math.max(hi, w);
          }
          // A centre refines an existing sheet. An isolated centre surrounded
          // by four missing vertices would introduce a diamond of chart/air.
          return lo < 2 && hi > 0;
        };
        sample(layer, a + 0.5, b + 0.5, missing);
      }
    }
  }
  return nodes.sort((a, b): number => a.key - b.key);
}
