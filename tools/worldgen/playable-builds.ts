import type { PLAYABLE_MAPS } from '../../src/core/playable-maps.ts';
import type { Region } from '../lib/transfer-chart.ts';
import type { SkyConfig } from '../lib/transfer-format.ts';
import { buildWorld } from './build.ts';
import type { Assembler } from './builder.ts';
import { LEVEL_TX, LEVEL_TZ, LEVEL_YAW } from './level/config.ts';
import { buildTraining, trainingMetadata } from './level/training.ts';
import { type BuildMetadata, COURTYARD_LOCAL_BOUNDS, worldMetadata } from './metadata.ts';
import { openingRegions } from './transfer-charts.ts';

interface PlayableBuild {
  metadata: BuildMetadata;
  sky: Pick<SkyConfig, 'bounds' | 'rate' | 'gzipBudgetMiB'> & {
    regions(overheads: Region[]): Region[];
  };
}
export const PLAYABLE_MAP_BUILDERS: Record<
  (typeof PLAYABLE_MAPS)[number]['id'],
  (assembler: Assembler) => PlayableBuild
> = {
  courtyard(A): PlayableBuild {
    A.setTransform(LEVEL_YAW, LEVEL_TX, LEVEL_TZ);
    const buildings = buildWorld(A);
    const { min, max } = COURTYARD_LOCAL_BOUNDS;
    // Blanket overhead refinement includes whole storeys here; refine the authored reveals instead.
    return {
      metadata: worldMetadata(A, buildings),
      sky: {
        bounds: [min.x, min.y, min.z, max.x, max.y, max.z],
        rate: 0,
        gzipBudgetMiB: 7.13,
        regions: (overheads): Region[] => openingRegions(buildings, overheads),
      },
    };
  },
  'training-grounds'(A): PlayableBuild {
    buildTraining(A);
    const metadata = trainingMetadata(A),
      { min, max } = metadata.bounds;
    return {
      metadata,
      sky: {
        bounds: [
          Math.floor(min[0]),
          Math.floor(min[1]),
          Math.floor(min[2]),
          Math.ceil(max[0]),
          Math.ceil(max[1]),
          Math.ceil(max[2]),
        ],
        rate: 1,
        gzipBudgetMiB: 2.23,
        regions: (overheads): Region[] => overheads,
      },
    };
  },
};
