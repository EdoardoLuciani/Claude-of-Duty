import { Worker } from 'node:worker_threads';

import { sharedInt32 } from './transfer-shared.ts';
import type { Gather, Lattice, Scene } from './transfer-trace.ts';

export type Job = { scene: Scene; count: number } & (
  { kind: 'view' | 'classify'; work: Lattice } | { kind: 'gather'; work: Gather }
);
/** Share the items of a job out between one worker per core. */
export async function runJobs(job: Job): Promise<void> {
  const workers: Worker[] = [],
    // Two item counters, then how many times a worker has finished a pass.
    counters = sharedInt32(3),
    count = navigator.hardwareConcurrency;
  try {
    await Promise.all(
      Array.from(
        { length: count },
        (): Promise<void> =>
          new Promise<void>((ok, fail): void => {
            const worker = new Worker(new URL('./transfer-worker.ts', import.meta.url));
            worker.postMessage({ ...job, counters, workers: count });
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
