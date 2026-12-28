import type { ClientMessage, WorkerMessage } from '../../src/ai/attachment-types.ts';

/** Browser-compatible transport with explicit lifecycle and delivery controls. */
export class MovementWorker extends EventTarget implements Worker {
  onmessage: Worker['onmessage'] = null;
  onmessageerror: Worker['onmessageerror'] = null;
  onerror: Worker['onerror'] = null;
  messages: ClientMessage[] = [];
  terminated = false;
  readonly silent: boolean;
  readonly throws: string | undefined;

  constructor({ silent = false, throws }: { silent?: boolean; throws?: string } = {}) {
    super();
    this.silent = silent;
    this.throws = throws;
  }

  postMessage(message: ClientMessage): void {
    if (message.type === this.throws) throw new Error(`send ${message.type}`);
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
