import type { VolumeKey, VolumeSettings } from '../audio/settings.ts';
import { defaultVolumes, VOLUME_KEYS } from '../audio/settings.ts';
import { createConfig, MIN_WORLD_SCALE, QUALITY_PRESETS } from '../core/config.ts';
import { hasOwn } from '../core/guards.ts';
import { clamp } from '../core/math.ts';
import { forgetPreferences, savePreference } from '../core/preferences.ts';
import type { Preferences } from '../core/preferences.ts';
import { suggestQuality } from '../render/webgpu-device.ts';
import { CONTROL_SECTIONS } from './controls.ts';
import { el, setText, setStyle } from './util.ts';

type QualityPreset = Preferences['quality'];
const PRESETS = Object.keys(QUALITY_PRESETS).filter((name): name is QualityPreset =>
  hasOwn(QUALITY_PRESETS, name)
);
interface SliderApi {
  row: HTMLElement;
  set(value: number): void;
}
type InvertButton = [HTMLButtonElement, boolean];

/** The audio system in a session; saved volumes before one. */
export interface VolumeControl {
  readonly volumes: VolumeSettings;
  setVolume(key: VolumeKey, percent: number): void;
  saveVolume(key: VolumeKey): void;
}

export interface SettingsOptions {
  /** Prefixes element ids so the pause and Start menu dialogs can coexist. */
  id: string;
  title: string;
  /** Rail label for assistive technology. */
  label: string;
  qualityDetail?: string;
}

/** Every audio category with the sounds it actually controls, in menu order. */
const VOLUME_ROWS: Record<VolumeKey, [label: string, detail: string]> = {
  master: ['Master Volume', 'All sound, after the safety limiter'],
  weapons: ['Gunfire', 'Shots, dry fire, distant firefights'],
  explosions: ['Explosions', 'Grenades, air strikes, ear ringing'],
  foley: ['Footsteps & Impacts', 'Movement, reloads, casings, impacts, near misses'],
  voice: ['Voices', 'Enemy callouts and reactions'],
  ambience: ['Ambience', 'Environment and strike aircraft'],
  ui: ['Interface & Alerts', 'Hits, damage, heartbeat, radio, intel'],
  music: ['Music', 'Supply tent radio'],
};

const TABS = ['Gameplay', 'Graphics', 'Audio', 'Controls'] as const;
type MenuTab = (typeof TABS)[number];
const TAB_STEP: Partial<Record<string, number>> = {
  ArrowDown: 1,
  ArrowRight: 1,
  ArrowUp: -1,
  ArrowLeft: -1,
};

/** Tabbed settings dialog shared by the pause menu and the Start menu: a rail
 * (title, tabs, then the owner's buttons) and one page at a time. Settings write
 * the owner's preferences directly and are saved as the player changes them.
 */
export abstract class SettingsMenu {
  root: HTMLDialogElement;
  rail: HTMLElement;
  sens: SliderApi;
  fov: SliderApi;
  shake: SliderApi;
  worldScale: SliderApi;
  qBtns: HTMLButtonElement[] = [];
  invBtns: InvertButton[] = [];
  volumes = new Map<VolumeKey, SliderApi>();
  /** Tab buttons and their pages, in TABS order. */
  tabs: HTMLButtonElement[] = [];
  pages: HTMLElement[] = [];

  abstract get prefs(): Preferences;
  abstract volumeControl(): VolumeControl | null;

