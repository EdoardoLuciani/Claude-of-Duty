import { exportNavMesh, type NavMesh, type OffMeshConnectionParams } from '@recast-navigation/core';
import { generateTiledNavMesh } from '@recast-navigation/generators';
import * as THREE from 'three';

import { INFANTRY } from '../../src/ai/capabilities.ts';
import { LADDER, LadderMotor } from '../../src/ai/ladder.ts';
import { NAV_LADDER_FLAG, NAV_PROFILE } from '../../src/ai/nav-format.ts';
import { SurfaceNav } from '../../src/ai/nav.ts';
import type { WorldLadder } from '../../src/core/model-metadata.ts';
import { CharacterController } from '../../src/physics/character.ts';
import type { PhysicsSystem } from '../../src/physics/index.ts';
import {
  checkedLadderDescriptors,
  NAV_CONFIG,
  NAV_LINK_RADIUS,
  navigationComponents,
  packNav,
  validateNativeNav,
} from '../lib/nav-format.ts';
import { buildTiledNavMesh } from './nav-tiles.ts';

// Starting the workers costs more than building a small mesh, such as a test fixture.
const WORKER_TRIANGLES = 10_000;

interface NavBakeResult {
  buffer: Uint8Array;
  polygons: number;
  components: number;
}

function buildSerialNavMesh(
  positions: Float32Array,
  offMeshConnections: OffMeshConnectionParams[]
): NavMesh {
  const indices = Uint32Array.from({ length: positions.length / 3 }, (_, i): number => i);
  const generated = generateTiledNavMesh(positions, indices, { ...NAV_CONFIG, offMeshConnections });
  if (!generated.success) throw new Error(`[nav bake] ${generated.error}`);
  return generated.navMesh;
}

// Bake from the cooked collision; controller-backed smoke fixtures use the same profile.
export async function bakePhysicsNav(
  phys: PhysicsSystem,
  bounds: THREE.Box3,
  provenance: { sourceHash?: string; collisionAsset?: string } = {},
  volumes: WorldLadder[] = []
): Promise<NavBakeResult> {
  const positions = phys.staticWorld.pos;
  const ladders = checkedLadderDescriptors(volumes);
  const offMeshConnections = ladders.map((d): OffMeshConnectionParams => ({
    startPosition: d.points[0],
    endPosition: d.points[3],
    radius: NAV_LINK_RADIUS,
    bidirectional: true,
    flags: NAV_LADDER_FLAG,
    userId: d.id,
  }));
  const navMesh =
    phys.triangleCount < WORKER_TRIANGLES
      ? buildSerialNavMesh(positions, offMeshConnections)
      : await buildTiledNavMesh(positions, offMeshConnections);
  const { componentRecords, walkingComponents } = navigationComponents(navMesh);
  const nav = new SurfaceNav(phys, navMesh, componentRecords, walkingComponents, {
    ladders,
  });
  try {
    validateNativeNav(navMesh, walkingComponents, ladders);
    // Fail the bake, not individual links, if the real motor or either final
    // Detour walking attachment cannot execute. No shaft-top endpoint guesses.
    for (const [ref, { descriptor: d, lowerRef }] of nav.ladderLinks) {
      for (const direction of ['up', 'down'] as const) {
        const entry = d.points[direction === 'up' ? 0 : 3];
        const c = new CharacterController(phys.staticWorld, {
          ...NAV_PROFILE,
          position: entry,
          stepHeight: INFANTRY.stepHeight,
          slopeLimit: INFANTRY.slopeRadians,
        });
        const motor = new LadderMotor(c, d, direction);
        while (motor.status === 'active') motor.advance(LADDER.step);
        if (motor.status !== 'complete')
          throw new Error(`[nav bake] ladder ${d.id}/${direction}: ${motor.failure}`);
      }
      const native = navMesh.getOffMeshConnectionPolyEndPoints(lowerRef, ref);
      if (!native.success) throw new Error('[nav bake] missing final ladder endpoints');
      for (const [i, p] of [native.start, native.end].entries()) {
        const a = new THREE.Vector3().copy(p),
          b = new THREE.Vector3().copy(d.points[i ? 3 : 0]);
        const c = new CharacterController(phys.staticWorld, {
          ...NAV_PROFILE,
          position: p,
          stepHeight: INFANTRY.stepHeight,
        });
        // The native surface floats above the real floor; the runtime accepts this much.
        c.move(0, -INFANTRY.arrivalHeight, 0);
        if (!c.grounded || !nav.canStand(a) || !nav.canAttach(a, b) || !nav.canAttach(b, a))
          throw new Error(`[nav bake] ladder ${d.id} final attachment ${i}`);
      }
    }
    const metadata = {
      ...provenance,
      ladders,
      bounds: { min: bounds.min.toArray(), max: bounds.max.toArray() },
      config: NAV_CONFIG,
    };
    const buffer = packNav(metadata, exportNavMesh(navMesh), componentRecords);
    return {
      buffer,
      polygons: nav.components.size,
      components: new Set(nav.components.values()).size,
    };
  } finally {
    nav.dispose();
  }
}
