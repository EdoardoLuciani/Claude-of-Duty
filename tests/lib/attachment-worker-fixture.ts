import type { ClientMessage, WorkerMessage } from '../../src/ai/attachment-types.ts';

/** The production worker, with optional protocol recording. */
export class NativeWorker extends Worker {
  readonly messages: ClientMessage[] = [];
  readonly results: Extract<WorkerMessage, { type: 'result' }>[] = [];
  readonly record: boolean;
  constructor({ record = false } = {}) {
    super(new URL('../../src/ai/attachment-worker.ts', import.meta.url));
    this.record = record;
    if (record)
      this.addEventListener('message', ({ data }: MessageEvent<WorkerMessage>): void => {
        if (data.type === 'result') this.results.push(data);
      });
  }
  override postMessage(
    message: ClientMessage,
    transfer?: Transferable[] | StructuredSerializeOptions
  ): void {
    if (this.record) this.messages.push(structuredClone(message));
    if (Array.isArray(transfer)) super.postMessage(message, transfer);
    else super.postMessage(message, transfer);
  }
}

/** Browser-compatible transport with explicit lifecycle and delivery controls. */
export class MovementWorker extends EventTarget implements Worker {
  onmessage: Worker['onmessage'] = null;
  onmessageerror: Worker['onmessageerror'] = null;
  onerror: Worker['onerror'] = null;
  messages: ClientMessage[] = [];
  terminated = false;
  readonly silent: boolean;

  constructor({ silent = false } = {}) {
    super();
    this.silent = silent;
  }

  postMessage(message: ClientMessage): void {
    this.messages.push(structuredClone(message));
    if (message.type === 'init' && !this.silent)
      queueMicrotask((): void => this.deliver({ type: 'ready' }));
  }

  deliver(data: WorkerMessage): void {
    this.onmessage?.(new MessageEvent<WorkerMessage>('message', { data }));
  }

  terminate(): void {
    this.terminated = true;
  }
}
