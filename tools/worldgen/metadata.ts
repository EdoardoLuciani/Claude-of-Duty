import * as THREE from 'three';

import type {
  ModelVec3,
  WorldIntelMarker,
  WorldLadder,
  WorldManifest,
} from '../../src/core/model-metadata.ts';
import type { Assembler } from './builder.ts';
import type { BuildingInfo, BuildingSpec } from './buildings.ts';
import { SPAWNS } from './level/config.ts';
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
const lensPosition = new THREE.Vector3();

function worldPosition(A: Assembler, value: THREE.Vector3Like, yOffset = 0): ModelVec3 {
  return point
    .set(value.x, value.y + yOffset, value.z)
    .applyMatrix4(A.xform)
    .toArray();
}

export function worldMetadata(A: Assembler, buildings: BuildingInfo[]): BuildMetadata {
  const matrix = A.xform.clone();
  const bounds = COURTYARD_LOCAL_BOUNDS.clone().applyMatrix4(matrix);

  const spawns: (BuildMetadata['spawns'][number] & { team: string })[] = SPAWNS.map(
    ([x, z, yaw, tag]): (typeof spawns)[number] => {
      const worldYaw = yaw + A.ry;
      return {
        id: tag.replaceAll(' ', '_'),
        position: new THREE.Vector3(x, 0, z).applyMatrix4(matrix).toArray(),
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
    (entry, index): (typeof lights)[number] => ({
      id: `interior_${String(index + 1).padStart(2, '0')}`,
      kind: 'interior',
      position: worldPosition(A, entry),
      color: warm,
      range: 13,
      dayCd: 64,
      nightCd: 64,
    })
  );
  lights.push(
    ...placed('lamp_glass').map((lens, index): (typeof lights)[number] => ({
      id: `street_${String(index + 1).padStart(2, '0')}`,
      kind: 'street',
      position: worldPosition(A, lensPosition.setFromMatrixPosition(lens), -0.12),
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
        const [x, , z] = worldPosition(A, { x: spec.x, y: 0, z: spec.z });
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
        const foot = worldPosition(A, { x: ld.x, y: ld.y0, z: ld.z });
        point.set(ld.nx, 0, ld.nz).transformDirection(A.xform);
        return {
          kind: 'ladder',
          x: foot[0],
          y0: foot[1],
          z: foot[2],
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
        INTEL: INTEL_POINTS.map((point): WorldIntelMarker => ({
          id: point.id,
          tag: point.tag,
          position: new THREE.Vector3(point.x, point.y, point.z).applyMatrix4(matrix).toArray(),
        })),
      },
    },
  };
}
