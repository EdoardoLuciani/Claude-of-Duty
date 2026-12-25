import { ALLEYS, STREET } from './level/layout.ts';
import { fbm3 } from './util.ts';

export const ALLEY_MOUTHS: { side: number; z0: number; z1: number }[] = [];
for (const [x0, z0, x1, z1] of ALLEYS) {
  const xa = Math.min(x0, x1),
    xb = Math.max(x0, x1);
  const za = Math.min(z0, z1) - 0.2,
    zb = Math.max(z0, z1) + 0.2;
  if (xa >= STREET.kerb - 0.5) ALLEY_MOUTHS.push({ side: 1, z0: za, z1: zb });
  if (xb <= -STREET.kerb + 0.5) ALLEY_MOUTHS.push({ side: -1, z0: za, z1: zb });
}

const TERRAIN_STEP = 4;
export const TERRAIN_HALF = 84;
export const TERRAIN_SEGMENTS = (TERRAIN_HALF * 2) / TERRAIN_STEP;
/** Sculpted ground: sunk under the street, flush with the alley slabs round them. */
export function terrainVertexY(x: number, z: number): number {
  let away = Math.max(Math.abs(x) - STREET.kerb, STREET.zMin - z, z - STREET.zMax);
  if (away <= 0) return -0.05;
  for (const [x0, z0, x1, z1] of ALLEYS) {
    const dx = Math.max(Math.min(x0, x1) - x, x - Math.max(x0, x1));
    const dz = Math.max(Math.min(z0, z1) - z, z - Math.max(z0, z1));
    away = Math.min(away, Math.max(dx, dz));
  }
  const rise = Math.min(1, Math.max(0, (away - TERRAIN_STEP) / 8));
  return (fbm3(x * 0.045, 7.3, z * 0.045, 3) - 0.5) * 1.1 * rise + 0.055;
}

/** Terrain surface height on buildGround()'s mesh:
 * same vertex heights on the 4 m grid, same quad diagonal (top-left →
 * bottom-right in world XZ), triangle-interpolated. */
function terrainY(x: number, z: number): number {
  const gx = Math.min(TERRAIN_HALF - 1e-4, Math.max(-TERRAIN_HALF, x));
  const gz = Math.min(TERRAIN_HALF - 1e-4, Math.max(-TERRAIN_HALF, z));
  const x0 = Math.floor((gx + TERRAIN_HALF) / TERRAIN_STEP) * TERRAIN_STEP - TERRAIN_HALF;
  const z0 = Math.floor((gz + TERRAIN_HALF) / TERRAIN_STEP) * TERRAIN_STEP - TERRAIN_HALF;
  const u = (gx - x0) / TERRAIN_STEP;
  const w = (gz - z0) / TERRAIN_STEP;
  const hA = terrainVertexY(x0, z0); // (0,0)
  const hB = terrainVertexY(x0, z0 + TERRAIN_STEP); // (0,1)
  const hC = terrainVertexY(x0 + TERRAIN_STEP, z0 + TERRAIN_STEP); // (1,1)
  const hD = terrainVertexY(x0 + TERRAIN_STEP, z0); // (1,0)
  // PlaneGeometry splits each quad along the (0,1)-(1,0) diagonal
  if (u + w <= 1) return hA * (1 - u - w) + hB * w + hD * u;
  return hC * (u + w - 1) + hB * (1 - u) + hD * (1 - w);
}

/** Cheap analytic ground hint; physics owns the exact collision height.
 * Tracks the surfaces buildGround() actually renders — road camber, pavement
 * tops, alley overlays and the undulating sand — so scattered dressing lands
 * on the visual ground instead of a flat guess. */
export function groundY(x: number, z: number): number {
  if (z > STREET.zMin && z < STREET.zMax) {
    if (Math.abs(x) < STREET.halfWidth) {
      return (1 - (x / STREET.halfWidth) ** 2) * 0.055 + 0.004;
    }
    if (Math.abs(x) < STREET.kerb) {
      const side = x > 0 ? 1 : -1;
      for (const mouth of ALLEY_MOUTHS) {
        if (mouth.side === side && z > mouth.z0 && z < mouth.z1) return 0.07;
      }
      return STREET.walkH;
    }
    for (const [x0, z0, x1, z1] of ALLEYS) {
      // rects are not guaranteed min→max (east gravel yard is z0 > z1)
      const xa = Math.min(x0, x1),
        xb = Math.max(x0, x1);
      const za = Math.min(z0, z1),
        zb = Math.max(z0, z1);
      if (x > xa && x < xb && z > za && z < zb) return 0.06; // alley overlay top
    }
  }
  return terrainY(x, z);
}
