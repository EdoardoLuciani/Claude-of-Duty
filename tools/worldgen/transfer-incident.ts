import { chartKey } from '../../src/core/sky-transfer-grid.ts';

/** First pass: low-sample full paths, kept in linear irradiance, not fitted codes.
 * Second pass: gather that incident field at diffuse hits. This amortizes the
 * rare paths which find small windows across all receivers seeing a surface. */
export interface IncidentCache {
  keys: Uint32Array;
  pilot: Uint8Array;
  radiusSq: Float32Array;
  inverse: number[];
  sky: Float32Array;
  curves: Float32Array;
}
export function incidentLookup(
  cache: IncidentCache,
  frames: Float32Array
): (x: number, y: number, z: number, nx: number, ny: number, nz: number) => number {
  const ids = new Map<number, number>();
  cache.keys.forEach((key, i): void => {
    if (!ids.has(key)) ids.set(key, i);
  });
  const M = cache.inverse,
    p = new Float64Array(3),
    n = new Float64Array(3);
  return (x, y, z, nx, ny, nz): number => {
    for (let j = 0; j < 3; j++) {
      p[j] = M[j + 12] + x * M[j] + y * M[j + 4] + z * M[j + 8];
      n[j] = nx * M[j] + ny * M[j + 4] + nz * M[j + 8];
    }
    let axis = Math.abs(n[0]) > Math.abs(n[1]) ? 0 : 1;
    if (Math.abs(n[2]) > Math.abs(n[axis])) axis = 2;
    const face = axis * 2 + Number(n[axis] < 0),
      u = p[axis === 0 ? 2 : 0],
      v = p[axis === 1 ? 2 : 1],
      layer = Math.round(p[axis]);
    for (let step = 1; step <= 2; step++) {
      const a = Math.round((u * 2) / step) * step,
        b = Math.round((v * 2) / step) * step;
      const id = ids.get(chartKey(face, layer, 2 * a, 2 * b));
      if (id === undefined) continue;
      const o = 6 * id,
        dx = frames[o] - x,
        dy = frames[o + 1] - y,
        dz = frames[o + 2] - z;
      if (
        dx * dx + dy * dy + dz * dz > cache.radiusSq[id] ||
        nx * frames[o + 3] + ny * frames[o + 4] + nz * frames[o + 5] < 0.95 ||
        Math.abs(dx * nx + dy * ny + dz * nz) > 0.05
      )
        continue;
      return id;
    }
    return -1;
  };
}
