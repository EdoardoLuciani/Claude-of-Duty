import type { StaticWorld } from '../physics/bvh.ts';
import { querySnapshot } from '../physics/query-snapshot.ts';
import { ROW, type TraceBatch } from './local-sky-rays.ts';

/** One worker per cooked world, with at most one batch in flight. */
export class LocalSkyTrace {
  private readonly worker = new Worker(new URL('./local-sky-worker.ts', import.meta.url), {
    type: 'module',
  });
  private pending: TraceBatch | null = null;
  private result: { batch: TraceBatch; rows: Float32Array } | null = null;
  private loaded = false;
  private closed = false;

  constructor(world: StaticWorld, fail: (error: Error) => void) {
    this.worker.onmessage = ({ data }: MessageEvent<Float32Array>): void => {
      if (!this.pending || data.length !== 2 * ROW * this.pending.sites.length) {
        fail(new Error('[local sky] unexpected trace result'));
        return;
      }
      this.result = { batch: this.pending, rows: data };
      this.pending = null;
    };
    this.worker.onerror = (event): void => fail(new Error(`[local sky] ${event.message}`));
    this.worker.onmessageerror = (): void => fail(new Error('[local sky] invalid worker result'));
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

  take(): typeof this.result {
    const result = this.result;
    this.result = null;
    return result;
  }

  submit(batch: TraceBatch): void {
    this.pending = batch;
    this.worker.postMessage(batch);
  }

  /** Diagnostic readbacks can wait for the submitted poses without stepping. */
  async settle(): Promise<void> {
    if (!this.pending) return;
    await new Promise<void>((resolve, reject): void => {
      const done = (): void => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout((): void => {
        this.worker.removeEventListener('message', done);
        reject(new Error('[local sky] trace readback deadline exceeded'));
      }, 2000);
      this.worker.addEventListener('message', done, { once: true });
    });
  }

  dispose(): void {
    this.closed = true;
    this.worker.onmessage = this.worker.onmessageerror = this.worker.onerror = null;
    this.worker.terminate();
  }
}
