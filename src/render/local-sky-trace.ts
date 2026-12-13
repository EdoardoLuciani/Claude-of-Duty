import type { StaticWorld } from '../physics/bvh.ts';
import { querySnapshot } from '../physics/query-snapshot.ts';
import { ROW, type TraceBatch, type TraceSite } from './local-sky-rays.ts';

function request(): TraceSite {
  return { site: 0, owner: -1, x: 0, y: 0, z: 0, primary: true };
}

/** One worker per cooked world, with at most one batch in flight. */
export class LocalSkyTrace {
  private readonly worker = new Worker(new URL('./local-sky-worker.ts', import.meta.url), {
    type: 'module',
  });
  readonly batch: TraceBatch = {
    sunRevision: 0,
    sun: [0, 0, 0],
    count: 0,
    sites: [request(), request()],
    rows: new Float32Array(4 * ROW),
  };
  private pending = false;
  private received = false;
  private loaded = false;
  private closed = false;

  constructor(world: StaticWorld, fail: (error: Error) => void) {
    this.worker.onmessage = ({ data }: MessageEvent<Float32Array<ArrayBuffer>>): void => {
      this.batch.rows = data;
      this.pending = false;
      this.received = true;
    };
    this.worker.onerror = (event): void => fail(new Error(`[local sky] ${event.message}`));
    void querySnapshot(world, (): boolean => !this.closed)
      .then((data): void => {
        if (this.closed) return;
        if (!data) throw Error('[local sky] cooked collision changed during load');
        this.worker.postMessage(data.snapshot, data.transfer);
        this.loaded = true;
      })
      .catch((error: unknown): void => {
        if (!this.closed) fail(error instanceof Error ? error : new Error(String(error)));
      });
  }

  get ready(): boolean {
    return this.loaded && !this.pending;
  }

  take(): boolean {
    const received = this.received;
    this.received = false;
    return received;
  }

  submit(): void {
    this.pending = true;
    this.worker.postMessage(this.batch, [this.batch.rows.buffer]);
  }

  /** Diagnostic readbacks can wait for the submitted poses without stepping. */
  async settle(): Promise<void> {
    if (!this.pending) return;
    await new Promise<void>((resolve): void => {
      this.worker.addEventListener('message', (): void => resolve(), { once: true });
    });
  }

  dispose(): void {
    this.closed = true;
    this.worker.onmessage = this.worker.onerror = null;
    this.worker.terminate();
  }
}
