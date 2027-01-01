/** Runtime spatial queries driven entirely by the loaded world manifest. */
import { Matrix4, Vector3 } from 'three';
import type { Vector3Like } from 'three';

import type {
  CourseGate,
  WorldLadder,
  WorldManifest,
  WorldRangeStation,
  WorldRangeTarget,
} from '../core/model-metadata.ts';

type WorldQueryMetadata = Pick<
  WorldManifest,
  'buildings' | 'query' | 'transform' | 'volumes' | 'WORLD'
>;

export class WorldQueries {
  declare street: NonNullable<WorldManifest['query']>['street'];
  declare ladders: WorldLadder[];
  readonly course: readonly CourseGate[];
  readonly rangeStation: Readonly<WorldRangeStation> | undefined;
  readonly rangeTargets: readonly WorldRangeTarget[];
  private readonly buildings: NonNullable<WorldManifest['buildings']>;
  private readonly toLevel: Matrix4;

  constructor(meta: WorldQueryMetadata) {
    this.street = meta.query?.street;
    this.ladders = meta.volumes ?? [];
    this.course = meta.WORLD?.MARKERS?.COURSE ?? [];
    this.rangeStation = meta.WORLD?.MARKERS?.RANGE_STATION;
    this.rangeTargets = meta.WORLD?.MARKERS?.RANGE_TARGETS ?? [];
    this.buildings = meta.buildings ?? [];
    this.toLevel = new Matrix4().fromArray(meta.transform).invert();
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

  /** Code of the building whose footprint is nearest the world-space point, as on the minimap. */
  nearestBuilding(x: number, z: number): string {
    const p = new Vector3(x, 0, z).applyMatrix4(this.toLevel);
    let code = '';
    let best = Infinity;
    for (const { spec } of this.buildings) {
      const dx = Math.max(0, Math.abs(p.x - spec.x) - spec.w / 2);
      const dz = Math.max(0, Math.abs(p.z - spec.z) - spec.d / 2);
      const d = dx * dx + dz * dz;
      if (d >= best) continue;
      best = d;
      code = spec.id;
    }
    return code;
  }

  /** Ladder whose catch cylinder contains the world-space point, or null. */
  ladderAt(x: number, y: number, z: number): WorldLadder | null {
    for (const ladder of this.ladders) {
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
