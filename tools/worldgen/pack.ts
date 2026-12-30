import { MeshoptSimplifier } from 'meshoptimizer/simplifier';
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

import { isInstancedMesh, isMesh } from '../../src/core/three-guards.ts';
import { solidIds } from '../../src/physics/solids.ts';
import type { SurfaceName } from '../../src/physics/surfaces.ts';

/** What a collision mesh is made of, as its `userData` tells the physics. */
export interface Impact {
  surface: SurfaceName;
  ballisticSurface: SurfaceName;
  sheetThickness: number;
}
interface StaticGroup {
  impact: Impact;
  parts: THREE.BufferGeometry[];
  solidCount: number;
}
await MeshoptSimplifier.ready;

const INSTANCE_COLLISION_RATIO = 0.12;
const STATIC_COLLISION_RATIO = 0.22;
const STATIC_FABRIC_COLLISION_RATIO = 0.02;
const MIN_SIMPLIFY_TRIANGLES = 24;
const MIN_COLLISION_TRIANGLES = 4;
const WELD_TOLERANCE = 1e-4;
// Collision is authored in metres. A relative limit of 1 let simplification
// bridge multi-metre shop openings and delete disconnected interior shells once
// meshes were merged across the city. Five centimetres stays well below the
// 32 cm character radius while bounding topology drift independently of map size.
const STATIC_ERROR_METRES = 0.05;
// Props have openings and legs a few centimetres across that bullets must respect.
const INSTANCE_ERROR_METRES = 0.015;

function triangleCount(geometry: THREE.BufferGeometry): number {
  return geometry.index!.count / 3;
}

/** The triangles `indices` draws from `source`, with only the vertices they use. */
export function compact(source: THREE.BufferGeometry, indices: Uint32Array): THREE.BufferGeometry {
  const [remap, count] = MeshoptSimplifier.compactMesh(indices);
  const part = new THREE.BufferGeometry();
  for (const [name, { array, itemSize, normalized }] of Object.entries(source.attributes)) {
    const out = array.slice(0, count * itemSize);
    for (const [from, to] of remap.entries())
      if (to < count)
        for (let k = 0; k < itemSize; k++) out[to * itemSize + k] = array[from * itemSize + k];
    part.setAttribute(name, new THREE.BufferAttribute(out, itemSize, normalized));
  }
  return part.setIndex(
    new THREE.BufferAttribute(count <= 65535 ? Uint16Array.from(indices) : indices, 1)
  );
}

function simplifyGeometry(
  source: THREE.BufferGeometry,
  ratio: number,
  error: number
): THREE.BufferGeometry {
  const geometry = source.clone();
  for (const name of Object.keys(geometry.attributes)) {
    if (name !== 'position' && name !== '_solid') geometry.deleteAttribute(name);
  }
  const welded = mergeVertices(geometry, WELD_TOLERANCE);

  const position = welded.getAttribute('position');
  const index = welded.getIndex()!.array;
  const sourceTris = index.length / 3;
  if (sourceTris <= MIN_SIMPLIFY_TRIANGLES) return welded;

  const indices = index instanceof Uint32Array ? index : Uint32Array.from(index);
  const targetTris = Math.max(MIN_COLLISION_TRIANGLES, Math.round(sourceTris * ratio));
  if (!(position.array instanceof Float32Array))
    throw new TypeError('collision positions must be float32');
  const [simplified] = MeshoptSimplifier.simplify(
    indices,
    position.array,
    position.itemSize,
    targetTris * 3,
    error,
    ['ErrorAbsolute']
  );
  return compact(welded, simplified);
}

/** Cook the assembler's solid meshes, each carrying an `Impact` as userData. */
export function buildCollision(source: THREE.Object3D): {
  scene: THREE.Scene;
  collideTris: number;
} {
  source.updateWorldMatrix(true, true);

  const scene = new THREE.Scene();
  const root = new THREE.Group();
  root.name = 'world_collision';
  scene.add(root);
  const material = new THREE.MeshBasicMaterial({ name: 'collision', visible: false });
  const staticGroups = new Map<string, StaticGroup>();
  const instanceMeshes: THREE.InstancedMesh[] = [];
  const local = new THREE.Matrix4();
  let collideTris = 0;

  source.traverse((object): void => {
    if (!isMesh(object)) return;
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the assembler wrote it.
    const impact = object.userData as unknown as Impact;
    if (impact.surface === 'foliage') return;
    if (isInstancedMesh(object)) {
      const geometry = simplifyGeometry(
        object.geometry,
        INSTANCE_COLLISION_RATIO,
        INSTANCE_ERROR_METRES
      );
      if (!geometry.hasAttribute('_solid'))
        geometry.setAttribute(
          '_solid',
          new THREE.Float32BufferAttribute(solidIds(geometry).ids, 1)
        );
      const mesh = new THREE.InstancedMesh(geometry, material, object.count);
      mesh.name = `collide_${object.name}`;
      Object.assign(mesh.userData, impact);
      for (let i = 0; i < object.count; i++) {
        object.getMatrixAt(i, local);
        mesh.setMatrixAt(i, local.premultiply(object.matrixWorld));
      }
      instanceMeshes.push(mesh);
      collideTris += triangleCount(geometry) * object.count;
    } else {
      const ratio =
        impact.surface === 'fabric' ? STATIC_FABRIC_COLLISION_RATIO : STATIC_COLLISION_RATIO;
      const part = simplifyGeometry(object.geometry, ratio, STATIC_ERROR_METRES).applyMatrix4(
        object.matrixWorld
      );
      const group = staticGroups.getOrInsertComputed(
        `${impact.surface}|${impact.ballisticSurface}|${impact.sheetThickness}`,
        (): StaticGroup => ({ impact, parts: [], solidCount: 0 })
      );
      const ids = part.getAttribute('_solid');
      let count = 0;
      for (let i = 0; i < ids.count; i++) {
        const id = ids.getX(i);
        count = Math.max(count, id + 1);
        ids.setX(i, id + group.solidCount);
      }
      group.solidCount += count;
      group.parts.push(part);
    }
  });

  for (const { impact, parts } of staticGroups.values()) {
    const geometry = parts.length === 1 ? parts[0] : mergeGeometries(parts, false);
    if (!geometry) throw new Error(`[world] could not merge collision surface ${impact.surface}`);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `collide_${impact.surface}`;
    Object.assign(mesh.userData, impact);
    root.add(mesh);
    collideTris += triangleCount(geometry);
  }

  for (const mesh of instanceMeshes) root.add(mesh);
  return { scene, collideTris };
}
