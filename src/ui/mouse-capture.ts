import type { Engine } from '../core/engine.ts';

/** Both modal handoffs wait for the browser to grant or deny capture, then resume either way:
 * after a denial, the next click on the game canvas asks again. */
export class MouseCapture {
  private attempt = 0;
  private pending = false;
  private disposed = false;

  constructor(
    private readonly engine: Engine,
    private readonly resume: () => void
  ) {
    document.addEventListener('pointerlockchange', this.onChange);
    document.addEventListener('pointerlockerror', this.settle);
  }

  get locked(): boolean {
    return document.pointerLockElement === this.engine.canvas;
  }

  request(): void {
    const { engine } = this;
    this.pending = true;
    const attempt = ++this.attempt;
    if (this.locked) this.onChange();
    else
      engine.input.requestPointerLock((requested): void => {
        if (!requested && attempt === this.attempt) this.settle();
        // A browser request can finish after the session has failed or torn down.
        if (requested && (this.disposed || engine.error || !engine.running) && this.locked)
          document.exitPointerLock();
      });
    engine.input.requestFullscreen();
  }

  cancel(): void {
    this.pending = false;
    this.attempt++;
  }

  private onChange = (): void => {
    if (this.locked) this.settle();
  };

  private settle = (): void => {
    if (!this.pending || !this.engine.running || this.engine.error) return;
    this.cancel();
    this.engine.input._gameplayFocus = true; // A blur while waiting (browser prompt) cleared it.
    this.resume();
  };

  dispose(): void {
    this.disposed = true;
    if (this.pending && this.locked) document.exitPointerLock();
    this.cancel();
    document.removeEventListener('pointerlockchange', this.onChange);
    document.removeEventListener('pointerlockerror', this.settle);
  }
}
