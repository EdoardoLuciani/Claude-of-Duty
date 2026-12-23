import * as THREE from 'three';

/** Wide enough to keep draws low, small enough that most of the level still culls. */
const CELL_METRES = 48;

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
  let vertices = 0;
  let corners = 0;
  for (const { mesh } of placements) {
    vertices += mesh.geometry.getAttribute('position').count;
    corners += mesh.geometry.getIndex()!.count;
  }
  const positions = new Float32Array(vertices * 3);
  const normals = new Int16Array(vertices * 4);
  const uvs = new Float32Array(vertices * 2);
  // Every prop of a tiling material carries wear masks, or none does.
  const masks = source.geometry.hasAttribute('color') ? new Float32Array(vertices * 3) : null;
  const indices = new Uint32Array(corners);
  const matrix = new THREE.Matrix4();
  const normalMatrix = new THREE.Matrix3();
  const v = new THREE.Vector3();
  let base = 0;
  let corner = 0;
  for (const { mesh, instance } of placements) {
    const { position, normal, uv, color } = mesh.geometry.attributes;
    mesh.getMatrixAt(instance, matrix);
    normalMatrix.getNormalMatrix(matrix);
    for (let i = 0; i < position.count; i++) {
      v.fromBufferAttribute(position, i).applyMatrix4(matrix);
      v.toArray(positions, (base + i) * 3);
      v.fromBufferAttribute(normal, i).applyMatrix3(normalMatrix).normalize().multiplyScalar(32767);
      v.toArray(normals, (base + i) * 4);
    }
    uvs.set(uv.array, base * 2);
    masks?.set(color.array, base * 3);
    const index = mesh.geometry.getIndex()!.array;
    for (const vertex of index) indices[corner++] = vertex + base;
    base += position.count;
  }
  const geometry = new THREE.BufferGeometry()
    .setAttribute('position', new THREE.BufferAttribute(positions, 3))
    .setAttribute('normal', new THREE.BufferAttribute(normals, 4, true))
    .setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
    .setIndex(new THREE.BufferAttribute(indices, 1));
  if (masks) geometry.setAttribute('color', new THREE.BufferAttribute(masks, 3));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  const merged = new THREE.Mesh(geometry, source.material);
  merged.name = `props_${source.userData.palette}`;
  merged.userData = { ...source.userData };
  return merged;
}
