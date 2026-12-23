import { loadVolumes, saveVolume, storeVolume } from '../audio/settings.ts';
import { recordGameEvent } from '../core/analytics.ts';
import { bindingLabel } from '../core/bindings.ts';
import type { ActionId } from '../core/bindings.ts';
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

/** `index.html` styles both dialogs by id: the landing page and the run briefing. */
function startDialog(id: string, ...heading: (Node | string)[]): HTMLDialogElement {
  const panel = document.createElement('dialog');
  panel.id = id;
  const title = document.createElement('h1');
  title.id = `${id}-title`;
  title.append(...heading);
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

function startButton(label: string, action: () => void, variant = ''): HTMLButtonElement {
  const button = el('button', variant ? `start-button ${variant}` : 'start-button', null, label);
  button.type = 'button';
  button.onclick = action;
  return button;
}

/** The few keys a first run needs; Settings has the full reference. */
const BASIC_CONTROLS: readonly [label: string, actions: readonly ActionId[]][] = [
  ['Move', ['forward', 'left', 'back', 'right']],
  ['Fire', ['fire']],
  ['Aim', ['ads']],
  ['Reload', ['reload']],
  ['Interact', ['use']],
  ['Pause', ['pause']],
];

function basicControls(): HTMLElement {
  const list = el('p', 'start-controls');
  for (const [label, actions] of BASIC_CONTROLS) {
    const item = el('span');
    item.append(
      el('kbd', null, null, actions.map((action): string => bindingLabel(action)).join('')),
      label
    );
    list.append(item);
  }
  return list;
}

/** Saved volumes, edited without an audio graph; the next session loads them. */
function savedVolumes(): VolumeControl {
  const volumes = loadVolumes();
  return {
    volumes,
    setVolume(key, percent): void {
      storeVolume(volumes, key, percent);
    },
    saveVolume(key): void {
      saveVolume(volumes, key);
    },
  };
}

function settingsHost(): HTMLElement {
  // The shared menu styles and --k scale are scoped to the HUD root.
  return el('div', 'ow-hud', document.body);
}

/** The pause menu's settings pages before a session: they edit saved settings,
 * which the next session loads at boot. */
class StartSettings extends SettingsMenu {
  // Loaded on each show(): a session may have changed them from its pause menu.
  private saved!: Preferences;
  private audio!: VolumeControl;

  constructor(private readonly host = settingsHost()) {
    super(host, {
      id: 'start-settings',
      title: 'SETTINGS',
      label: 'Settings',
    });
    const back = el('button', 'ow-btn primary', this.rail, 'Back');
    back.type = 'button';
    back.autofocus = true;
    back.addEventListener('click', (): void => this.root.close());
    setStyle(this.root, 'opacity', '1');
    setStyle(this.root, 'display', 'none');
    this.root.addEventListener('close', (): void => {
      setStyle(this.root, 'display', 'none');
      removeEventListener('resize', this.rescale);
    });
  }

  private rescale = (): void => {
    this.host.style.setProperty('--k', hudScale(innerWidth, innerHeight).toFixed(4));
  };

  get prefs(): Preferences {
    return this.saved;
  }

  volumeControl(): VolumeControl {
    return this.audio;
  }

  show(): void {
    this.saved = createConfig(loadPreferences());
    this.audio = savedVolumes();
    installStyles(); // A session's UI removes them on teardown.
    this.rescale();
    addEventListener('resize', this.rescale);
    this.syncFromConfig();
    this.selectTab('Gameplay');
    setStyle(this.root, 'display', '');
    this.root.showModal();
  }

  override dispose(): void {
    this.host.remove();
  }
}

/** The landing page: map selection lives outside the game session so it needs no world
 * or GPU device. */
export class StartMenu {
  // A two-line lockup; the heading still reads as one name.
  private panel = startDialog(
    'start-menu',
    el('span', 'start-title-claude', null, 'Claude'),
    ' ',
    el('span', 'start-title-sub', null, 'of Duty')
  );
  private firstChoice: HTMLButtonElement;
  private settingsButton = startButton(
    'Settings',
    (): void => this.openSettings(),
    'start-secondary'
  );
  private settings: StartSettings | null = null;

  constructor(select: (map: PlayableMap) => void) {
    const [firstChoice, ...otherChoices] = PLAYABLE_MAPS.map((map): HTMLButtonElement => {
      const button = startButton(map.label, (): void => select(map), 'start-mode');
      button.append(el('span', 'start-summary', null, map.summary));
      return button;
    });
    this.firstChoice = firstChoice;
    const github = el('a', 'start-github', null, 'GitHub');
    github.href = REPO_URL;
    github.target = '_blank';
    github.rel = 'noopener';
    github.setAttribute('aria-label', 'View source on GitHub');
    const menu = el('nav', 'start-modes');
    menu.append(firstChoice, ...otherChoices, this.settingsButton);
    // Like a game menu, the pointer moves the single selection instead of adding a second highlight.
    menu.onpointerover = (event): void => {
      if (event.target instanceof Element)
        event.target.closest('button')?.focus({ preventScroll: true });
    };
    // Keys reveal the focused entry; moving the pointer goes back to hover-only highlighting.
    this.panel.addEventListener('keydown', (): void => this.panel.setAttribute('data-keys', ''));
    this.panel.onpointermove = (): void => this.panel.removeAttribute('data-keys');
    this.panel.append(menu, basicControls(), github);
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
  private fallbackButton = startButton(
    'Continue without lock',
    (): void => this.continueWithoutLock(),
    'start-secondary'
  );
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
    this.panel.prepend(el('p', 'run-start-kicker', null, 'Briefing'));
    this.status.setAttribute('role', 'status');
    this.status.setAttribute('aria-live', 'polite');
    this.status.className = 'run-start-status';
    this.panel.append(this.status);
    if (map.timeChoices) this.addTimeChoice(map.timeChoices);
    this.fallbackButton.hidden = true;
    this.panel.append(this.fallbackButton, this.button);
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
    this.fallbackButton.hidden = true;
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

  private continueWithoutLock(): void {
    if (this.ended || this.engine.error || !this.waiting) return;
    cancelAnimationFrame(this.frame);
    this.capture.enterFallback();
  }

  private lockDenied = (): void => {
    this.status.textContent = 'Mouse capture unavailable. Retry or continue without pointer lock.';
    this.fallbackButton.hidden = false;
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
        !this.capture.active
      )
        return;
      this.engine.setGameplaySuspended(false); // Flush all queued/held input.
      this.engine.input.enabled = true;
      if (this.capture.usingFallback) this.engine.input._gameplayFocus = true;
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
