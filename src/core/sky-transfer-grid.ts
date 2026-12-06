// Shared by the ray bake and the asset format. Changing codec tables must not invalidate tracing.
export const HOURS = 128;
// Reflected sky: equal-solid-angle sectors, plus FP16 peak for the byte weights.
export const SCATTER_AZ = 8,
  SCATTER_Y = 2,
  SCATTER_BINS = SCATTER_AZ * SCATTER_Y,
  SCATTER_BYTES = SCATTER_BINS / 2 + 2;
export const LOBES = 8;
/** Third word of a packed cone: cosine-weighted visible solid angle. */
export function coneWeight(weights: Float16Array, cone: number): number {
  return weights[3 * cone + 2];
}
export const DEPTH_RANGE = 0.515;
export type Region = [number, number, number, number, number, number];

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
