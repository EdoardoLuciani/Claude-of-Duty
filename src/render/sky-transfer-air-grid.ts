import { Vector3, type DataTexture } from 'three/webgpu';

import type { TransferField } from '../core/sky-transfer-format.ts';
import { chartCoords, CLIPPED } from '../core/sky-transfer-grid.ts';
import { REFLECTANCE } from '../physics/diffuse-reflectance.ts';
import { WIDTH, height, plane } from './sky-transfer-plane.ts';

const columnKey = (x: number, z: number): number => (x + 256) * 1024 + z + 256;

/** Bind the floor and ceiling at fixed air probes. The whole-metre chart rays on
 * all three axes also tell us where a trilinear edge pierces a physical sheet. */
export function airGrid(
  t: TransferField,
  access: Uint8Array
): {
  ids: DataTexture;
  reach: Uint32Array;
  w: number;
  h: number;
  d: number;
  origin: Vector3;
} {
  const lo = [Infinity, Infinity, Infinity],
    hi = [-Infinity, -Infinity, -Infinity];
  const columns = new Map<number, number[]>();
  const depths = new Float32Array(t.keys.length);
  for (let i = 0; i < t.keys.length; i++) {
    const { face, layer, u: qu, v: qv } = chartCoords(t.keys[i]),
      axis = face >> 1,
      u = qu / 4,
      v = qv / 4;
    const dep = layer + t.depth[i] / 32767;
    depths[i] = dep;
    const p = axis === 1 ? [u, dep, v] : axis === 0 ? [dep, v, u] : [u, v, dep];
    for (let d = 0; d < 3; d++) {
      lo[d] = Math.min(lo[d], Math.floor(p[d]));
      hi[d] = Math.max(hi[d], Math.ceil(p[d]));
    }
    if (t.surface[i] & CLIPPED || axis !== 1 || u % 1 || v % 1) continue;
    columns.getOrInsertComputed(columnKey(u, v), (): number[] => []).push(i);
  }
  const [nx, h, d] = hi.map((v, j): number => 1 + v - lo[j]),
    w = nx + (nx % 2);
  const links = new Uint32Array(WIDTH * height(w * h * d) * 4);
  for (let z = 0; z < d; z++)
    for (let x = 0; x < w; x++) {
      const col = columns.get(columnKey(x + lo[0], z + lo[2]));
      if (!col) continue;
      for (let y = 0; y < h; y++) {
        const site = y + lo[1];
        let below = -Infinity,
          above = Infinity,
          f = -1,
          c = -1,
          overhead = -1;
        for (const i of col) {
          const dep = depths[i],
            up = t.keys[i] >>> 29 === 2;
          // A site coincident with a sheet belongs to its free side.
          if (dep < site - 0.001 || (up && dep <= site + 0.001)) {
            if (dep > below) {
              below = dep;
              f = up ? i : -1;
            }
          } else if (dep < above) {
            above = dep;
            overhead = i;
            c = up ? -1 : i;
          }
        }
        // Embedded probes (e.g. below a rug and its floor slab) can see only
        // the BACK of the floor above. Extend its surface value rather than
        // turning a blocked upward ray into an unobstructed sky measurement.
        if (f < 0 && c < 0) f = overhead;
        const o = 4 * ((z * h + y) * w + x);
        links[o] = f + 1;
        links[o + 1] = c + 1;
        if (f >= 0) links[o + 2] = access[f] | (Math.round(255 * REFLECTANCE[t.surface[f]]) << 8);
        if (c >= 0) links[o + 3] = access[c];
      }
    }

  // Six 5-bit distances per probe (-X, +X, -Y, +Y, -Z, +Z); the high bit
  // flags a cell that cannot use the hardware trilinear sampler unmodified.
  const reach = new Uint32Array(w * h * d),
    strides = [1, w, w * h];
  for (let i = 0; i < t.keys.length; i++) {
    const { face, u, v } = chartCoords(t.keys[i]);
    if (t.surface[i] & CLIPPED || u % 4 || v % 4) continue;
    const axis = face >> 1,
      stride = strides[axis],
      a = axis === 0 ? 2 : 0,
      b = axis === 1 ? 2 : 1,
      base = (u / 4 - lo[a]) * strides[a] + (v / 4 - lo[b]) * strides[b],
      dep = depths[i] - lo[axis];
    for (let j = Math.floor(dep); j <= Math.ceil(dep); j++) {
      const delta = dep - j,
        positive = Math.abs(delta) < 0.001 ? (face & 1) !== 0 : delta > 0,
        shift = 5 * (2 * axis + Number(positive)),
        code = 31 - Math.round(30 * Math.abs(delta)),
        at = base + j * stride;
      // Zero means clear for the full footprint; larger means closer. Store
      // the first crossing from EACH end (a wall can have two faces on one edge).
      if (code > ((reach[at] >>> shift) & 31))
        reach[at] = (reach[at] & ~(31 << shift)) | (code << shift);
    }
  }
  // Most of the volume is free air. A clean cell needs just hardware filtering.
  for (let z = 0; z < d; z++)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const at = (z * h + y) * w + x;
        for (let k = 0; k < 8; k++) {
          const dx = k & 1,
            dy = (k >> 1) & 1,
            dz = k >> 2;
          if (x + dx >= w || y + dy >= h || z + dz >= d) continue;
          const mask = (31 << (5 - 5 * dx)) | (31 << (15 - 5 * dy)) | (31 << (25 - 5 * dz));
          if (reach[at + dx + dy * w + dz * w * h] & mask) {
            reach[at] |= 0x80000000;
            break;
          }
        }
      }
  return { ids: plane(links), reach, w, h, d, origin: new Vector3(...lo) };
}
