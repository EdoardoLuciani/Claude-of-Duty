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
  const keys = cache.keys;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (!ids.has(key)) ids.set(key, i);
  }
  const M = cache.inverse,
    m0 = M[0],
    m1 = M[1],
    m2 = M[2],
    m4 = M[4],
    m5 = M[5],
    m6 = M[6],
    m8 = M[8],
    m9 = M[9],
    m10 = M[10],
    m12 = M[12],
    m13 = M[13],
    m14 = M[14];
  const radiusSq = cache.radiusSq;
  return (x, y, z, nx, ny, nz): number => {
    const px = m12 + x * m0 + y * m4 + z * m8,
      py = m13 + x * m1 + y * m5 + z * m9,
      pz = m14 + x * m2 + y * m6 + z * m10;
    const rx = nx * m0 + ny * m4 + nz * m8,
      ry = nx * m1 + ny * m5 + nz * m9,
      rz = nx * m2 + ny * m6 + nz * m10;
    const ax = rx < 0 ? -rx : rx,
      ay = ry < 0 ? -ry : ry,
      az = rz < 0 ? -rz : rz;
    let axis = ax > ay ? 0 : 1;
    if (az > (axis === 0 ? ax : ay)) axis = 2;
    const face = axis * 2 + Number((axis === 0 ? rx : axis === 1 ? ry : rz) < 0),
      u = axis === 0 ? pz : px,
      v = axis === 1 ? pz : py,
      layer = Math.round(axis === 0 ? px : axis === 1 ? py : pz);
    if (layer < -256 || layer > 255) return -1;
    const base = (face << 29) | ((layer + 256) << 20);
    for (let step = 1; step <= 2; step++) {
      const a = Math.round((u * 2) / step) * step * 2,
        b = Math.round((v * 2) / step) * step * 2;
      if (a < -512 || a > 511 || b < -512 || b > 511) continue;
      const id = ids.get((base | ((a + 512) << 10) | (b + 512)) >>> 0);
      if (id === undefined) continue;
      const o = 6 * id,
        dx = frames[o] - x,
        dy = frames[o + 1] - y,
        dz = frames[o + 2] - z;
      if (
        dx * dx + dy * dy + dz * dz > radiusSq[id] ||
        nx * frames[o + 3] + ny * frames[o + 4] + nz * frames[o + 5] < 0.95 ||
        Math.abs(dx * nx + dy * ny + dz * nz) > 0.05
      )
        continue;
      return id;
    }
    return -1;
  };
}
