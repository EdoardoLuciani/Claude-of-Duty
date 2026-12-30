import { parentPort } from 'node:worker_threads';

import {
  RecastChunkyTriMesh,
  TrianglesArray,
  type Vector3Tuple,
  VerticesArray,
} from '@recast-navigation/core';
import { buildTiledNavMeshRcConfig, generateTileNavMeshData } from '@recast-navigation/generators';

import { type NavTile, type NavTileJob, TILED_CONFIG } from './nav-tiles.ts';

const port = parentPort;
if (!port) throw new Error('nav worker needs a parent');
port.once(
  'message',
  ({ positions, bounds, offMeshConnections, order, counter }: NavTileJob): void => {
    const [min, max] = bounds,
      { config, tileWidth, tcs } = buildTiledNavMeshRcConfig({
        recastConfig: TILED_CONFIG,
        navMeshBounds: bounds,
      }),
      vertices = new VerticesArray(),
      triangles = new TrianglesArray(),
      chunks = new RecastChunkyTriMesh();
    vertices.copy(positions);
    triangles.copy(Int32Array.from({ length: positions.length / 3 }, (_, i): number => i));
    if (
      !chunks.init(vertices, triangles, triangles.size / 3, TILED_CONFIG.chunkyTriMeshTrisPerChunk)
    )
      throw new Error('could not chunk the collision triangles');
    const corner = (x: number, height: number, y: number): Vector3Tuple => [
      min[0] + x * tcs,
      height,
      min[2] + y * tcs,
    ];
    for (
      let next = Atomics.add(counter, 0, 1);
      next < order.length;
      next = Atomics.add(counter, 0, 1)
    ) {
      const index = order[next],
        x = index % tileWidth,
        y = Math.floor(index / tileWidth);
      const tile = generateTileNavMeshData(
        vertices,
        triangles,
        config,
        chunks,
        { x, y, bmin: corner(x, min[1], y), bmax: corner(x + 1, max[1], y + 1) },
        { offMeshConnections }
      );
      // Recast also reports a tile without walkable ground as a failure.
      if (!tile.success || !tile.data) continue;
      const data = new Uint8Array(tile.data.getHeapView());
      tile.data.destroy();
      port.postMessage({ index, data } satisfies NavTile, [data.buffer]);
    }
  }
);
