import type { TransferField } from './sky-transfer-format.ts';
import { chartCoords, CLIPPED, decodeOct, decodeScatter, LOBES } from './sky-transfer-grid.ts';

// Coarse scene lattices, NOT one embedding per chart address. Only the finest
// grid distinguishes facing sheets. The table size is independent of receiver count.
const PITCH = [1.75, 4, 10],
  SIZES = [32768, 8192, 2048];
export const CHANNELS = 12,
  CORNERS = 4 * PITCH.length,
  GRID = CHANNELS * SIZES.reduce((sum, n): number => sum + n, 0);
export const AMPLITUDE = 10;
export const STATIC = 44,
  INPUT = STATIC + 3 * CHANNELS,
  HIDDEN = 96,
  CONTROLS = 64;
export const LAYER = (INPUT + 1) * HIDDEN,
  HEAD = LAYER + (HIDDEN + 1) * HIDDEN;
export const NETWORK = HEAD + (HIDDEN + 1) * CONTROLS;
export interface SolarField {
  grid: Float16Array;
  network: Float16Array;
}

type Chart = Pick<
  TransferField,
  'keys' | 'normals' | 'depth' | 'support' | 'surface' | 'sky' | 'scatter'
>;
export interface FieldSites {
  features: Float32Array;
  index: Uint16Array;
  blend: Float32Array;
}
export function fieldSites(t: Chart): FieldSites {
  const n = t.keys.length,
    features = new Float32Array(n * STATIC),
    index = new Uint16Array(n * CORNERS),
    blend = new Float32Array(n * CORNERS),
    cell = new Int32Array(3),
    frac = new Float64Array(3),
    order = [0, 1, 2],
    area = new Uint16Array(t.sky.buffer, t.sky.byteOffset, t.sky.byteLength / 2),
    scatter = new DataView(t.scatter.buffer, t.scatter.byteOffset, t.scatter.byteLength);
  for (let i = 0; i < n; i++) {
    const { face, layer, u, v } = chartCoords(t.keys[i]),
      axis = face >> 1,
      d = layer + t.depth[i] / 32767,
      x = axis === 0 ? d : u / 4,
      y = axis === 1 ? d : v / 4,
      z = axis === 2 ? d : axis === 1 ? v / 4 : u / 4,
      at = i * STATIC;
    features.set([x / 64, y / 16, z / 64, ...decodeOct(t.normals[i], t.normals[i + n])], at);
    // Solid angle and its first directional moment. Use the on-wire area
    // precision at fit time too, not the higher precision in the trace cache.
    for (let k = 0; k < LOBES; k++) {
      const j = (i * LOBES + k) * 3,
        a = area[j + 1],
        step = 2 ** Math.max(0, 26 - Math.clz32(a)),
        w = (Math.floor(a / step) * step) / 65535;
      if (!w) continue;
      const dir = decodeOct(t.sky[j * 2], t.sky[j * 2 + 1]);
      features[at + 6] += w;
      for (let c = 0; c < 3; c++) features[at + 7 + c] += w * dir[c];
    }
    let flux = 0;
    for (let k = 0; k < 16; k++) {
      const w = decodeScatter(scatter, i, k);
      flux += w;
      features[at + 12 + k] = 4 * Math.sqrt(w);
    }
    // Reflected sky integrates the transport kernel over the upper sky. Its
    // average gives a scale, NOT a fitted solar gain. Sparse sky escapes can
    // all miss even when a solar reflection exists, so zero is not a mask.
    features[at + AMPLITUDE] = (0.0001 + flux / (2 * Math.PI)) ** 0.25;
    features[at + 11] = Number(!!(t.surface[i] & CLIPPED));
    for (let k = 0; k < 4; k++) features[at + 28 + k] = ((t.support[i] >> (4 * k)) & 15) / 15;
    features[at + 32 + (t.surface[i] & ~CLIPPED)] = 1;
    let base = 0;
    for (let p = 0; p < PITCH.length; p++) {
      frac[0] = x / PITCH[p];
      frac[1] = y / PITCH[p];
      frac[2] = z / PITCH[p];
      for (let a = 0; a < 3; a++) {
        cell[a] = Math.floor(frac[a]);
        frac[a] -= cell[a];
        order[a] = a;
      }
      // Four vertices of the tetrahedron containing this position. Weights
      // sum to one, and the interpolant agrees on neighbouring simplex faces.
      order.sort((a, b): number => frac[b] - frac[a]);
      let hi = 1;
      for (let c = 0; c < 4; c++) {
        const j = i * CORNERS + p * 4 + c,
          lo = c === 3 ? 0 : frac[order[c]];
        const key =
          Math.imul(cell[0], 73856093) ^
          Math.imul(cell[1], 19349663) ^
          Math.imul(cell[2], 83492791) ^
          (p === 0 ? Math.imul(face, 0x9e3779b1) : 0);
        index[j] = base + (key & (SIZES[p] - 1));
        blend[j] = hi - lo;
        hi = lo;
        if (c < 3) cell[order[c]]++;
      }
      base += SIZES[p];
    }
  }
  return { features, index, blend };
}
export function spatialInput(
  s: FieldSites,
  i: number,
  grid: Float32Array | Float16Array,
  input: Float32Array
): void {
  for (let k = 0; k < STATIC; k++) input[k] = s.features[i * STATIC + k];
  input.fill(0, STATIC);
  for (let c = 0; c < CORNERS; c++) {
    const j = i * CORNERS + c,
      w = s.blend[j],
      src = s.index[j] * CHANNELS,
      dst = STATIC + (c >> 2) * CHANNELS;
    for (let k = 0; k < CHANNELS; k++) input[dst + k] += w * grid[src + k];
  }
}
/** Continuous daytime coordinate (outside [0, CONTROLS-1] at night). */
export function solarPhase(hour: number, hours: Float32Array): number {
  return ((CONTROLS - 1) * (hour - hours[0])) / (hours[hours.length - 1] - hours[0]);
}