  constructor(parent: HTMLElement, options: SettingsOptions) {
    const { id } = options;
    this.root = el('dialog', 'ow-menu ow-dialog', parent);
    this.root.setAttribute('aria-labelledby', `${id}-title`);
    const layout = el('div', 'ow-menu-layout', this.root);
    this.rail = el('nav', 'ow-menu-rail', layout);
    this.rail.setAttribute('aria-label', options.label);
    const pages = el('div', 'ow-menu-pages', layout);

    const h = el('h1', null, this.rail, options.title);
    h.id = `${id}-title`;

    // ---- tabs (ARIA tablist: arrows move, one tab stop) --------------------
    const tablist = el('div', 'ow-tabs', this.rail);
    tablist.setAttribute('role', 'tablist');
    tablist.setAttribute('aria-orientation', 'vertical');
    for (const name of TABS) {
      const tab = el('button', 'ow-tab', tablist, name);
      tab.type = 'button';
      tab.id = `${id}-tab-${name.toLowerCase()}`;
      tab.setAttribute('role', 'tab');
      tab.addEventListener('click', (): void => this.selectTab(name));
      const page = el('section', 'ow-page', pages);
      page.setAttribute('role', 'tabpanel');
      page.setAttribute('aria-labelledby', tab.id);
      this.tabs.push(tab);
      this.pages.push(page);
    }
    tablist.addEventListener('keydown', (event): void => {
      const step = TAB_STEP[event.key];
      if (!step) return;
      event.preventDefault();
      const index = this.tabs.findIndex((tab): boolean => tab === event.target);
      const next = TABS[(index + step + TABS.length) % TABS.length];
      this.selectTab(next);
      this.tabs[TABS.indexOf(next)].focus();
    });

    // ---- gameplay ----------------------------------------------------------
    const game = this._page('Gameplay', (): void =>
      this.resetToDefaults(['sensitivity', 'fov', 'firingShake', 'invertY'])
    );
    this.sens = this._slider(
      game,
      'Mouse Sensitivity',
      0.2,
      3.0,
      0.01,
      (v): string => {
        this.prefs.sensitivity = 0.0022 * v;
        return v.toFixed(2);
      },
      { save: (): void => this.save('sensitivity') }
    );
    this.fov = this._slider(
      game,
      'Field Of View',
      65,
      120,
      1,
      (v): string => {
        this.prefs.fov = v;
        this.applyFov(v);
        return String(v | 0);
      },
      { save: (): void => this.save('fov') }
    );
    this.shake = this._slider(
      game,
      'Firing Camera Shake',
      0,
      1,
      0.05,
      (v): string => {
        this.prefs.firingShake = v;
        return v <= 1e-6 ? 'OFF' : `${Math.round(v * 100)}%`;
      },
      { save: (): void => this.save('firingShake') }
    );
    const invSeg = el('div', 'ow-seg', this._row(game, 'Invert Look'));
    const invertOptions: [string, boolean][] = [
      ['off', false],
      ['on', true],
    ];
    for (const [label, val] of invertOptions) {
      const b = el('button', null, invSeg, label);
      b.type = 'button';
      b.addEventListener('click', (): void => {
        this.prefs.invertY = val;
        this.save('invertY');
        this.syncFromConfig();
      });
      this.invBtns.push([b, val]);
    }

    // ---- graphics ----------------------------------------------------------
    const graphics = this._page('Graphics', (): void => {
      this.resetToDefaults(['worldScale']);
      // The preset a first visit on this GPU starts on.
      void suggestQuality().then((quality): void =>
        this.setQuality(quality ?? createConfig().quality)
      );
    });
    const qRow = this._row(graphics, 'Quality Preset', options.qualityDetail);
    const seg = el('div', 'ow-seg', qRow);
    for (const p of PRESETS) {
      const b = el('button', null, seg, p);
      b.type = 'button';
      b.addEventListener('click', (): void => this.setQuality(p));
      this.qBtns.push(b);
    }
    this.worldScale = this._slider(
      graphics,
      'World Resolution',
      MIN_WORLD_SCALE * 100,
      100,
      5,
      (v): string => {
        this.prefs.worldScale = v / 100;
        return `${v}%`;
      },
      {
        detail: 'Temporal input relative to the preset; foreground stays at output resolution',
        save: (): void => this.save('worldScale'),
      }
    );

    // ---- audio -------------------------------------------------------------
    const audio = this._page('Audio', (): void => {
      const control = this.volumeControl();
      if (!control) return;
      const defaults = defaultVolumes();
      for (const key of VOLUME_KEYS) control.setVolume(key, defaults[key]);
      forgetPreferences(['volumes']);
      this.syncFromConfig();
    });
    el(
      'p',
      'ow-page-note',
      audio,
      '100% is the designed mix. 50% sounds about half as loud. 0% is muted.'
    );
    for (const key of Object.keys(VOLUME_ROWS)) {
      if (!hasOwn(VOLUME_ROWS, key)) continue;
      const [label, detail] = VOLUME_ROWS[key];
      const slider = this._slider(
        audio,
        label,
        0,
        100,
        1,
        (v): string => {
          this.volumeControl()?.setVolume(key, v);
          return v <= 0 ? 'MUTED' : `${v}%`;
        },
        { detail, save: (): void => this.volumeControl()?.saveVolume(key) }
      );
      this.volumes.set(key, slider);
    }

    // ---- controls reference -------------------------------------------------
    const reference = this._page('Controls');
    reference.tabIndex = 0; // Keyboard users can scroll the reference without leaving the game.
    el('p', 'ow-page-note', reference, 'Keyboard & mouse · Quick reference.');
    const groups = el('div', 'ow-controls-groups', reference);
    for (const section of CONTROL_SECTIONS) {
      const group = el('section', 'ow-controls-group', groups);
      el('h3', null, group, section.title);
      const list = el('dl', null, group);
      for (const control of section.controls) {
        const row = el('div', 'ow-control', list);
        el('dt', null, row, control.keys.join(' / '));
        el('dd', null, row, control.description);
      }
    }

    setStyle(this.root, 'cursor', 'default');
    this.selectTab('Gameplay');
  }

