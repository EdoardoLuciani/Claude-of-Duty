import { clampVolume, defaultVolumes, loadVolumes, saveVolumes } from '../audio/settings.ts';
import { recordGameEvent } from '../core/analytics.ts';
import { createConfig } from '../core/config.ts';
import type { Engine } from '../core/engine.ts';
import { PLAYABLE_MAPS } from '../core/playable-maps.ts';
import type { PlayableMap } from '../core/playable-maps.ts';
import { loadPreferences } from '../core/preferences.ts';
import type { Preferences } from '../core/preferences.ts';
import { CLOCK } from '../sky/tuning.ts';
import { MouseCapture } from './mouse-capture.ts';
import { SettingsMenu } from './settings.ts';
import type { VolumeControl } from './settings.ts';
import { installStyles } from './style.ts';
import { el, hudScale, setStyle } from './util.ts';

const REPO_URL = 'https://github.com/EdoardoLuciani/Claude-of-Duty';

/** `index.html` styles the landing panel itself; the run briefing keeps inline styles. */
function startDialog(id: string, heading: string, inlineStyle = true): HTMLDialogElement {
  const panel = document.createElement('dialog');
  panel.id = id;
  const title = document.createElement('h1');
  title.id = `${id}-title`;
  title.textContent = heading;
  if (inlineStyle) {
    panel.style.cssText =
      'margin:auto;width:min(28rem,calc(100vw - 3rem));padding:2.5rem;text-align:center;color:#dce4e7;background:#080d10f2;border:1px solid #42645e;font:16px/1.6 Inter,Arial,sans-serif';
    title.style.cssText = 'font-size:1.5rem;font-weight:600;letter-spacing:.12em';
  }
  panel.setAttribute('aria-labelledby', title.id);
  // Esc must not dismiss the only way into (or back into) a session.
  panel.setAttribute('closedby', 'none');
  panel.oncancel = (event): void => event.preventDefault();
  panel.onkeydown = (event): void => {
    event.stopPropagation();
    // A held selection/restart key must not activate a newly focused button.
    if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
  };
  panel.onkeyup = (event): void => event.stopPropagation();
  panel.append(title);
  document.body.append(panel);
  return panel;
}

function startButton(label: string, action: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.style.cssText =
    'display:block;width:100%;margin-top:.75rem;padding:.8rem;border:1px solid #65b9ab;background:#13231f;color:#e2eee9;font:inherit;letter-spacing:.12em;cursor:pointer';
  button.onclick = action;
  return button;
}

/** Saved volumes, edited without an audio graph; the next session loads them. */
function savedVolumes(): VolumeControl {
  const volumes = loadVolumes();
  return {
    volumes,
    setVolume(key, percent): void {
      volumes[key] = clampVolume(percent);
      saveVolumes(volumes);
    },
    resetVolumes(): void {
      Object.assign(volumes, defaultVolumes());
      saveVolumes(volumes);
    },
  };
}

function settingsHost(): HTMLElement {
  // The shared menu styles and --k scale are scoped to the HUD root.
  const host = document.createElement('div');
  host.className = 'ow-hud';
  document.body.append(host);
  return host;
}

/** The pause menu's settings pages before a session: they edit saved settings,
 * which the next session loads at boot. */
class StartSettings extends SettingsMenu {
  private saved: Preferences = createConfig(loadPreferences());
  private audio = savedVolumes();

  constructor(private readonly host = settingsHost()) {
    super(host, {
      id: 'start-settings',
      title: 'SETTINGS',
      subtitle: 'Saved in this browser',
      label: 'Settings',
    });
    const back = el('button', 'ow-btn primary', this.rail, 'Back');
    back.type = 'button';
    back.autofocus = true;
    back.addEventListener('click', (): void => this.root.close());
    el('div', 'hint', this.rail, 'ESC BACK');
    setStyle(this.root, 'opacity', '1');
    setStyle(this.root, 'display', 'none');
    this.root.addEventListener('close', (): void => setStyle(this.root, 'display', 'none'));
  }

  get prefs(): Preferences {
    return this.saved;
  }

  volumeControl(): VolumeControl {
    return this.audio;
  }

  show(): void {
    // A session may have changed them from its pause menu.
    this.saved = createConfig(loadPreferences());
    this.audio = savedVolumes();
    installStyles(); // A session's UI removes them on teardown.
    this.host.style.setProperty('--k', hudScale(innerWidth, innerHeight).toFixed(4));
    this.syncFromConfig();
    this.selectTab('Gameplay');
    setStyle(this.root, 'display', '');
    this.root.showModal();
  }

  override dispose(): void {
    this.host.remove();
  }
}

