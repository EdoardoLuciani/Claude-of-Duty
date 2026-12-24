import type { SurfaceName } from '../physics/surfaces.ts';
import type { FoleyKind } from './foley-urls.ts';

/** Explicit related-material mappings; source/design limits are intentional related-material approximations. */
export const IMPACT_BANK = {
  concrete: 'impact-concrete',
  asphalt: 'impact-concrete',
  // Flesh impacts use the recorded body-hit path; direct generic requests keep the hard fallback.
  flesh: null,
  plaster: 'impact-concrete',
  metal: 'impact-metal',
  wood: 'impact-wood',
  dirt: 'impact-dirt',
  sand: 'impact-sand',
  glass: 'impact-glass',
  water: 'impact-water',
  foliage: 'impact-foliage',
  fabric: 'impact-fabric',
  rubber: 'impact-rubber',
} satisfies Record<SurfaceName, FoleyKind | null>;
const concrete = { walk: 'step-concrete-walk', run: 'step-concrete-run' } as const;
const fabric = { walk: 'step-fabric-walk', run: 'step-fabric-run' } as const;
export const STEP_BANK: Record<SurfaceName, { walk: FoleyKind; run: FoleyKind }> = {
  concrete,
  asphalt: concrete,
  plaster: concrete,
  metal: { walk: 'step-metal-walk', run: 'step-metal-run' },
  wood: { walk: 'step-wood-walk', run: 'step-wood-run' },
  dirt: { walk: 'step-dirt-walk', run: 'step-dirt-run' },
  sand: { walk: 'step-sand-walk', run: 'step-sand-run' },
  foliage: { walk: 'step-grass-walk', run: 'step-grass-run' },
  glass: { walk: 'step-glass-walk', run: 'step-glass-run' },
  fabric,
  rubber: fabric,
  flesh: fabric,
  water: fabric,
};
export const FALL_BANK: Record<SurfaceName, FoleyKind> = {
  concrete: 'fall-hard',
  asphalt: 'fall-hard',
  plaster: 'fall-hard',
  metal: 'fall-hard',
  glass: 'fall-hard',
  wood: 'fall-wood',
  dirt: 'fall-earth',
  sand: 'fall-earth',
  foliage: 'fall-grass',
  fabric: 'fall-soft',
  rubber: 'fall-soft',
  flesh: 'fall-soft',
  water: 'fall-water',
};
/** Per-gait mix; unknown gaits fall back to the always-present walk level. */
type GaitMix = { walk: number; [gait: string]: number | undefined };
const GAIT_LEVEL: GaitMix = { walk: 0.62, run: 1, sprint: 1.25, crouch: 0.42, land: 1.3 };
const GEAR_LEVEL: GaitMix = { walk: 0.25, run: 0.7, sprint: 1, crouch: 0.08, land: 1 };
export const FOLEY_MIX = {
  impact: 1,
  impactLevel: { plaster: 0.8, sand: 2 } as Partial<Record<SurfaceName, number>>,
  step: 1,
  // The player's own boots: quiet feedback, below the enemy steps worth hearing.
  ownStep: 0.36,
  gait: GAIT_LEVEL,
  // Fixed surface references measured through the normal graph, not per-event normalization.
  stepLevel: {
    'step-concrete-walk': 1.3,
    'step-concrete-run': 1.55,
    'step-metal-walk': 0.76,
    'step-metal-run': 0.73,
    'step-wood-walk': 0.85,
    'step-wood-run': 0.82,
    'step-dirt-walk': 0.97,
    'step-dirt-run': 0.75,
    'step-grass-walk': 0.83,
    'step-grass-run': 0.57,
    'step-sand-run': 0.98,
  } as Partial<Record<FoleyKind, number>>,
  gear: GEAR_LEVEL,
  gearLevel: 0.45,
  splashLevel: 0.65,
  cloth: 0.85,
  fall: 1.25,
  supplyGear: 0.6,
  impactSend: 0.25,
  stepSend: 0.3,
  clothSend: 0.2,
  fallSend: 0.4,
} as const;
export interface FoleyOptions {
  when?: number | undefined;
  surface?: SurfaceName | undefined;
  gait?: string | undefined;
  level?: number | undefined;
  gear?: number | undefined;
}