  /** Before a session, presets apply at its boot. */
  setQuality(name: QualityPreset): void {
    this.prefs.quality = name;
    this.save('quality');
    this.syncFromConfig();
  }

  applyFov(_fov: number): void {}

  save(key: keyof Preferences): void {
    savePreference(key, this.prefs[key]);
  }

  /** Applies the config defaults and forgets the saved values, so later default changes apply. */
  resetToDefaults(keys: readonly (keyof Preferences)[]): void {
    const defaults = createConfig();
    Object.assign(
      this.prefs,
      Object.fromEntries(keys.map((key): [string, unknown] => [key, defaults[key]]))
    );
    forgetPreferences(keys);
    this.syncFromConfig();
  }

  /** Page header with an optional page-scoped reset. */
  _page(name: MenuTab, reset?: () => void): HTMLElement {
    const page = this.pages[TABS.indexOf(name)];
    const head = el('div', 'ow-page-head', page);
    el('h2', null, head, name.toUpperCase());
    if (reset) {
      const b = el('button', 'ow-btn small', head, `Reset ${name}`);
      b.type = 'button';
      b.addEventListener('click', reset);
    }
    return page;
  }

  selectTab(name: MenuTab): void {
    TABS.forEach((tabName, i): void => {
      const on = tabName === name;
      const tab = this.tabs[i];
      tab.classList.toggle('on', on);
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
      this.pages[i].hidden = !on;
    });
  }

  _row(parent: HTMLElement, name: string, detail?: string): HTMLElement {
    const r = el('div', 'ow-row', parent);
    const label = el('div', 'name', r, name.toUpperCase());
    if (detail) el('div', 'detail', label, detail);
    return r;
  }

  _slider(
    parent: HTMLElement,
    name: string,
    min: number,
    max: number,
    step: number,
    apply: (value: number) => string,
    { detail, save }: { detail?: string; save?: () => void } = {}
  ): SliderApi {
    const row = this._row(parent, name, detail);
    const wrap = el('div', 'ow-slider', row);
    el('div', 'track', wrap);
    const fill = el('div', 'fill', wrap);
    const knob = el('div', 'knob', wrap);
    const input = el('input', null, wrap);
    input.type = 'range';
    input.setAttribute('aria-label', detail ? `${name}: ${detail}` : name);
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    const val = el('div', 'val', row, '');

    const paint = (v: number): void => {
      const t = (v - min) / (max - min);
      setStyle(fill, 'width', (t * 100).toFixed(2) + '%');
      setStyle(knob, 'left', (t * 100).toFixed(2) + '%');
      const text = apply(v);
      setText(val, text);
      input.setAttribute('aria-valuetext', text);
    };
    input.addEventListener('input', (): void => paint(parseFloat(input.value)));
    // Save once the player lets go, not on every drag step.
    if (save) input.addEventListener('change', save);
    const api = {
      row,
      set: (v: number): void => {
        const c = clamp(v, min, max);
        input.value = String(c);
        paint(c);
      },
    };
    return api;
  }

  syncFromConfig(): void {
    const prefs = this.prefs;
    for (let i = 0; i < this.qBtns.length; i++)
      this.qBtns[i].classList.toggle('on', PRESETS[i] === prefs.quality);
    for (const [b, v] of this.invBtns) b.classList.toggle('on', prefs.invertY === v);
    // Low renders without the temporal resolve that World Resolution scales.
    setStyle(this.worldScale.row, 'display', QUALITY_PRESETS[prefs.quality].taa ? '' : 'none');
    this.sens.set(prefs.sensitivity / 0.0022);
    this.fov.set(prefs.fov);
    this.shake.set(prefs.firingShake);
    this.worldScale.set(prefs.worldScale * 100);
    const volumes = this.volumeControl();
    if (volumes) for (const [key, slider] of this.volumes) slider.set(volumes.volumes[key]);
  }

  dispose(): void {
    this.root.remove();
  }
}
