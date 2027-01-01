import type { Gait } from '../core/events.ts';
import type { SurfaceName } from '../physics/surfaces.ts';
import type { FoleyKind } from './foley-urls.ts';
import type { CueOptions } from './types.ts';

/** A take bank per surface. No map has a surface without one that can be hit or walked on. */
export type SurfaceBank<T> = { concrete: T } & Partial<Record<SurfaceName, T>>;

/** Explicit related-material mappings; approximations between them are intentional. */
export const IMPACT_BANK: SurfaceBank<FoleyKind | 'flesh'> = {
  concrete: 'impact-concrete',
  asphalt: 'impact-concrete',
  flesh: 'flesh',
  plaster: 'impact-concrete',
  metal: 'impact-metal',
  wood: 'impact-wood',
  dirt: 'impact-dirt',
  sand: 'impact-sand',
  glass: 'impact-glass',
  fabric: 'impact-fabric',
  rubber: 'impact-rubber',
};
const concrete = { walk: 'step-concrete-walk', run: 'step-concrete-run' } as const;
const fabric = { walk: 'step-fabric-walk', run: 'step-fabric-run' } as const;
export const STEP_BANK: SurfaceBank<{ walk: FoleyKind; run: FoleyKind }> = {
  concrete,
  asphalt: concrete,
  plaster: concrete,
  metal: { walk: 'step-metal-walk', run: 'step-metal-run' },
  wood: { walk: 'step-wood-walk', run: 'step-wood-run' },
  dirt: { walk: 'step-dirt-walk', run: 'step-dirt-run' },
  sand: { walk: 'step-sand-walk', run: 'step-sand-run' },
  glass: { walk: 'step-glass-walk', run: 'step-glass-run' },
  fabric,
  rubber: fabric,
  flesh: fabric,
};
export const FALL_BANK: SurfaceBank<FoleyKind> = {
  concrete: 'fall-hard',
  asphalt: 'fall-hard',
  plaster: 'fall-hard',
  metal: 'fall-hard',
  glass: 'fall-hard',
  wood: 'fall-wood',
  dirt: 'fall-earth',
  sand: 'fall-earth',
  fabric: 'fall-soft',
  rubber: 'fall-soft',
  flesh: 'fall-soft',
};
const GAIT_LEVEL: Record<Gait, number> = {
  walk: 0.62,
  run: 1,
  crouch: 0.42,
  land: 1.3,
};
const GEAR_LEVEL: Record<Gait, number> = { walk: 0.25, run: 0.7, crouch: 0.08, land: 1 };
export const FOLEY_MIX = {
  impactLevel: { concrete: 1.5, asphalt: 1.5, plaster: 1.2, sand: 2 } as Partial<
    Record<SurfaceName, number>
  >,
  // The player's own boots, on top of `gait`: barely there, because they never stop. Walking is
  // cut most; running keeps some feedback.
  ownStep: { walk: 0.05, run: 0.08, crouch: 0.05 },
  ownLand: 0.55,
  enemyStep: 0.63,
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
    'step-sand-run': 0.98,
    'step-glass-walk': 2.2,
    'step-glass-run': 2,
  } as Partial<Record<FoleyKind, number>>,
  gear: GEAR_LEVEL,
  gearLevel: 0.45,
  cloth: 0.25,
  /** Lowpass corner in Hz: the takes are close-miked and hiss in the head-locked mix. */
  clothCutoff: 3500,
  fall: 1.25,
  supplyGear: 0.6,
  stepSend: 0.3,
  clothSend: 0.2,
  fallSend: 0.4,
} as const;
export interface FoleyOptions extends CueOptions {
  surface?: SurfaceName | undefined;
  gait?: Gait | undefined;
  gear?: number | undefined;
}
