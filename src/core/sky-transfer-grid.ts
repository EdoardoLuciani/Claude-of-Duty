// Shared by the ray bake and the asset format. Changing codec tables must not invalidate tracing.
export const HOURS = 128;
// Reflected sky: equal-solid-angle sectors, plus FP16 peak for the byte weights.
export const SCATTER_AZ = 8,
  SCATTER_Y = 2,
  SCATTER_BINS = SCATTER_AZ * SCATTER_Y,
  SCATTER_BYTES = SCATTER_BINS / 2 + 2;
export const LOBES = 8;
// Clipped corner irradiance belongs to a sheet, not a floor/ceiling at the virtual column.
export const CLIPPED = 128;
/** Third word of a packed cone: cosine-weighted visible solid angle. */
export function coneWeight(weights: Float16Array, cone: number): number {
  return weights[3 * cone + 2];
}
export function chartCoords(key: number): { face: number; layer: number; u: number; v: number } {
  return {
    face: key >>> 29,
    layer: ((key >>> 20) & 511) - 256,
    u: ((key >>> 10) & 1023) - 512,
    v: (key & 1023) - 512,
  };
}
const octByte = (v: number): number => Math.round(127.5 * (1 + v));
export function encodeOct(x: number, y: number, z: number): number {
  const inv = 1 / (Math.abs(x) + Math.abs(y) + Math.abs(z) || 1);
  x *= inv;
  z *= inv;

  return (
    octByte(y < 0 ? (1 - Math.abs(z)) * (x < 0 ? -1 : 1) : x) |
    (octByte(y < 0 ? (1 - Math.abs(x)) * (z < 0 ? -1 : 1) : z) << 8)
  );
}
export function decodeOct(a: number, b: number): [number, number, number] {
  let x = a / 127.5 - 1,
    z = b / 127.5 - 1;
  const y = 1 - Math.abs(x) - Math.abs(z);
  if (y < 0) [x, z] = [(1 - Math.abs(z)) * (x < 0 ? -1 : 1), (1 - Math.abs(x)) * (z < 0 ? -1 : 1)];
  const inv = 1 / Math.hypot(x, y, z);
  return [x * inv, y * inv, z * inv];
}
export function encodeScatter(view: DataView, row: number, terms: Float64Array): void {
  const o = row * SCATTER_BYTES,
    peak = Math.max(...terms);
  view.setFloat16(o + SCATTER_BYTES - 2, peak, true);
  const q = (k: number): number => (peak ? Math.round(15 * Math.sqrt(terms[k] / peak)) : 0);
  for (let k = 0; k < SCATTER_BINS; k += 2) view.setUint8(o + (k >> 1), q(k) | (q(k + 1) << 4));
}
export function decodeScatter(view: DataView, row: number, k: number): number {
  const o = row * SCATTER_BYTES,
    q = (view.getUint8(o + (k >> 1)) >> ((k & 1) * 4)) & 15;
  return view.getFloat16(o + SCATTER_BYTES - 2, true) * (q / 15) ** 2;
}
/** Sorted unsigned address: facing chart, metre depth layer, quarter-metre tangent address (including refined half-cell centres). */
export function chartKey(face: number, layer: number, u: number, v: number): number {
  if (
    face < 0 ||
    face > 5 ||
    layer < -256 ||
    layer > 255 ||
    u < -512 ||
    u > 511 ||
    v < -512 ||
    v > 511
  )
    throw new RangeError('transfer chart coordinate outside format');
  return ((face * 512 + layer + 256) * 1024 + u + 512) * 1024 + v + 512;
}
