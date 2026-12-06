import type { StaticWorld } from '../physics/bvh.ts';
import { querySnapshot } from '../physics/query-snapshot.ts';
import { ROW, type TraceBatch, type TraceMessage } from './local-sky-rays.ts';
export interface TraceResult {
  batch: TraceBatch;
  rows: Float32Array<ArrayBuffer>;
}

/** One in-flight batch; never queue stale poses behind work already running. */
export class LocalSkyTrace {
  private readonly worker = new Worker(new URL('./local-sky-worker.ts', import.meta.url), {
    type: 'module',
  });
  private pending: TraceBatch | null = null;
  private result: TraceResult | null = null;
  private requested = -1;
  private loaded = -1;
  private closed = false;

  constructor(
    world: StaticWorld | undefined,
    private readonly fail: (error: Error) => void
  ) {
    this.worker.onmessage = ({ data }: MessageEvent<Float32Array<ArrayBuffer>>): void => {
      if (!this.pending || data.length !== 2 * ROW * this.pending.sites.length) {
        fail(new Error('[local sky] unexpected trace result'));
        return;
      }
      this.result = { batch: this.pending, rows: data };
      this.pending = null;
    };
    this.worker.onerror = (event): void => fail(new Error(`[local sky] ${event.message}`));
    this.worker.onmessageerror = (): void => fail(new Error('[local sky] invalid worker result'));
    if (world) this.sync(world);
  }

  sync(world: StaticWorld): void {
    const version = world.version;
    if (this.requested === version || world.dirty) return;
    this.requested = version;
    const current = (): boolean => !this.closed && this.requested === version;
    void querySnapshot(world, current)
      .then((data): void => {
        if (!current()) return;
        if (!data) {
          this.requested = -1;
          return;
        }
        this.worker.postMessage(
          { type: 'world', snapshot: data.snapshot } satisfies TraceMessage,
          data.transfer
        );
        this.loaded = version;
      })
      .catch((error: unknown): void => {
        if (current()) this.fail(error instanceof Error ? error : new Error(String(error)));
      });
  }

  take(): TraceResult | null {
    const result = this.result;
    this.result = null;
    return result;
  }

  ready(version: number): boolean {
    return this.loaded === version && !this.pending;
  }

  submit(batch: TraceBatch): void {
    this.pending = batch;
    this.worker.postMessage(batch);
  }

  /** Diagnostic readbacks can wait for already-submitted work without stepping the pose. */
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
