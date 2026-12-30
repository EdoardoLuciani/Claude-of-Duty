import { SURFACE_NAMES, type SurfaceName } from '../../src/physics/surfaces.ts';

// Linear visible diffuse reflectance of representative finishes. The collision
// bake has no texture, specular lobe or transmission; metal represents painted
// and oxidized steel, and clear glass/water have no assigned diffuse return.
const ALBEDO: Record<SurfaceName, number> = {
  concrete: 0.25,
  metal: 0.06,
  wood: 0.14,
  dirt: 0.15,
  sand: 0.25,
  glass: 0,
  water: 0,
  foliage: 0.12,
  fabric: 0.12,
  flesh: 0.22,
  rubber: 0.04,
  plaster: 0.4,
  asphalt: 0.075,
};
export const REFLECTANCE = SURFACE_NAMES.map((s): number => ALBEDO[s]);
