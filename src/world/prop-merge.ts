import * as THREE from 'three';
import { deinterleaveGeometry, mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/** Wide enough to keep draws low, small enough that most of the level still culls. */
export const CELL_METRES = 48;

interface Placement {
  mesh: THREE.InstancedMesh;
  instance: number;
}

/**
 * The level ships props instanced and draws them as one plain mesh per material and map cell:
 * most props share the atlas, so a cell of dozens of kinds costs one draw and still culls.
 */
export function mergeProps(props: readonly THREE.InstancedMesh[]): THREE.Mesh[] {
  const cells = new Map<string, Placement[]>();
  for (const mesh of props) {
    deinterleaveGeometry(mesh.geometry); // glTF pads packed attributes to four bytes
    const { array } = mesh.instanceMatrix;
    const { palette, castShadow, owLodDist } = mesh.userData;
    for (let instance = 0; instance < mesh.count; instance++) {
      const x = Math.floor(array[instance * 16 + 12] / CELL_METRES);
      const z = Math.floor(array[instance * 16 + 14] / CELL_METRES);
      const key = `${palette},${castShadow},${owLodDist},${x},${z}`;
      cells.getOrInsertComputed(key, (): Placement[] => []).push({ mesh, instance });
    }
  }
  return Array.from(cells.values(), mergeCell);
}

function mergeCell(placements: readonly Placement[]): THREE.Mesh {
  const [{ mesh: source }] = placements;
  const matrix = new THREE.Matrix4();
  const geometry = mergeGeometries(
    placements.map(({ mesh, instance }): THREE.BufferGeometry => {
      mesh.getMatrixAt(instance, matrix);
      return mesh.geometry.clone().applyMatrix4(matrix);
    })
  );
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  const merged = new THREE.Mesh(geometry, source.material);
  merged.name = `props_${source.userData.palette}`;
  merged.userData = { ...source.userData };
  return merged;
}
