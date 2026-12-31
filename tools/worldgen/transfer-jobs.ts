import { Worker } from 'node:worker_threads';

import { sharedInt32 } from './transfer-shared.ts';
import type { Gather, Lattice, Scene } from './transfer-trace.ts';

export type WorkerRequest =
  | {
      kind: 'lattice';
      tid: number;
      threads: number;
      scene: Scene;
      lattice: Lattice;
      cursors: Int32Array;
      finished: Int32Array;
      counts: Int32Array;
    }
  | { kind: 'gather'; count: number; gather: Gather };

/** Persistent worker pool shared across lattice view/classify and light gather. */
export class TransferPool {
  readonly threads = navigator.hardwareConcurrency;
  private readonly workers: Worker[] = [];
  /** The next item of each shared-out pass. */
  private readonly cursors = sharedInt32(8);
  /** How many times a worker has finished a pass. */
  private readonly finished = sharedInt32(1);
  /** How many items the view and classify passes have. */
  private readonly counts = sharedInt32(4);
  private resolvePending: (() => void) | null = null;
  private rejectPending: ((err: Error) => void) | null = null;
  private failure: Error | null = null;

  constructor() {
    const url = new URL('./transfer-worker.ts', import.meta.url);
    for (let tid = 0; tid < this.threads; tid++) {
      const worker = new Worker(url);
      worker.on('message', (): void => {
        const resolve = this.resolvePending;
        this.resolvePending = null;
        this.rejectPending = null;
        resolve?.();
      });
      worker.once('error', (err: Error): void => this.fail(err));
      worker.once('exit', (code: number): void => {
        if (code !== 0) this.fail(new Error(`transfer worker exit ${code}`));
      });
      this.workers.push(worker);
    }
  }

  private fail(err: Error): void {
    this.failure ??= err;
    const reject = this.rejectPending;
    this.resolvePending = null;
    this.rejectPending = null;
    reject?.(err);
  }

  private dispatch(build: (tid: number) => WorkerRequest): Promise<void> {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise<void>((resolve, reject): void => {
      this.resolvePending = resolve;
      this.rejectPending = reject;
      for (let tid = 0; tid < this.threads; tid++) this.workers[tid].postMessage(build(tid));
    });
  }

  runLattice(scene: Scene, lattice: Lattice): Promise<void> {
    this.counts[0] = lattice.viewSites.length;
    return this.dispatch((tid): WorkerRequest => ({
      kind: 'lattice',
      tid,
      threads: this.threads,
      scene,
      lattice,
      cursors: this.cursors,
      finished: this.finished,
      counts: this.counts,
    }));
  }

  runGather(count: number, gather: Gather): Promise<void> {
    const req: WorkerRequest = { kind: 'gather', count, gather };
    return this.dispatch((): WorkerRequest => req);
  }

  async terminate(): Promise<void> {
    await Promise.all(this.workers.map((w): Promise<number> => w.terminate()));
  }
}
