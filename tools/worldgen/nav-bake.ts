import {
  Detour,
  exportNavMesh,
  type NavMesh,
  type OffMeshConnectionParams,
} from '@recast-navigation/core';
import { generateTiledNavMesh } from '@recast-navigation/generators';
import * as THREE from 'three';

import { INFANTRY } from '../../src/ai/capabilities.ts';
import { LADDER, LadderMotor } from '../../src/ai/ladder.ts';
import { type BakedCoverPoint, NAV_LADDER_FLAG, NAV_PROFILE } from '../../src/ai/nav-format.ts';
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
  coverCount: number;
  components: number;
}

// Sample walkable boundaries on EVERY floor. No top-down single-height grid.
// Runtime scoring/claims remain in CoverMap; these are static physical probes.
function bakeCover(nav: SurfaceNav, phys: PhysicsSystem): BakedCoverPoint[] {
  const points: BakedCoverPoint[] = [],
    seen = new Set<string>(),
    p = new THREE.Vector3(),
    out = new THREE.Vector3();
  const directions = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [1, 1],
    [1, -1],
    [-1, 1],
    [-1, -1],
  ];
  for (let i = 0; i < nav.mesh.getMaxTiles(); i++) {
    const tile = nav.mesh.getTile(i),
      h = tile.header();
    if (!h) continue;
    for (let j = 0; j < h.polyCount(); j++) {
      const poly = tile.polys(j);
      if (poly.getType() !== 0) continue;
      const connected = new Set<number>();
      for (let k = poly.firstLink(); k !== Detour.DT_NULL_LINK; k = tile.links(k).next())
        if (tile.links(k).ref()) connected.add(tile.links(k).edge());
      for (let edge = 0; edge < poly.vertCount(); edge++) {
        if (connected.has(edge)) continue;
        const a = poly.verts(edge) * 3,
          b = poly.verts((edge + 1) % poly.vertCount()) * 3;
        const ax = tile.verts(a),
          ay = tile.verts(a + 1),
          az = tile.verts(a + 2);
        const bx = tile.verts(b),
          by = tile.verts(b + 1),
          bz = tile.verts(b + 2);
        const samples = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 0.8));
        for (let s = 0; s < samples; s++) {
          const t = (s + 0.5) / samples;
          p.set(ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t);
          const ref = nav.sampleGround(p.x, p.z, p.y, out);
          if (!ref) continue;
          const key = `${Math.round(out.x / 0.8)},${Math.round(out.y / 0.4)},${Math.round(out.z / 0.8)},${nav.walkingComponents.get(ref)}`;
          if (seen.has(key)) continue;
          seen.add(key);
          for (const [x, z] of directions) {
            const len = Math.hypot(x, z),
              dx = x / len,
              dz = z / len;
            const low = phys.raycastCoords(
              out.x,
              out.y + 0.55,
              out.z,
              dx,
              0,
              dz,
              1.3,
              phys.MASK.WORLD
            );
            if (!low.hit) continue;
            const distance = low.distance;
            const high = phys.raycastAnyCoords(
              out.x,
              out.y + 1.32,
              out.z,
              dx,
              0,
              dz,
              1.3,
              phys.MASK.WORLD
            );
            points.push({
              x: out.x,
              y: out.y,
              z: out.z,
              dx,
              dz,
              dist: distance,
              high,
              surface: ref,
              claimed: -1,
            });
            break;
          }
        }
      }
    }
  }
  return points;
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

// Bake from the cooked collision BVH; controller-backed smoke fixtures use the same profile.
export async function bakePhysicsNav(
  phys: PhysicsSystem,
  bounds: THREE.Box3,
  provenance: { sourceHash?: string; collisionAsset?: string } = {},
  volumes: WorldLadder[] = []
): Promise<NavBakeResult> {
  const positions = phys.staticWorld.pos.subarray(0, phys.triangleCount * 9);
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
    const points = bakeCover(nav, phys);
    const metadata = {
      ...provenance,
      ladders,
      bounds: { min: bounds.min.toArray(), max: bounds.max.toArray() },
      config: NAV_CONFIG,
    };
    const buffer = packNav(metadata, exportNavMesh(navMesh), componentRecords, points);
    return {
      buffer,
      polygons: nav.components.size,
      coverCount: points.length,
      components: new Set(nav.components.values()).size,
    };
  } finally {
    nav.dispose();
  }
}
