import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';

import type { StaticWorld } from '../../src/physics/bvh.ts';
import type { Atlas } from './transfer-atlas.ts';

type Geometry = Pick<
  StaticWorld,
  | 'triCount'
  | 'nodeCount'
  | 'pos'
  | 'nrm'
  | 'object'
  | 'mask'
  | 'surface'
  | 'nodeBounds'
  | 'nodeMeta'
  | 'triIndex'
>;
export function shareGeometry(w: StaticWorld): Geometry {
  function copy(v: ArrayBufferView): SharedArrayBuffer {
    const out = new SharedArrayBuffer(v.byteLength);
    new Uint8Array(out).set(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
    return out;
  }
  return {
    triCount: w.triCount,
    nodeCount: w.nodeCount,
    pos: new Float32Array(copy(w.pos)),
    nrm: new Float32Array(copy(w.nrm)),
    object: new Int32Array(copy(w.object)),
    mask: new Uint16Array(copy(w.mask)),
    surface: new Uint8Array(copy(w.surface)),
    triIndex: new Uint32Array(copy(w.triIndex)),
    nodeBounds: new Float32Array(copy(w.nodeBounds.subarray(0, w.nodeCount * 6))),
    nodeMeta: new Int32Array(copy(w.nodeMeta.subarray(0, w.nodeCount * 2))),
  };
}
export interface Receivers {
  frames: Float32Array;
  curves: Float32Array;
  sky: Uint8Array;
}
export interface Job {
  geometry: Geometry;
  atlas: Atlas;
  receivers?: Receivers;
}
export async function runJobs(job: Job): Promise<void> {
  const workers: Worker[] = [],
    counter = new Int32Array(new SharedArrayBuffer(4));
  try {
    await Promise.all(
      Array.from(
        { length: Math.min(24, availableParallelism()) },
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
