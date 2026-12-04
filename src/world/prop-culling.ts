import { Box3, Matrix4 } from 'three';
import type { InstancedMesh } from 'three';

const CELL_METRES = 8;

/** For immutable world props only, after their world matrices are current. */
export function installPropCulling(mesh: InstancedMesh): void {
  // A batch's sphere can span a street even when none of its props are in view.
  // Group by origin, but bound the *whole* prop, including any overhang.
  const cells = new Map<string, Box3>();
  const matrix = new Matrix4(),
    box = new Box3();
  if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
  const bounds = mesh.geometry.boundingBox!;
  for (let i = 0; i < mesh.count; i++) {
    mesh.getMatrixAt(i, matrix);
    matrix.premultiply(mesh.matrixWorld);
    box.copy(bounds).applyMatrix4(matrix);
    const key = `${Math.floor(matrix.elements[12] / CELL_METRES)},${Math.floor(matrix.elements[14] / CELL_METRES)}`;
    const cell = cells.get(key);
    if (cell) cell.union(box);
    else cells.set(key, box.clone());
  }
  const occupied = [...cells.values()];
  mesh.intersectsFrustum = (frustum): boolean => {
    for (const cell of occupied) if (frustum.intersectsBox(cell)) return true;
    return false;
  };
}
