import type { PLAYABLE_MAPS } from '../../src/core/playable-maps.ts';
import { buildWorld } from './build.ts';
import type { Assembler } from './builder.ts';
import { LEVEL_TX, LEVEL_TZ, LEVEL_YAW } from './level/config.ts';
import { buildTraining, trainingMetadata } from './level/training.ts';
import { type BuildMetadata, worldMetadata } from './metadata.ts';
import { openingRegions, type Region } from './transfer-charts.ts';

export const PLAYABLE_MAP_BUILDERS: Record<
  (typeof PLAYABLE_MAPS)[number]['id'],
  (assembler: Assembler, refinements?: Region[]) => BuildMetadata
> = {
  courtyard(A, refinements): BuildMetadata {
    A.setTransform(LEVEL_YAW, LEVEL_TX, LEVEL_TZ);
    const buildings = buildWorld(A);
    refinements?.push(...openingRegions(buildings));
    return worldMetadata(A, buildings);
  },
  'training-grounds'(A): BuildMetadata {
    buildTraining(A);
    return trainingMetadata(A);
  },
};
