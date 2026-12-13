import { bindingLabel } from '../core/bindings.ts';
import type { EngineContext } from '../core/context.ts';
import { damp } from '../core/math.ts';
import { savePreferences } from '../core/preferences.ts';
import { SettingsMenu } from './settings.ts';
import type { QualityPreset, VolumeControl } from './settings.ts';
import { el, setStyle, ease } from './util.ts';

type MenuContext = Pick<EngineContext, 'config' | 'events' | 'camera' | 'time' | 'input' | 'peek'>;

/** Pause menu: the shared settings dialog plus Resume and Return to Start Menu.
 * Settings write the session config directly; quality saves and reloads because
 * passes are chosen at init. FOV also updates the live camera. Emits ui:pause {paused}.
 */
export class PauseMenu extends SettingsMenu {
  ctx: MenuContext;
  resumeBtn: HTMLButtonElement;
  _prevScale?: number;
  open: boolean = false;
  shown: number = 0;

  constructor(parent: HTMLElement, ctx: MenuContext, returnToStartMenu?: () => void) {
    super(parent, {
      id: 'ow-menu',
      title: 'PAUSED',
      subtitle: 'Claude of Duty — TACTICAL OPERATIONS',
      label: 'Pause menu',
      qualityDetail: 'Changing the preset restarts the run',
    });
    this.ctx = ctx;
    // Esc stays owned by the pause binding, which toggles this menu itself.
    this.root.setAttribute('closedby', 'none');
    this.root.oncancel = (event): void => event.preventDefault();

    this.resumeBtn = el('button', 'ow-btn primary', this.rail, 'Resume');
    this.resumeBtn.type = 'button';
    this.resumeBtn.autofocus = true;
    this.resumeBtn.addEventListener('click', (): void => this.close());
    el('div', 'hint', this.rail, `${bindingLabel('pause').toUpperCase()} RESUME`);
    if (returnToStartMenu) {
      const back = el('button', 'ow-btn', this.rail, 'Return to Start Menu');
      back.type = 'button';
      back.addEventListener('click', (): void => {
        // Leaving a run must not resume its time or reacquire its pointer lock.
        this.root.close();
        this.open = false;
        returnToStartMenu();
      });
    }

    setStyle(this.root, 'display', 'none');
    this.syncFromConfig();
  }

  get prefs(): MenuContext['config'] {
    return this.ctx.config;
  }

  volumeControl(): VolumeControl | null {
    return this.ctx.peek('audio');
  }

  override applyFov(fov: number): void {
    this.ctx.camera.fov = fov;
    this.ctx.camera.updateProjectionMatrix();
  }

  override setQuality(name: QualityPreset): void {
    if (name === this.ctx.config.quality) {
      this.syncFromConfig();
      return;
    }
    savePreferences({ ...this.ctx.config, quality: name });
    // URL overrides would otherwise win over the saved choice after the reload.
    const url = new URL(window.location.href);
    url.searchParams.delete('q');
    url.searchParams.delete('worldScale');
    window.location.assign(url.href);
  }

  toggle(): void {
    if (this.open) {
      this.close();
    } else {
      this.show();
    }
  }

  show(): void {
    if (this.open) return;
    this.open = true;
    this.syncFromConfig();
    setStyle(this.root, 'display', '');
    this.root.showModal();
    document.exitPointerLock();
    this._prevScale = this.ctx.time.scale;
    this.ctx.time.scale = 0;
    this.ctx.peek('player')?.setControlEnabled(false);
    this.ctx.events.emit('ui:pause', { paused: true });
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    this.root.close(); // Leave the top layer before re-locking; update() still fades it out.
    this.ctx.time.scale = this._prevScale ?? 1;
    this.ctx.peek('player')?.setControlEnabled(true);
    this.ctx.input.requestPointerLock();
    this.ctx.input.requestFullscreen();
    this.ctx.events.emit('ui:pause', { paused: false });
  }

  /** Driven with unscaled time so the fade still runs while the game is frozen. */
  update(rawDt: number): void {
    this.shown = damp(this.shown, this.open ? 1 : 0, 14, rawDt);
    if (this.shown < 0.004) {
      setStyle(this.root, 'display', 'none');
      setStyle(this.root, 'pointer-events', 'none');
      return;
    }
    setStyle(this.root, 'display', '');
    setStyle(this.root, 'pointer-events', this.open ? 'auto' : 'none');
    setStyle(this.root, 'opacity', ease.outQuad(this.shown).toFixed(3));
  }
}
