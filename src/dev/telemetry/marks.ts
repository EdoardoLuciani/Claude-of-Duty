import type { EngineContext } from '../../core/context.ts';
import type { TelemetryMark } from './format.ts';

const PANEL_CSS =
  'position:fixed;left:50%;z-index:100000;transform:translateX(-50%);padding:6px 9px;' +
  'color:#d7f7ff;background:rgba(2,8,12,.85);border:1px solid rgba(90,210,255,.55);' +
  'border-radius:3px;font:600 10px/1.2 ui-monospace,monospace;letter-spacing:.08em;';

/** The recorder's status line, and the note box and screenshot of each mark. */
export class MarkPad {
  readonly badge: HTMLDivElement = document.createElement('div');
  private readonly note: HTMLDivElement = document.createElement('div');
  private readonly input: HTMLInputElement = document.createElement('input');
  private readonly copy: HTMLCanvasElement = document.createElement('canvas');
  /** Marks waiting for the next drawn frame, then their screenshots. */
  private readonly waiting: TelemetryMark[] = [];
  private readonly shots = new Map<TelemetryMark, Promise<Blob | null>>();
  private open: {
    mark: TelemetryMark;
    frozen: boolean;
    enabled: boolean;
    control: boolean;
  } | null = null;

  constructor(private readonly ctx: EngineContext) {
    this.badge.textContent = 'TELEMETRY ARMED';
    this.badge.style.cssText = `${PANEL_CSS}bottom:8px;pointer-events:none;user-select:none;`;
    this.input.maxLength = 160;
    this.input.autocomplete = 'off';
    this.input.spellcheck = false;
    this.input.placeholder = 'note · enter save';
    this.input.style.cssText =
      'width:320px;border:0;outline:none;background:transparent;color:inherit;font:inherit;';
    this.note.style.cssText = `${PANEL_CSS}bottom:36px;display:none;`;
    this.note.append(this.input);
    document.body.append(this.badge, this.note);
  }

  /** Picture the next frame, and hold the game's controls while the player types a note. */
  add(mark: TelemetryMark): void {
    this.closeNote();
    this.waiting.push(mark);
    const { input } = this.ctx;
    const player = this.ctx.get('player');
    this.open = {
      mark,
      frozen: input.frozen,
      enabled: input.enabled,
      control: player.controlEnabled,
    };
    input.frozen = true;
    input.enabled = false;
    player.setControlEnabled(false);
    this.input.value = '';
    this.note.style.display = '';
    queueMicrotask((): void => this.input.focus());
  }

  /** Keep what was typed and hand the controls back. */
  closeNote(): void {
    if (!this.open) return;
    const { mark, frozen, enabled, control } = this.open;
    this.open = null;
    mark.note = this.input.value.trim();
    this.note.style.display = 'none';
    const { input } = this.ctx;
    const player = this.ctx.get('player');
    input.frozen = frozen;
    // The shop, pause menu or Start may have handed control back meanwhile; keep it.
    input.enabled ||= enabled;
    player.setControlEnabled(player.controlEnabled || control);
  }

  /** Enter saves the note and Escape does nothing; true when the note box took the key. */
  handleKey(code: string): boolean {
    if (!this.open || (code !== 'Escape' && code !== 'Enter')) return false;
    if (code === 'Enter') this.closeNote();
    return true;
  }

  /** Copy the canvas at half size right after a draw, while its contents are valid. */
  capture(): void {
    for (const mark of this.waiting.splice(0)) {
      const { canvas } = this.ctx;
      const { copy } = this;
      copy.width = canvas.width >> 1;
      copy.height = canvas.height >> 1;
      copy.getContext('2d')?.drawImage(canvas, 0, 0, copy.width, copy.height);
      const { promise, resolve } = Promise.withResolvers<Blob | null>();
      copy.toBlob(resolve, 'image/jpeg', 0.7);
      this.shots.set(mark, promise);
    }
  }

  /** Name each mark's screenshot, and return the files to archive under those names. */
  async screenshots(marks: TelemetryMark[]): Promise<{ name: string; data: Blob }[]> {
    const files = [];
    for (const mark of marks) {
      const data = await this.shots.get(mark);
      if (!data) continue;
      mark.screenshot = `marks/${String(files.length + 1).padStart(3, '0')}.jpg`;
      files.push({ name: mark.screenshot, data });
    }
    return files;
  }

  dispose(): void {
    this.closeNote();
    this.badge.remove();
    this.note.remove();
  }
}
