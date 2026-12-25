import type { Assembler } from './builder.ts';
import type { BuildingInfo } from './buildings.ts';
import { buildBuilding, dressCollapse } from './buildings.ts';
import { buildGate, buildPerimeter, buildVista, dressBuildings, dressStreet } from './dressing.ts';
import { buildGround } from './ground.ts';
import { BUILDINGS } from './level/layout.ts';
import { placeBaked } from './placement.ts';
import { registerProps } from './props.ts';

/**
 * Populate an Assembler with the complete authored level. Each element draws
 * from its own `keyedRng` stream; there is no level-wide random sequence.
 */
export function buildWorld(A: Assembler): BuildingInfo[] {
  registerProps(A);
  buildGround(A);

  const buildings = [];
  for (const spec of BUILDINGS) {
    const info = buildBuilding(A, spec);
    buildings.push(info);
    if (spec.collapseDebris) dressCollapse(A, info, ...spec.collapseDebris);
  }

  buildGate(A);
  buildPerimeter(A);
  buildVista(A);

  dressStreet(A);
  dressBuildings(A, buildings);
  placeBaked(A);
  return buildings;
}
