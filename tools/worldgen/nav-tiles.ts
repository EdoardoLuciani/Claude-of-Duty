import { Worker } from 'node:worker_threads';

import {
  Detour,
  init,
  NavMesh,
  NavMeshParams,
  type OffMeshConnectionParams,
  statusFailed,
  statusToReadableString,
  UnsignedCharArray,
  type Vector3Tuple,
} from '@recast-navigation/core';
import {
  buildTiledNavMeshRcConfig,
  getBoundingBox,
  tiledNavMeshGeneratorConfigDefaults,
} from '@recast-navigation/generators';

import { NAV_CONFIG } from '../lib/nav-format.ts';
import { share, sharedFloat32, sharedInt32 } from './transfer-shared.ts';

// Ready before any bake starts, so workers spawn at once instead of when the caller next idles.
await init();

// A few dense tiles bound the bake, so more workers only add CPU time.
const MAX_WORKERS = 12;
export const TILED_CONFIG = { ...tiledNavMeshGeneratorConfigDefaults, ...NAV_CONFIG };

export interface NavTileJob {
  /** Unindexed triangle corners. */
  positions: Float32Array;
  bounds: [min: Vector3Tuple, max: Vector3Tuple];
  offMeshConnections: OffMeshConnectionParams[];
  /** Tile indices in the order to build them. */
  order: Uint32Array;
  /** Next entry of `order` to build, shared by every worker. */
  counter: Int32Array;
}
export interface NavTile {
  index: number;
  data: Uint8Array;
}

/** Recast's generateTiledNavMesh, with its independent tiles built by workers. */
export async function buildTiledNavMesh(
  corners: Float32Array,
  offMeshConnections: OffMeshConnectionParams[]
): Promise<NavMesh> {
  const { bbMin, bbMax } = getBoundingBox(
    corners,
    Uint32Array.from({ length: corners.length / 3 }, (_, i): number => i)
  );
  const bounds: NavTileJob['bounds'] = [bbMin, bbMax];
  const { tileWidth, tileHeight, tcs, orig, maxTiles, maxPolysPerTile } = buildTiledNavMeshRcConfig(
    { recastConfig: TILED_CONFIG, navMeshBounds: bounds }
  );
  // Start the densest tiles first, or the slowest one would finish long after the rest.
  const density = new Uint32Array(tileWidth * tileHeight);
  for (let i = 0; i < corners.length; i += 9) {
    const x = Math.min(tileWidth - 1, Math.floor((corners[i] - bbMin[0]) / tcs)),
      y = Math.min(tileHeight - 1, Math.floor((corners[i + 2] - bbMin[2]) / tcs));
    density[y * tileWidth + x]++;
  }
  const tiles = await buildTiles({
    positions: share(sharedFloat32, corners),
    bounds,
    offMeshConnections,
    order: Uint32Array.from(density.keys()).sort((a, b): number => density[b] - density[a]),
    counter: sharedInt32(1),
  });

  const navMesh = new NavMesh();
  const params = NavMeshParams.create({
    orig,
    tileWidth: tcs,
    tileHeight: tcs,
    maxTiles,
    maxPolys: maxPolysPerTile,
  });
  if (!navMesh.initTiled(params)) throw new Error('[nav bake] could not init the tiled mesh');
  // Insertion order decides tile refs and links, so it must not depend on worker timing.
  tiles.forEach((data, index): void => {
    const native = new UnsignedCharArray();
    native.copy(data);
    const { status } = navMesh.addTile(native, Detour.DT_TILE_FREE_DATA, 0);
    if (statusFailed(status))
      throw new Error(`[nav bake] tile ${index}: ${statusToReadableString(status)}`);
  });
  return navMesh;
}

/** Built tiles by index, with holes where there is no walkable ground. */
async function buildTiles(job: NavTileJob): Promise<Uint8Array[]> {
  const workers: Worker[] = [],
    tiles: Uint8Array[] = [];
  try {
    await Promise.all(
      Array.from(
        { length: Math.min(job.order.length, navigator.hardwareConcurrency, MAX_WORKERS) },
        (): Promise<void> =>
          new Promise<void>((ok, fail): void => {
            const worker = new Worker(new URL('./nav-worker.ts', import.meta.url));
            workers.push(worker);
            worker.on('message', ({ index, data }: NavTile): void => void (tiles[index] = data));
            worker.once('error', fail);
            worker.once('exit', (code: number): void =>
              code ? fail(new Error(`nav worker exit ${code}`)) : ok()
            );
            worker.postMessage(job);
          })
      )
    );
    return tiles;
  } finally {
    await Promise.all(workers.map((worker): Promise<number> => worker.terminate()));
  }
}
