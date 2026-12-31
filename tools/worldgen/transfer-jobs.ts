import { once } from 'node:events';
import { Worker } from 'node:worker_threads';

import { sharedInt32 } from './transfer-shared.ts';
import type { Gather, Lattice, Scene } from './transfer-trace.ts';

const MAX_PASSES = 8;

/** What each worker is sent first. A `Gather` follows. */
export interface LatticeJob {
  tid: number;
  threads: number;
  scene: Scene;
  lattice: Lattice;
  /** The next item of each shared-out pass. */
  cursors: Int32Array;
  /** How many times a worker has finished a pass. */
  finished: Int32Array;
}

/** One worker per core, kept from the lattice to the gather. */
export class TransferPool {
  private readonly workers: Worker[];
  private readonly failed: Promise<never>;

  constructor() {
    this.workers = Array.from(
      { length: navigator.hardwareConcurrency },
      (): Worker => new Worker(new URL('./transfer-worker.ts', import.meta.url))
    );
    this.failed = new Promise<never>((_, reject): void => {
      for (const worker of this.workers) {
        worker.once('error', reject);
        worker.once('exit', (code: number): void => {
          if (code) reject(new Error(`transfer worker exit ${code}`));
        });
      }
    });
    this.failed.catch((): void => {}); // Whichever run is waiting, or comes next, reports it.
  }

  runLattice(scene: Scene, lattice: Lattice): Promise<void> {
    const threads = this.workers.length,
      cursors = sharedInt32(MAX_PASSES),
      finished = sharedInt32(1);
    return this.run((tid): LatticeJob => ({ tid, threads, scene, lattice, cursors, finished }));
  }

  runGather(gather: Gather): Promise<void> {
    return this.run((): Gather => gather);
  }

  /** The first worker answers for all of them. A failure ends the pool. */
  private async run(job: (tid: number) => LatticeJob | Gather): Promise<void> {
    for (const [tid, worker] of this.workers.entries()) worker.postMessage(job(tid));
    try {
      await Promise.race([once(this.workers[0], 'message'), this.failed]);
    } catch (error) {
      await this.terminate();
      throw error;
    }
  }

  async terminate(): Promise<void> {
    await Promise.all(this.workers.map((w): Promise<number> => w.terminate()));
  }
}
