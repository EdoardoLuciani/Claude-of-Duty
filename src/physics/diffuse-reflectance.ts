import { SURFACE_NAMES, type SurfaceName } from './surfaces.ts';

// Diffuse grey reflectances of the collision oracle, independent of the visual palette.
const ALBEDO: Record<SurfaceName, number> = {
  concrete: 0.27,
  metal: 0.1,
  wood: 0.16,
  dirt: 0.18,
  sand: 0.32,
  glass: 0.06,
  water: 0.04,
  foliage: 0.12,
  fabric: 0.14,
  flesh: 0.22,
  rubber: 0.04,
  plaster: 0.45,
};
export const REFLECTANCE = SURFACE_NAMES.map((s): number => ALBEDO[s]);
