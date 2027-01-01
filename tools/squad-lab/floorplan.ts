/** The map's walls seen from above, for the replay page. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

import type { SquadMap } from '../../src/ai/squad-map.ts';
import { isMesh } from '../../src/core/three-guards.ts';

/** Heights the walls are cut at, one per storey. */
const SLICES = [1.3, 4.7, 7.8];
/** Shorter cuts are not worth a line. */
const SHORT = 0.12;

interface Floorplan {
  area: { x0: number; x1: number; z0: number; z1: number };
  /** Lines from x, z to x, z, by slice. */
  plan: number[][][];
}

export async function floorplan({ pos, n }: SquadMap): Promise<Floorplan> {
  const area = { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity };
  for (let p = 0; p < n; p++) {
    area.x0 = Math.min(area.x0, pos[p * 3] - 2);
    area.x1 = Math.max(area.x1, pos[p * 3] + 2);
    area.z0 = Math.min(area.z0, pos[p * 3 + 2] - 2);
    area.z1 = Math.max(area.z1, pos[p * 3 + 2] + 2);
  }
  const world = join(import.meta.dir, '../../public/models/world');
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- tools/validate-world-assets.ts validates it
  const { assets } = JSON.parse(readFileSync(join(world, 'level.json'), 'utf8')) as {
    assets: { collision: string };
  };
  const file = gunzipSync(readFileSync(join(world, assets.collision)));
  const { scene } = await new GLTFLoader().parseAsync(new Uint8Array(file).buffer, '');
  scene.updateMatrixWorld(true);

  const plan = SLICES.map((): number[][] => []),
    corners = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  scene.traverse((o): void => {
    if (!isMesh(o)) return;
    const { geometry } = o,
      position = geometry.getAttribute('position'),
      count = geometry.index?.count ?? position.count;
    for (let i = 0; i < count; i += 3) {
      for (const [k, corner] of corners.entries())
        corner
          .fromBufferAttribute(position, geometry.index?.getX(i + k) ?? i + k)
          .applyMatrix4(o.matrixWorld);
      for (const [s, y] of SLICES.entries()) {
        const cut: number[] = [];
        for (const [k, p] of corners.entries()) {
          const q = corners[(k + 1) % 3];
          if (p.y < y === q.y < y) continue;
          const t = (y - p.y) / (q.y - p.y);
          cut.push(p.x + (q.x - p.x) * t, p.z + (q.z - p.z) * t);
        }
        if (cut.length !== 4 || Math.hypot(cut[0] - cut[2], cut[1] - cut[3]) < SHORT) continue;
        const x = (cut[0] + cut[2]) / 2,
          z = (cut[1] + cut[3]) / 2;
        if (x > area.x0 && x < area.x1 && z > area.z0 && z < area.z1)
          plan[s].push(cut.map((v): number => +v.toFixed(2)));
      }
    }
  });
  return { area, plan };
}
