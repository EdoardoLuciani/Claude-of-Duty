import { Vector3, type Matrix4 } from 'three/webgpu';

import type { TransferField } from '../core/sky-transfer-format.ts';
import { chartKey } from '../core/sky-transfer-grid.ts';
import type { StaticWorld } from '../physics/bvh.ts';

// Complete bilinear footprints cut by a physical face boundary. A gutter is
// an alias, never a new irradiance estimate. Clip its use to the actual face;
// an unrelated prop in the same metre layer must still use its own lighting.
export interface GutterCell {
  plane: number;
  lo: number;
  hi: number;
  rows: number[];
}
export function chartGutters(
  t: TransferField,
  world: StaticWorld,
  inverse: Matrix4
): Map<number, GutterCell[]> {
  const cells = new Map<number, GutterCell[]>(),
    rows = new Map<number, number>();
  for (let i = 0; i < t.keys.length; i++) rows.set(t.keys[i], i);
  const p = new Vector3(),
    n = new Vector3(),
    verts = new Float64Array(18),
    candidates: number[] = [];
  const quarter = (id: number, shift: number): number =>
    (((t.keys[id] >>> shift) & 1023) - 512) / 4;
  // Cooked quads consist of two triangles. Confirm all four projected corners
  // and their shared diagonal; never grow a bounding rectangle over a cutout.
  for (let tr = 0; tr + 1 < world.triCount; tr++) {
    n.fromArray(world.nrm, 3 * tr).transformDirection(inverse);
    const axis =
      Math.abs(n.x) > 0.99999 ? 0 : Math.abs(n.y) > 0.99999 ? 1 : Math.abs(n.z) > 0.99999 ? 2 : -1;
    if (
      axis < 0 ||
      world.surface[tr] !== world.surface[tr + 1] ||
      p
        .fromArray(world.nrm, 3 * (tr + 1))
        .transformDirection(inverse)
        .dot(n) < 0.99999
    )
      continue;
    const face = axis * 2 + Number(n.getComponent(axis) < 0),
      a = axis === 0 ? 2 : 0,
      b = axis === 1 ? 2 : 1;
    let loX = Infinity,
      hiX = -Infinity,
      loY = Infinity,
      hiY = -Infinity,
      z = 0,
      flat = true;
    for (let j = 0; j < 6; j++) {
      p.fromArray(world.pos, 9 * tr + 3 * j).applyMatrix4(inverse);
      const x = p.getComponent(a),
        y = p.getComponent(b);
      verts[j * 3] = x;
      verts[j * 3 + 1] = y;
      if (!j) z = p.getComponent(axis);
      else if (Math.abs(p.getComponent(axis) - z) > 0.0001) {
        flat = false;
        break;
      }
      loX = Math.min(loX, x);
      hiX = Math.max(hiX, x);
      loY = Math.min(loY, y);
      hiY = Math.max(hiY, y);
    }
    if (!flat || hiX - loX < 0.001 || hiY - loY < 0.001) continue;
    let m = 0,
      k = 0;
    for (let j = 0; j < 6; j++) {
      const x = verts[j * 3],
        y = verts[j * 3 + 1];
      if (Math.min(hiX - x, x - loX) > 0.0001 || Math.min(hiY - y, y - loY) > 0.0001) {
        flat = false;
        break;
      }
      const corner = Number(x > (loX + hiX) / 2) + 2 * Number(y > (loY + hiY) / 2);
      const bit = 1 << corner;
      if (j < 3) m |= bit;
      else k |= bit;
    }
    if (!flat || (m | k) !== 15 || ((m & k) !== 6 && (m & k) !== 9)) continue;
    tr++;
    const layer = Math.round(z),
      dep = z - layer;
    if (layer < -256 || layer > 255) continue;
    const xmin = Math.max(-256, Math.floor(2 * loX)),
      xmax = Math.min(254, Math.ceil(2 * hiX) - 1),
      ymin = Math.max(-256, Math.floor(2 * loY)),
      ymax = Math.min(254, Math.ceil(2 * hiY) - 1);
    // A face that owns a whole metre stencil already has a regular chart.
    // Keep its contact-clipped reconstruction; do not mistake a partition
    // inside a floor or ceiling for the exposed edge of a small receiver.
    let regular = false;
    const owns = (u: number, v: number): number | undefined => {
      if (u < -512 || u > 511 || v < -512 || v > 511) return;
      const id = rows.get(chartKey(face, layer, u, v));
      if (
        id !== undefined &&
        Math.abs(t.depth[id] / 32767 - dep) < 0.001 &&
        t.surface[id] === world.surface[tr]
      )
        return id;
      return undefined;
    };
    for (let y = Math.ceil(loY - 0.0001); !regular && y + 1 <= hiY + 0.0001; y++)
      for (let x = Math.ceil(loX - 0.0001); x + 1 <= hiX + 0.0001; x++) {
        if (
          owns(4 * x, 4 * y) !== undefined &&
          owns(4 * x + 4, 4 * y) !== undefined &&
          owns(4 * x, 4 * y + 4) !== undefined &&
          owns(4 * x + 4, 4 * y + 4) !== undefined
        ) {
          regular = true;
          break;
        }
      }
    if (regular) continue;
    candidates.length = 0;
    for (let v = Math.ceil(4 * loY - 0.001); v <= Math.floor(4 * hiY + 0.001); v++)
      for (let u = Math.ceil(4 * loX - 0.001); u <= Math.floor(4 * hiX + 0.001); u++) {
        if ((u ^ v) & 1) continue;
        const id = owns(u, v);
        if (id !== undefined) candidates.push(id);
      }
    if (!candidates.length) continue;
    for (let y = ymin; y <= ymax; y++)
      for (let x = xmin; x <= xmax; x++) {
        const lx = Math.max(loX, x * 0.5),
          hx = Math.min(hiX, (x + 1) * 0.5),
          ly = Math.max(loY, y * 0.5),
          hy = Math.min(hiY, (y + 1) * 0.5);
        const ids: number[] = [];
        for (let c = 0; c < 4; c++) {
          const sx = c & 1 ? hx : lx,
            sy = c & 2 ? hy : ly;
          let best = -1,
            dist = Infinity;
          for (const id of candidates) {
            const u = quarter(id, 10),
              v = quarter(id, 0),
              dx = sx - u,
              dy = sy - v,
              d = dx * dx + dy * dy;
            if (d >= dist) continue;
            best = id;
            dist = d;
          }
          ids.push(best);
        }

        const key = chartKey(face, layer, 2 * x + 1, 2 * y),
          pack = (u: number, v: number): number =>
            Math.round(65535 * (2 * u - x)) | (Math.round(65535 * (2 * v - y)) << 16);
        const cell = {
          plane: Math.round(dep * 32767),
          lo: pack(lx, ly),
          hi: pack(hx, hy),
          rows: ids,
        };
        const list = cells.get(key);
        if (list) list.push(cell);
        else cells.set(key, [cell]);
      }
  }
  return cells;
}
