import { Worker } from 'node:worker_threads';

import type { StaticWorld } from '../../src/physics/bvh.ts';
import { querySnapshot, type QuerySnapshot } from '../../src/physics/query-snapshot.ts';
import type { Atlas, AtlasLayout, Footprints } from './transfer-atlas.ts';
import type { EmitterCurves } from './transfer-curves.ts';
import type { IncidentCache } from './transfer-incident.ts';
import type { RayTree } from './transfer-ray-tree.ts';
import { shared } from './transfer-shared.ts';

export async function shareGeometry(w: StaticWorld): Promise<QuerySnapshot> {
  const result = await querySnapshot(w);
  if (!result) throw new Error('collision changed during transfer bake');
  const { snapshot } = result;
  for (const [key, value] of Object.entries(snapshot)) {
    if (!ArrayBuffer.isView(value)) continue;
    const buffer = new SharedArrayBuffer(value.byteLength);
    new Uint8Array(buffer).set(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
    const shared: unknown = Reflect.construct(value.constructor, [buffer]);
    Object.assign(snapshot, { [key]: shared });
  }
  return snapshot;
}
export interface Receivers {
  frames: Float32Array;
  curves: Float32Array;
  sky: Uint8Array;
  scatter: Uint8Array;
}
export type Job =
  | { kind: 'footprints'; geometry: QuerySnapshot; atlas: AtlasLayout; samples: Footprints }
  | {
      kind: 'sun';
      geometry: QuerySnapshot;
      atlas: Atlas;
      samples: Footprints;
      directions: Float32Array;
    }
  | {
      kind: 'gather';
      tree: RayTree;
      normals: Float32Array;
      reflectance: Float32Array;
      atlas: AtlasLayout;
      palette: EmitterCurves;
      receivers: Receivers;
      cache: IncidentCache;
      final: boolean;
    };
export async function runJobs(job: Job): Promise<void> {
  const workers: Worker[] = [],
    counter = shared(Int32Array, 1);
  try {
    await Promise.all(
      Array.from(
        { length: navigator.hardwareConcurrency },
        (): Promise<void> =>
          new Promise<void>((ok, fail): void => {
            const worker = new Worker(new URL('./transfer-worker.ts', import.meta.url));
            worker.postMessage({ ...job, counter });
            workers.push(worker);
            worker.once('error', fail);
            worker.once('exit', (code: number): void =>
              code ? fail(new Error(`transfer worker exit ${code}`)) : ok()
            );
          })
      )
    );
  } finally {
    await Promise.all(workers.map((w): Promise<number> => w.terminate()));
  }
}
