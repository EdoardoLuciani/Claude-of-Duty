// Physical navigation regression fixtures. Nothing in src/ imports this directory.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

import type { BakedManifest } from '#worldgen/metadata';

import type { LadderDescriptor } from '../../../src/ai/ladder.ts';
import { PhysicsSystem } from '../../../src/physics/index.ts';
import { parseSurfaceName } from '../../../src/physics/surfaces.ts';
import { readWorldManifest } from '../../../tools/lib/model-metadata-parse.ts';
import { checkedLadderDescriptors } from '../../../tools/lib/nav-format.ts';
import { boxMesh } from '../static-world.ts';

export interface NavigationCase {
  name: string;
  from: THREE.Vector3;
  to: THREE.Vector3;
}
export interface MapFixture {
  physics: PhysicsSystem;
  meta: BakedManifest;
  surfaceRaw: Uint8Array;
  /** Authored ladders the nav bake is bound to. */
  ladders: readonly LadderDescriptor[];
}
export const vec = (p: readonly number[]): THREE.Vector3 => new THREE.Vector3(...p);
export function physicsFor(scene: THREE.Object3D): PhysicsSystem {
  const physics = new PhysicsSystem();
  scene.updateMatrixWorld(true);
  scene.traverse((o): void => {
    if (!(o instanceof THREE.Mesh)) return;
    const surface: unknown = o.userData.surface ?? 'concrete';
    physics.addStatic(o, parseSurfaceName(surface));
  });
  physics.rebuildStatic();
  return physics;
}
export async function loadMap(): Promise<MapFixture> {
  const dir = new URL('../../../public/models/world/', import.meta.url);
  const meta = readWorldManifest(new URL('level.json', dir));
  const bytes = gunzipSync(readFileSync(new URL(meta.assets.collision, dir)));
  const gltf = await new GLTFLoader().parseAsync(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    ''
  );
  const physics = physicsFor(gltf.scene);
  if (!meta.assets.nav) throw new Error('missing navigation asset for AI fixture');
  const surfaceRaw = gunzipSync(readFileSync(new URL(meta.assets.nav, dir)));
  const ladders = checkedLadderDescriptors(meta.volumes ?? []);
  return { physics, meta, surfaceRaw, ladders };
}
/** Both ways over a building's interior stair flights. Short landing offsets
 * avoid placing an endpoint inside a back wall/partition. */
export function stairCases({ meta }: MapFixture, id: string): NavigationCase[] {
  const building = meta.buildings?.find((b): boolean => b.spec.id === id);
  if (!building) throw new Error(`missing map building: ${id}`);
  const { spec: s, floorY, roofY } = building;
  const transform = new THREE.Matrix4().fromArray(meta.transform);
  const w = s.w - 0.68,
    d = s.d - 0.68; // inside the 0.34 m walls
  return (s.stairFlights ?? []).flatMap((fl): NavigationCase[] => {
    const base = floorY[fl.floor] + (fl.floor === 0 ? (s.interiorFloors ? 0.16 : 0.42) : 0);
    const top = floorY[fl.floor + 1] ?? roofY;
    const run = Math.max(6, Math.round((top - base) / 0.19)) * 0.275;
    const x = s.x - w / 2 + fl.x * w,
      z = s.z - d / 2 + fl.z * d;
    const from = vec([x, base + 0.008, z - 0.3]).applyMatrix4(transform);
    const to = vec([x, top + 0.008, z + run + 0.35]).applyMatrix4(transform);
    return [
      { name: `${id}/flight-${fl.floor}/up`, from, to },
      { name: `${id}/flight-${fl.floor}/down`, from: to, to: from },
    ];
  });
}
export function synthetic(): { physics: PhysicsSystem; bounds: THREE.Box3 } {
  const scene = new THREE.Scene();
  // Ground and a roof/upper floor sharing X/Z, deliberately disconnected.
  scene.add(boxMesh(0, -0.2, 0, 18, 0.4, 12));
  scene.add(boxMesh(-4, 3, 0, 6, 0.3, 8));
  scene.add(boxMesh(-4, 0.45, 3, 1.2, 0.9, 1.2)); // isolated prop top
  // Stair flight with real treads and a top platform, separate from the roof.
  for (let i = 0; i < 16; i++)
    scene.add(boxMesh(4, ((i + 1) * 0.19) / 2, -3 + i * 0.275, 1.2, (i + 1) * 0.19, 0.275));
  scene.add(boxMesh(4, 2.94, 2.25, 3, 0.2, 2));
  // Right-angle route around a wall; a crouch-only tunnel on another island.
  scene.add(boxMesh(0, 1.5, 1.5, 0.3, 3, 5));
  scene.add(boxMesh(15, -0.2, 0, 8, 0.4, 6));
  scene.add(boxMesh(15, 1.5, 0, 2, 0.3, 6));
  const bounds = new THREE.Box3(vec([-10, -1, -7]), vec([20, 7, 7]));
  return { physics: physicsFor(scene), bounds };
}
