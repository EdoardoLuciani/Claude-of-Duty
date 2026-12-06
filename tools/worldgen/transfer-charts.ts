import { Matrix4, Vector3 } from 'three';

import type { StaticWorld } from '../../src/physics/bvh.ts';
import { makeHitRecord } from '../../src/physics/math.ts';
import { MASK } from '../../src/physics/surfaces.ts';
import { chartKey, DEPTH_RANGE, type Region } from '../lib/transfer-constants.ts';
import type { BuildingInfo } from './buildings.ts';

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
  nx: number;
  ny: number;
  nz: number;
  x: number;
  y: number;
  z: number;
}
export function chartNodes(
  w: StaticWorld,
  transform: readonly number[],
  extent: Region,
  regions: Region[]
): Chart[] {
  // Chart layers and cells lie on the whole-metre lattice that covers the extent.
  const bounds = extent.map((v, i): number => (i < 3 ? Math.floor(v) : Math.ceil(v))),
    nodes: Chart[] = [],
    hit = makeHitRecord();
  for (let face = 0; face < 6; face++) {
    const axis = face >> 1,
      a = axis === 0 ? 2 : 0,
      b = axis === 1 ? 2 : 1,
      sg = face % 2 ? -1 : 1,
      dx = transform[axis * 4] * sg,
      dy = transform[axis * 4 + 1] * sg,
      dz = transform[axis * 4 + 2] * sg;
    const local = [0, 0, 0];
    const byKey = new Map<number, Chart>();
    function sample(layer: number, u: number, v: number): void {
      local[axis] = layer;
      local[a] = u * 0.5;
      local[b] = v * 0.5;
      const origin = (k: number): number =>
        transform[k + 12] +
        local[0] * transform[k] +
        local[1] * transform[4 + k] +
        local[2] * transform[8 + k];
      if (
        !w.raycast(
          origin(0) + DEPTH_RANGE * dx,
          origin(1) + DEPTH_RANGE * dy,
          origin(2) + DEPTH_RANGE * dz,
          -dx,
          -dy,
          -dz,
          2 * DEPTH_RANGE,
          MASK.SIGHT,
          hit
        ) ||
        !hit.frontFace ||
        dx * hit.nx + dy * hit.ny + dz * hit.nz < 0.55
      )
        return;
      const key = chartKey(face, layer, 2 * u, 2 * v);
      const node = {
        key,
        depth: sg * (DEPTH_RANGE - hit.t),
        surface: hit.surface,
        nx: hit.nx,
        ny: hit.ny,
        nz: hit.nz,
        x: hit.px + 0.003 * hit.nx,
        y: hit.py + 0.003 * hit.ny,
        z: hit.pz + 0.003 * hit.nz,
      };
      nodes.push(node);
      byKey.set(key, node);
    }
    for (let j = bounds[axis]; j <= bounds[axis + 3]; j++)
      for (let v = bounds[b]; v <= bounds[b + 3]; v++)
        for (let u = bounds[a]; u <= bounds[a + 3]; u++) sample(j, 2 * u, 2 * v);
    const seen = new Set<number>();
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
            if (u % 2 === 0 && v % 2 === 0) continue;
            const key = chartKey(face, j, u, v);
            if (!seen.has(key)) {
              seen.add(key);
              sample(j, u, v);
            }
          }
    }
    // Near real edges a half-cell can straddle a beam, pier, sill or opening.
    // A centre sample triangulates that cell without prolonging the other
    // surface across it. Smooth and unrefined cells keep their original mesh.
    const tested = new Set<number>();
    for (const key of seen) {
      const layer = ((key >>> 20) & 511) - 256,
        u = ((key >>> 10) & 1023) - 512,
        v = (key & 1023) - 512;
      for (let i = 0; i < 4; i++) {
        const a = u - (i & 1),
          b = v - (i >> 1),
          k = chartKey(face, layer, 2 * a + 1, 2 * b + 1);
        if (tested.has(k)) continue;
        tested.add(k);
        const corners = Array.from({ length: 4 }, (_, q): Chart | undefined =>
          byKey.get(chartKey(face, layer, 2 * (a + (q & 1)), 2 * (b + (q >> 1))))
        );
        const found = corners.filter((c): c is Chart => !!c);
        if (!found.length) continue;
        const p = found[0];
        if (
          found.length < 4 ||
          found.some(
            (q): boolean =>
              Math.abs((q.x - p.x) * p.nx + (q.y - p.y) * p.ny + (q.z - p.z) * p.nz) > 0.002 ||
              p.nx * q.nx + p.ny * q.ny + p.nz * q.nz < 0.9995
          )
        )
          sample(layer, a + 0.5, b + 0.5);
      }
    }
  }
  return nodes.sort((a, b): number => a.key - b.key);
}
