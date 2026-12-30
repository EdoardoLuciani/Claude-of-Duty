import * as THREE from 'three';

import type {
  ModelVec3,
  WorldIntelMarker,
  WorldLadder,
  WorldManifest,
} from '../../src/core/model-metadata.ts';
import type { Assembler } from './builder.ts';
import type { BuildingInfo, BuildingSpec } from './buildings.ts';
import { worldOf } from './kit.ts';
import { LEVEL_YAW, SPAWNS } from './level/config.ts';
import { INTEL_POINTS } from './level/intel.ts';
import { STREET } from './level/layout.ts';
import { placed } from './placement.ts';

/** A building as the map tools and tests see it. */
interface BakedBuilding extends Pick<BuildingInfo, 'floorY' | 'roofY' | 'traversable'> {
  spec: Pick<
    BuildingSpec,
    | 'id'
    | 'x'
    | 'z'
    | 'w'
    | 'd'
    | 'enterable'
    | 'interiorFloors'
    | 'stairFlights'
    | 'exteriorStairs'
  >;
}
/** All of level.json; the game reads the `WorldManifest` part. */
export type BakedManifest = Omit<WorldManifest, 'buildings' | 'spawns'> & {
  skyConfigHash: string;
  spawns: (WorldManifest['spawns'][number] & { id: string })[];
  buildings?: BakedBuilding[];
};
/** Manifest fields a map builder authors; the exporter adds the bundle header and products. */
export type BuildMetadata = Omit<
  BakedManifest,
  'version' | 'sourceHash' | 'assets' | 'navigation' | 'stats' | 'mapId' | 'skyConfigHash'
>;

export const COURTYARD_LOCAL_BOUNDS = new THREE.Box3(
  new THREE.Vector3(-62, -2, -62),
  new THREE.Vector3(62, 26, 62)
);

const point = new THREE.Vector3();

export function worldMetadata(A: Assembler, buildings: BuildingInfo[]): BuildMetadata {
  const matrix = A.xform;
  const bounds = COURTYARD_LOCAL_BOUNDS.clone().applyMatrix4(matrix);

  const spawns: (BuildMetadata['spawns'][number] & { team: string })[] = SPAWNS.map(
    ([x, z, yaw, tag]): (typeof spawns)[number] => {
      const worldYaw = yaw + LEVEL_YAW;
      return {
        id: tag.replaceAll(' ', '_'),
        position: worldOf(matrix, x, 0, z),
        forward: [-Math.sin(worldYaw), 0, -Math.cos(worldYaw)],
        yaw: worldYaw,
        tag,
        team: 'any',
      };
    }
  );

  const warm: ModelVec3 = [1, 0.5271151065826416, 0.1946178376674652];
  const amber: ModelVec3 = [1, 0.47353148460388184, 0.13013647496700287];
  const lights: (WorldManifest['lights'][number] & { id: string })[] = A.interiorLights.map(
    ({ x, y, z }, index): (typeof lights)[number] => ({
      id: `interior_${String(index + 1).padStart(2, '0')}`,
      kind: 'interior',
      position: worldOf(matrix, x, y, z),
      color: warm,
      range: 13,
      dayCd: 64,
      nightCd: 64,
    })
  );
  lights.push(
    ...placed('lamp_glass').map(({ elements: e }, index): (typeof lights)[number] => ({
      id: `street_${String(index + 1).padStart(2, '0')}`,
      kind: 'street',
      position: worldOf(matrix, e[12], e[13] - 0.12, e[14]),
      color: amber,
      range: 22,
      dayCd: 0,
      nightCd: 255,
    }))
  );

  return {
    transform: matrix.toArray(),
    bounds: { min: bounds.min.toArray(), max: bounds.max.toArray() },
    spawns,
    buildings: buildings.map(({ spec, floorY, roofY, traversable }): BakedBuilding => {
      const { id, x, z, w, d, enterable, interiorFloors, stairFlights, exteriorStairs } = spec;
      return {
        spec: { id, x, z, w, d, enterable, interiorFloors, stairFlights, exteriorStairs },
        floorY,
        roofY,
        traversable,
      };
    }),
    minimap: {
      labels: buildings.map(({ spec }): BakedManifest['minimap']['labels'][number] => {
        const [x, , z] = worldOf(matrix, spec.x, 0, spec.z);
        const kind = spec.ruin ? 'ruin' : spec.rooms?.[0].furnish[0].id;
        return {
          x,
          z,
          w: spec.w * Math.abs(matrix.elements[0]) + spec.d * Math.abs(matrix.elements[8]),
          code: spec.id,
          text: kind?.toUpperCase() ?? null,
        };
      }),
    },
    volumes: buildings.flatMap((building): WorldLadder[] =>
      building.ladders.map((ld): WorldLadder => {
        const [x, y0, z] = worldOf(matrix, ld.x, ld.y0, ld.z);
        point.set(ld.nx, 0, ld.nz).transformDirection(matrix);
        return {
          kind: 'ladder',
          x,
          y0,
          z,
          y1: ld.y1,
          radius: ld.radius,
          nx: point.x,
          nz: point.z,
        };
      })
    ),
    lights,
    query: { street: STREET },
    WORLD: {
      MARKERS: {
        INTEL: INTEL_POINTS.map(({ id, tag, x, y, z }): WorldIntelMarker => ({
          id,
          tag,
          position: worldOf(matrix, x, y, z),
        })),
      },
    },
  };
}
