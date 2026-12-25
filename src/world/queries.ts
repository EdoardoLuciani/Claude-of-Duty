/** Runtime spatial queries driven entirely by the loaded world manifest. */
import type { Vector3Like } from 'three';

import type {
  CourseGate,
  WorldLadder,
  WorldManifest,
  WorldRangeStation,
  WorldRangeTarget,
} from '../core/model-metadata.ts';

type WorldQueryMetadata = Pick<WorldManifest, 'query' | 'volumes' | 'WORLD'>;
type ClimbLadder = WorldLadder & { nx: number; nz: number };

// Manifest data may lack exit normals; never publish an invalid climb.
function isClimbLadder(ladder: WorldLadder): ladder is ClimbLadder {
  return (
    Number.isFinite(ladder.x) &&
    Number.isFinite(ladder.z) &&
    Number.isFinite(ladder.y0) &&
    Number.isFinite(ladder.y1) &&
    typeof ladder.nx === 'number' &&
    Number.isFinite(ladder.nx) &&
    typeof ladder.nz === 'number' &&
    Number.isFinite(ladder.nz)
  );
}

export class WorldQueries {
  declare street: NonNullable<WorldManifest['query']>['street'];
  declare ladders: WorldLadder[];
  readonly course: readonly CourseGate[];
  readonly rangeStation: Readonly<WorldRangeStation> | undefined;
  readonly rangeTargets: readonly WorldRangeTarget[];

  constructor(meta: WorldQueryMetadata) {
    this.street = meta.query?.street;
    this.ladders = meta.volumes ?? [];
    this.course = meta.WORLD?.MARKERS?.COURSE ?? [];
    this.rangeStation = meta.WORLD?.MARKERS?.RANGE_STATION;
    this.rangeTargets = meta.WORLD?.MARKERS?.RANGE_TARGETS ?? [];
  }

  /** The resolved impact touches the front of an authored +Z target face. */
  rangeTargetAt(point: Vector3Like, normal: Vector3Like): WorldRangeTarget | undefined {
    if (normal.z <= 0.9) return;
    for (const target of this.rangeTargets) {
      if (
        Math.abs(point.z - target.z) < 0.05 &&
        Math.abs(point.x - target.x) <= target.width / 2 &&
        Math.abs(point.y - target.y) <= target.height / 2
      )
        return target;
    }
    return undefined;
  }

  /** Ladder whose catch cylinder contains the world-space point, or null. */
  ladderAt(x: number, y: number, z: number): ClimbLadder | null {
    for (const ladder of this.ladders) {
      if (!isClimbLadder(ladder)) continue;
      const dx = x - ladder.x;
      const dz = z - ladder.z;
      const r = ladder.radius;
      if (dx * dx + dz * dz > r * r) continue;
      if (y < ladder.y0 - 0.5 || y > ladder.y1 + 0.5) continue;
      return ladder;
    }
    return null;
  }

  /** Cheap analytic ground hint; physics owns the exact collision height. */
  groundY(x: number, z: number): number {
    const street = this.street;
    if (!street) return 0;
    if (Math.abs(x) < street.halfWidth) {
      return (1 - (x / street.halfWidth) ** 2) * 0.055 + 0.004;
    }
    if (Math.abs(x) < street.kerb && z > street.zMin && z < street.zMax) return street.walkH;
    return 0.03;
  }
}