function landingText<K extends 'p' | 'span' | 'a'>(
  tag: K,
  className: string,
  text: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function landingButton(className: string, label: string, action: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = label;
  button.onclick = action;
  return button;
}

/** The landing page: map selection lives outside the game session so it needs no world
 * or GPU device. */
export class StartMenu {
  private panel = startDialog('start-menu', 'Claude of Duty', false);
  private firstChoice: HTMLButtonElement;
  private settingsButton = landingButton('start-secondary', 'Settings', (): void =>
    this.openSettings()
  );
  private settings: StartSettings | null = null;

  constructor(select: (map: PlayableMap) => void) {
    const [firstChoice, ...otherChoices] = PLAYABLE_MAPS.map((map): HTMLButtonElement => {
      const button = landingButton('start-mode', map.label, (): void => select(map));
      button.append(landingText('span', 'start-summary', map.summary));
      return button;
    });
    this.firstChoice = firstChoice;
    const github = landingText('a', 'start-github', 'View on GitHub');
    github.href = REPO_URL;
    github.target = '_blank';
    github.rel = 'noopener';
    this.panel.append(
      landingText('p', 'start-tagline', 'The streets are quiet. They won’t stay that way.'),
      landingText(
        'p',
        'start-pitch',
        'Scout the market district, then hold out as enemy waves grow larger. Spend what you earn on supplies, weapons and attachments between waves.'
      ),
      firstChoice,
      ...otherChoices,
      this.settingsButton,
      landingText(
        'p',
        'start-requirements',
        'Free in your browser · Desktop with WebGPU, mouse and keyboard'
      ),
      github
    );
  }

  openSettings(): void {
    if (!this.settings) {
      this.settings = new StartSettings();
      this.settings.root.addEventListener('close', (): void => this.settingsButton.focus());
    }
    this.settings.show();
  }

  show(): void {
    this.panel.showModal();
    this.firstChoice.focus();
  }

  hide(): void {
    this.panel.close();
  }

  dispose(): void {
    this.settings?.dispose();
    this.panel.remove();
  }
}

/** Normal-play handoff only; capture pumps deliberately do not install this gate. */
export class StartGate {
  private panel: HTMLDialogElement;
  private status = document.createElement('p');
  private button = startButton('Start', (): void => this.requestControl());
  private waiting = true;
  private ended = false;
  private capture: MouseCapture;
  private frame = 0;
  private hiddenView = false;
  private viewVisible = true;
  private offError: () => void;

  private engine: Engine;

  constructor(
    engine: Engine,
    private readonly map: PlayableMap
  ) {
    this.engine = engine;
    this.panel = startDialog('run-start', map.label);
    this.status.setAttribute('role', 'status');
    this.status.setAttribute('aria-live', 'polite');
    this.status.style.cssText = 'margin:1.25rem 0;color:#aabdc3';
    this.panel.append(this.status);
    if (map.timeChoices) this.addTimeChoice(map.timeChoices);
    this.panel.append(this.button);
    this.capture = new MouseCapture(engine, this.queueActivation, this.lockDenied);
    this.offError = engine.events.on('engine:error', (): void => this.end());
    this.suspend();
  }

  private addTimeChoice(choices: NonNullable<PlayableMap['timeChoices']>): void {
    const group = el('fieldset', 'range-time', this.panel);
    el('legend', null, group, 'Time of day');
    for (const [label, hour] of [['Day', CLOCK.startHour] as const, ...choices]) {
      const choice = el('label', null, group);
      const radio = el('input', null, choice);
      radio.type = 'radio';
      radio.name = 'range-time';
      radio.checked = label === 'Day';
      radio.onchange = (): void => {
        if (!radio.checked || this.ended) return;
        const sky = this.engine.ctx.get('sky').setTimeOfDay(hour);
        // The briefing renders, but gameplay (including world.update) is suspended.
        this.engine.ctx.get('world').updatePracticalLights(sky.sunAltitude);
      };
      choice.append(label);
    }
  }

  private suspend(): void {
    this.capture.cancel();
    cancelAnimationFrame(this.frame);
    this.waiting = true;
    this.engine.setGameplaySuspended(true);
    this.engine.input.enabled = false;
    this.engine.ctx.get('player').setControlEnabled(false);
    if (!this.hiddenView) {
      this.viewVisible = this.engine.viewScene.visible;
      this.hiddenView = true;
      this.engine.viewScene.visible = false;
    }
  }

  ready(): void {
    if (this.ended || this.engine.error) return;
    this.status.textContent = this.map.startIntro ?? 'Ready when you are.';
    this.button.textContent = 'Start';
    if (!this.panel.open) this.panel.showModal();
    this.button.focus();
  }

  restart(): void {
    if (this.ended || this.engine.error || this.waiting) return;
    // Reset consumers remain synchronous. None may run a new gameplay frame
    // before all reset listeners and the actual control handoff have completed.
    this.suspend();
    this.engine.events.emit('game:restart', { source: 'game-over' });
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- restart listeners may end the run or fail
    if (this.ended || this.engine.error) return;
    // A reset prepares a run, but does not authorize entering it. Keep the
    // same explicit Start handoff as initial boot, even with a retained lock.
    this.ready();
  }

  private requestControl(): void {
    if (this.ended || this.engine.error || !this.waiting) return;
    cancelAnimationFrame(this.frame);
    this.status.textContent = 'Waiting for mouse capture. Retry if needed.';
    this.button.textContent = 'Retry Start';
    this.capture.request();
  }

  private lockDenied = (): void => {
    this.status.textContent = 'Mouse capture unavailable. Select Retry Start to try again.';
  };

  private queueActivation = (): void => {
    // Never resume inside retained UI dispatch: earlier pose hooks must run on
    // the first active frame, before revealing the separate first-person scene.
    this.frame = requestAnimationFrame((): void => {
      if (
        this.ended ||
        this.engine.error ||
        !this.engine.running ||
        !this.waiting ||
        !this.capture.locked
      )
        return;
      this.engine.setGameplaySuspended(false); // Flush all queued/held input.
      this.engine.input.enabled = true;
      this.engine.ctx.get('player').setControlEnabled(true);
      this.waiting = false;
      this.panel.close();
      recordGameEvent('game_started');
    });
  };

  /** UI depends on market → weapons: normal weapon pose hooks have now run. */
  afterPose(): boolean {
    if (this.waiting || this.ended) return false;
    if (this.hiddenView) {
      this.engine.viewScene.visible = this.viewVisible;
      this.hiddenView = false;
    }
    return true;
  }

  private end(): void {
    this.ended = true;
    this.capture.dispose();
    cancelAnimationFrame(this.frame);
    this.panel.close();
  }

  dispose(): void {
    this.end();
    this.offError();
    this.panel.remove();
    if (this.hiddenView) this.engine.viewScene.visible = this.viewVisible;
  }
}
