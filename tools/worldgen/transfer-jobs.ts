import { Worker } from 'node:worker_threads';

import type { SubtreeResult, SubtreeTask } from './transfer-ray-tree.ts';
import { sharedInt32, sharedUint8 } from './transfer-shared.ts';
import type { Gather, Lattice, Scene } from './transfer-trace.ts';

export type WorkerRequest =
  | { kind: 'subtree'; axesBuf: SharedArrayBuffer; task: SubtreeTask }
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

export type WorkerResponse =
  | { kind: 'subtree'; slot: number; nodesI32: Int32Array; refs: Int32Array }
  | { kind: 'lattice' }
  | { kind: 'gather' };

/** Persistent worker pool shared across kd-tree build, view/classify, and light gather. */
export class TransferPool {
  readonly threads = navigator.hardwareConcurrency;
  private readonly workers: Worker[] = [];
  private readonly cursors = sharedInt32(8);
  private readonly finished = sharedInt32(1);
  private readonly counts = sharedInt32(4);

  private subtreeResults: SubtreeResult[] = [];
  private pendingSubtrees = 0;
  private resolveSubtrees: ((results: SubtreeResult[]) => void) | null = null;
  private resolveLattice: (() => void) | null = null;
  private resolveGather: (() => void) | null = null;
  private rejectPending: ((err: Error) => void) | null = null;
  private failure: Error | null = null;

  constructor() {
    const url = new URL('./transfer-worker.ts', import.meta.url);
    for (let tid = 0; tid < this.threads; tid++) {
      const worker = new Worker(url);
      worker.on('message', (msg: WorkerResponse): void => this.onMessage(msg));
      worker.once('error', (err: Error): void => this.onFail(err));
      worker.once('exit', (code: number): void => {
        if (code !== 0) this.onFail(new Error(`transfer worker exit ${code}`));
      });
      this.workers.push(worker);
    }
  }

  private onFail(err: Error): void {
    this.failure ??= err;
    const reject = this.rejectPending;
    this.rejectPending = null;
    this.resolveSubtrees = null;
    this.resolveLattice = null;
    this.resolveGather = null;
    if (reject) reject(err);
  }

  private onMessage(msg: WorkerResponse): void {
    if (msg.kind === 'subtree') {
      this.subtreeResults.push({ slot: msg.slot, nodesI32: msg.nodesI32, refs: msg.refs });
      if (--this.pendingSubtrees === 0 && this.resolveSubtrees) {
        const resolve = this.resolveSubtrees;
        const results = this.subtreeResults;
        this.resolveSubtrees = null;
        this.rejectPending = null;
        this.subtreeResults = [];
        resolve(results);
      }
      return;
    }
    if (msg.kind === 'lattice' && this.resolveLattice) {
      const resolve = this.resolveLattice;
      this.resolveLattice = null;
      this.rejectPending = null;
      resolve();
      return;
    }
    if (msg.kind === 'gather' && this.resolveGather) {
      const resolve = this.resolveGather;
      this.resolveGather = null;
      this.rejectPending = null;
      resolve();
    }
  }

  buildSubtrees(tasks: SubtreeTask[], axes: Uint8Array): Promise<SubtreeResult[]> {
    if (this.failure) return Promise.reject(this.failure);
    if (tasks.length === 0) return Promise.resolve([]);
    const sharedAxes = sharedUint8(axes.length);
    sharedAxes.set(axes);
    const axesBuf = sharedAxes.buffer;
    if (!(axesBuf instanceof SharedArrayBuffer)) throw new Error('expected SharedArrayBuffer');

    const sorted = tasks.slice().sort((a, b): number => b.count - a.count);
    this.subtreeResults = [];
    this.pendingSubtrees = sorted.length;

    return new Promise<SubtreeResult[]>((resolve, reject): void => {
      this.resolveSubtrees = resolve;
      this.rejectPending = reject;
      for (let i = 0; i < sorted.length; i++) {
        const task = sorted[i];
        const req: WorkerRequest = { kind: 'subtree', axesBuf, task };
        const loBuf = task.lo.buffer;
        const hiBuf = task.hi.buffer;
        const idsBuf = task.ids.buffer;
        const endBuf = task.end.buffer;
        const boundsBuf = task.bounds.buffer;
        const xyzBuf = task.xyz.buffer;
        if (
          loBuf instanceof ArrayBuffer &&
          hiBuf instanceof ArrayBuffer &&
          idsBuf instanceof ArrayBuffer &&
          endBuf instanceof ArrayBuffer &&
          boundsBuf instanceof ArrayBuffer &&
          xyzBuf instanceof ArrayBuffer
        ) {
          this.workers[i % this.threads].postMessage(req, [
            loBuf,
            hiBuf,
            idsBuf,
            endBuf,
            boundsBuf,
            xyzBuf,
          ]);
        } else {
          this.workers[i % this.threads].postMessage(req);
        }
      }
    });
  }

  runLattice(scene: Scene, lattice: Lattice): Promise<void> {
    if (this.failure) return Promise.reject(this.failure);
    this.counts[0] = lattice.viewSites.length;
    return new Promise<void>((resolve, reject): void => {
      this.resolveLattice = resolve;
      this.rejectPending = reject;
      for (let tid = 0; tid < this.threads; tid++) {
        const req: WorkerRequest = {
          kind: 'lattice',
          tid,
          threads: this.threads,
          scene,
          lattice,
          cursors: this.cursors,
          finished: this.finished,
          counts: this.counts,
        };
        this.workers[tid].postMessage(req);
      }
    });
  }

  runGather(count: number, gather: Gather): Promise<void> {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise<void>((resolve, reject): void => {
      this.resolveGather = resolve;
      this.rejectPending = reject;
      const req: WorkerRequest = { kind: 'gather', count, gather };
      for (let tid = 0; tid < this.threads; tid++) this.workers[tid].postMessage(req);
    });
  }

  async terminate(): Promise<void> {
    await Promise.all(this.workers.map((w): Promise<number> => w.terminate()));
  }
}
