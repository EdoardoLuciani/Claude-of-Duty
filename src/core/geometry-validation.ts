import type { BufferGeometry } from 'three';

/** Establish triangle/vertex bounds once, before geometry kernels follow indices. */
export function validateTriangleGeometry(geometry: BufferGeometry, label: string): void {
  if (!geometry.hasAttribute('position')) throw new Error(`${label}: geometry has no position`);
  const vertices = geometry.getAttribute('position').count;
  const index = geometry.getIndex();
  if ((index ? index.count : vertices) % 3 !== 0)
    throw new Error(`${label}: geometry must contain complete triangles`);
  if (!index) return;
  for (let i = 0; i < index.count; i++) {
    const vertex = index.getX(i);
    if (vertex >= vertices)
      throw new Error(`${label}: vertex index ${vertex} at ${i} is outside the position attribute`);
  }
}
