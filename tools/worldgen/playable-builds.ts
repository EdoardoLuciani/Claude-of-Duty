import type { PLAYABLE_MAPS } from '../../src/core/playable-maps.ts';
import { buildWorld } from './build.ts';
import type { Assembler } from './builder.ts';
import { LEVEL_TX, LEVEL_TZ, LEVEL_YAW } from './level/config.ts';
import { buildTraining, trainingMetadata } from './level/training.ts';
import { type BuildMetadata, COURTYARD_LOCAL_BOUNDS, worldMetadata } from './metadata.ts';

interface PlayableBuild {
  metadata: BuildMetadata;
  /** Level-space corners of where players can stand. */
  playable: readonly number[];
}
export const PLAYABLE_MAP_BUILDERS: Record<
  (typeof PLAYABLE_MAPS)[number]['id'],
  (assembler: Assembler) => PlayableBuild
> = {
  courtyard(A): PlayableBuild {
    A.setTransform(LEVEL_YAW, LEVEL_TX, LEVEL_TZ);
    const buildings = buildWorld(A);
    const { min, max } = COURTYARD_LOCAL_BOUNDS;
    return {
      metadata: worldMetadata(A, buildings),
      playable: [...min, ...max],
    };
  },
  'training-grounds'(A): PlayableBuild {
    buildTraining(A);
    const metadata = trainingMetadata(A),
      { min, max } = metadata.bounds;
    return {
      metadata,
      playable: [...min, ...max],
    };
  },
};
