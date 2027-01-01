import * as THREE from 'three';

import { bindingLabel } from '../core/bindings.ts';
import type { EngineContext, SystemId } from '../core/context.ts';
import { isPlayerActor } from '../core/guards.ts';
import { clamp, clamp01, damp, lerp, SPEED_OF_SOUND } from '../core/math.ts';
import { SESSION_MODE_POLICY } from '../core/playable-maps.ts';
import type { PlayableMap } from '../core/playable-maps.ts';
import { SCORE } from '../game/index.ts';
import { HEALTH } from '../player/tuning.ts';
import type { WeaponMode } from '../weapons/defs.ts';
import { AmmoPanel } from './ammo.ts';
import { Compass, ScoreBar } from './compass.ts';
import { DamageArcs } from './damage.ts';
import { GameOverScreen } from './gameover.ts';
import { HealthFx } from './health.ts';
import { Hitmarkers } from './hitmarkers.ts';
import { Killfeed } from './killfeed.ts';
import { MarketCountdown, MarketOverlay } from './market.ts';
import { PauseMenu } from './menu.ts';
import type { PixiHud } from './pixi-hud.ts';
import type { MinimapState } from './pixi-minimap.ts';
import { Banner, Prompt, type PromptData } from './prompts.ts';
import { StartGate } from './start.ts';
import { installStyles, removeStyles } from './style.ts';
import { el, hudScale } from './util.ts';

const HEAL_KEY = bindingLabel('heal');
const HEAL_PROMPT = 'heal';

const HUD_DEFAULTS = {
  health: 100,
  maxHealth: 100,
  armour: 0,
  maxArmour: HEALTH.maxArmour,
  bandages: 2,
  healing: false,
  healProgress: 0,
  credits: 0,
  marketIn: 0,
  spares: [30, 30] as readonly number[],
  nextSpare: 0,
  loadedRounds: 30,
  magSize: 30,
  reloading: false,
  magazineOut: false,
  reloadProgress: 0,
  weaponName: 'M4A1',
  fireMode: 'auto' as WeaponMode,
  lethalCount: 2,
  cooking: false,
  grenadeEquipped: false,
  flashlight: null as boolean | null,
  laser: null as boolean | null,
  score: 0,
  wave: 0,
  enemiesRemaining: 0,
  waveIncoming: false,
  nextWaveIn: 0,
  time: 0,
};
type HudState = typeof HUD_DEFAULTS;
/** Vision blur from a nearby heavy blast. */
const SHOCK_BLUR = { range: 28, radius: 14, seconds: 0.9 };
/** What each overlay does to the game behind it; blur in pixels at 1080p. */
const BACKDROPS = {
  menu: { blur: 9, saturation: 0.7, brightness: 0.8 },
  shop: { blur: 3, saturation: 0.8, brightness: 0.72 },
  gameOver: { blur: 2, saturation: 0.62, brightness: 1 },
} as const;

/** Shared-device Pixi HUD with native menus; lateUpdate follows the final camera pose.
 * Controllers retain animation/derived state and read the one HUD state each system fills.
 * UI raw-time animation and gameplay-scaled animation remain distinct for pause/captures.
 * Canonical APIs and event payloads live in subsystem types and ARCHITECTURE.md.
 */
export class UiSystem {
  static readonly id = 'ui';
  static readonly deps: SystemId[] = ['render', 'market', 'fx', 'models'];
  ctx!: EngineContext;
  root!: HTMLElement;
  /** Strength of the last heavy blast, and seconds since its sound arrived. */
  private _shock = 0;
  private _shockAge = 0;
  health: HealthFx = new HealthFx();
  arcs: DamageArcs = new DamageArcs();
  hit: Hitmarkers = new Hitmarkers();
  compass: Compass = new Compass();
  scoreBar: ScoreBar = new ScoreBar();
  killfeed: Killfeed = new Killfeed();
  ammo: AmmoPanel = new AmmoPanel();
  prompt: Prompt = new Prompt();
  banner: Banner = new Banner();
  menu!: PauseMenu;
  startGate: StartGate | null = null;
  pixiHud: PixiHud | null = null;
  gameOver!: GameOverScreen;
  shop!: MarketOverlay;
  marketCountdown: MarketCountdown = new MarketCountdown();
  _fpsSince: number | null = null;
  _fpsFrames = 0;
  fpsText = '— FPS';
  state: HudState = { ...HUD_DEFAULTS };
  hudVisible: number = 1;
  hudTarget: number = 1;
  _lastRaw: number = 0;
  _tmp: THREE.Vector3 = new THREE.Vector3();
  _mmState: MinimapState = {
    x: 0,
    z: 0,
    heading: 0,
    fov: 80,
    blips: [],
    pulses: null,
    pulseTime: 0,
    playerY: 0,
  };
  /** Owner passed to the visible prompt's setPrompt, or null. */
  promptOwner: unknown = null;

  constructor(private readonly returnToStartMenu?: () => void) {}

  async init(ctx: EngineContext): Promise<void> {
    this.ctx = ctx;
    ctx.rng.fork(); // Keeps the seeds of systems that fork after the UI stable.
    installStyles();

    const host = document.getElementById('ui') ?? document.body;
    this.root = el('div', 'ow-hud', host);

    this.menu = new PauseMenu(this.root, ctx, this.returnToStartMenu);
    this.gameOver = new GameOverScreen(this.root, ctx.input, (): void => {
      if (this.startGate) this.startGate.restart();
      else {
        ctx.events.emit('game:restart', { source: 'game-over' });
        ctx.input.requestPointerLock();
      }
    });
    this.shop = new MarketOverlay(this.root, ctx);
    this.scoreBar.visible = SESSION_MODE_POLICY[ctx.config.mode].survivalSystems;

    ctx.events.on('damage:dealt', (e): void => {
      // Only player-sourced damage to other actors earns hit/kill feedback.
      // AI-on-AI damage and damage to the player must not draw a "YOU killed" row.
      if (isPlayerActor(e.target) || !isPlayerActor(e.source)) return;
      this.hit.spawn(e.killed ? 'kill' : e.headshot ? 'head' : 'hit');
      if (e.killed) {
        this.killfeed.push(!!e.headshot);
        const points = SCORE.elimination + (e.headshot ? SCORE.headshot : 0);
        this.banner.show('Enemy Eliminated', e.headshot ? `+${points} · HEADSHOT` : `+${points}`);
      }
    });

    ctx.events.on('damage:taken', (e): void => {
      this._tmp.copy(e.from).sub(ctx.get('player').position);
      // HUD only: audio owns all health/armour sound layers from this event.
      if (e.armourAbsorbed > 0) this.health.onArmour(e.armourAbsorbed, e.plateBreak);
      if (e.amount > 0) {
        const intensity = clamp01(e.amount / 40);
        this.arcs.spawn(this._tmp.x, this._tmp.z, 0.45 + intensity * 0.55);
      }
    });

    ctx.events.on('wave:start', (e): void => {
      if (e.wave > 1) {
        this.banner.show(`Wave ${e.wave}`, `${e.enemies} HOSTILES INBOUND`, 2.1);
      }
    });

    ctx.events.on('wave:complete', (e): void => {
      const points = e.wave * SCORE.wave;
      // The banner has a moment to itself before the shop countdown takes over.
      this.banner.show(`Wave ${e.wave} Cleared`, `+${points} · WAVE BONUS`, 2.4);
    });

    ctx.events.on('engine:error', (): void => {
      this.shop.hide();
      this.pixiHud?.setVisible(false);
    });
    // The overlay closes the market itself, after mouse capture has resumed gameplay.
    ctx.events.on('market:open', (e): void => {
      this.shop.show(e.wave);
      this.sfx('market_open', 0.85);
    });
    ctx.events.on('market:close', (): void => this.sfx('market_close', 0.7));

    ctx.events.on('radio:strike', (): void => {
      this.banner.show('MISSILE INBOUND', 'TAKE COVER', 3);
      this.sfx('radio_strike', 0.7);
    });

    ctx.events.on('explosion', (e): void => {
      if (e.kind !== 'bomb') return;
      const distance = ctx.camera.position.distanceTo(e.position);
      const strength = 1 - distance / SHOCK_BLUR.range;
      if (strength <= 0) return;
      this._shock = strength;
      this._shockAge = -distance / SPEED_OF_SOUND;
    });

    ctx.events.on('hud:heard', (e): void => {
      this.compass.ping(e.bearing);
    });
    ctx.events.on('hud:search', (e): void => {
      this.compass.ping(e.bearing);
      this.banner.show(
        `Search ${e.sector}`,
        `${e.remaining} ${e.remaining === 1 ? 'HOSTILE' : 'HOSTILES'}`,
        2.0
      );
    });

    // Clear the combat chrome while the world camera cranes into the death
    // shot; leaving ammo and minimap over it defeats the cinematic.
    ctx.events.on('player:death', (): void => {
      this.hudTarget = 0;
      const game = ctx.peek('game');
      game?.fillHud(this.state);
      this.gameOver.show(game ? this.state : undefined, ctx.get('market').credits);
    });
    ctx.events.on('player:respawn', (): void => {
      this.hudTarget = 1;
      this.gameOver.hide();
    });
    ctx.events.on('player:heal', (e): void => {
      if (e.phase === 'complete') {
        const amt = Math.round(e.amount);
        this.banner.show('Bandage Applied', amt > 0 ? `+${amt} HP` : 'STABILISED', 1.6);
      }
    });
    ctx.events.on('ammo:pickup', (e): void => {
      this.banner.show(
        'Ammunition Recovered',
        e.replacedSpare ? 'Lowest spare replaced' : `+1 full ${e.pack}`,
        1.5
      );
    });
    ctx.events.on('intel:available', (e): void => {
      const n = e.count;
      this.banner.show(
        'Intel Cache Active',
        n > 1 ? `${n} SEARCH AREAS ON MINIMAP` : 'SEARCH THE AMBER AREA · LISTEN FOR THE SIGNAL',
        3.2
      );
      this.sfx('intel_call', 0.55);
    });
    ctx.events.on('intel:secured', (e): void => {
      const credits = e.credits;
      this.banner.show('Intel Secured', `+${credits} CREDITS`, 3);
    });

    ctx.events.on('game:restart', (): void => {
      this.shop.hide(); // The restart owner hands control back.
      this.banner.clear();
      this.killfeed.clear();
      this.arcs.clear();
      this.hit.clear();
      this.clearPrompt();
    });

    // A HUD failure is a boot failure: main.ts keeps its native reload/error dialog.
    // Never start gameplay with an invisible HUD or a retired HTML fallback.
    const { PixiHud } = await import('./pixi-hud.ts');
    const { meta, minimapPng } = await ctx.get('models').worldPrefetch;
    this.pixiHud = await PixiHud.create(this.root, this.menu.root, ctx.get('render').renderer);
    await this.pixiHud.minimap.setTerrain(await minimapPng, meta.minimap, meta.bounds);
  }

  /* ------------------------------------------------------------- helpers -- */

  sfx(id: string, gain: number): void {
    this.ctx.get('audio').ui(id, gain);
  }

  setPrompt(p: PromptData, owner: unknown = null): void {
    // Cleanup must not erase a replacement prompt from another interaction.
    this.promptOwner = owner;
    this.prompt.set(p);
  }

  clearPrompt(owner: unknown = null): void {
    if (owner !== null && this.promptOwner !== owner) return;
    this.promptOwner = null;
    this.prompt.clear();
  }

  installStartGate(map: PlayableMap): void {
    this.startGate = new StartGate(this.ctx.engine, map);
  }

  _updateFps(): void {
    if (!this.ctx.config.showFps) {
      this.fpsText = '';
      this._fpsSince = null;
      return;
    }
    const now = performance.now();
    if (this._fpsSince === null) {
      this._fpsSince = now;
      this._fpsFrames = 0;
      return;
    }
    this._fpsFrames++;
    const elapsed = now - this._fpsSince;
    if (elapsed < 500) return;
    this.fpsText = `${Math.round((this._fpsFrames * 1000) / elapsed)} FPS`;
    this._fpsSince = now;
    this._fpsFrames = 0;
  }

  lateUpdate(dt: number, ctx: EngineContext): void {
    // Wall time, not scaled/clamped gameplay time: accurate through pause and hitches.
    this._updateFps();
    const t = ctx.time;
    const rawElapsed = Math.max(0, t.raw - this._lastRaw);
    const rawDt = clamp(rawElapsed, 0, 0.1);
    this._lastRaw = t.raw;
    this._shockAge += dt;
    this._updateBackdrop();
    // The native Start dialog exclusively owns waiting input/presentation.
    // Resume happens between frames; reveal only after normal active pose hooks.
    if (this.startGate && !this.startGate.afterPose()) {
      this.pixiHud?.setVisible(false);
      return;
    }
    const s = this.state;
    s.time = t.elapsed;

    // ---- pause -----------------------------------------------------------
    const playerDead = ctx.get('player').dead;
    const marketOpen = ctx.get('market').open;
    // The shop owns the pointer and the Escape key while it is open; resuming from it
    // clears pending input, so its Esc cannot also toggle this menu.
    if (ctx.input.enabled && !ctx.input.frozen && !playerDead && !marketOpen) {
      if (ctx.input.actionPressed('pause')) this.menu.toggle();
      // Losing pointer lock mid-match is the same intent as pressing Escape.
      else if (ctx.input.lockLost) this.menu.show();
    }
    this.menu.update(rawDt);
    this.gameOver.update(rawDt);
    this.shop.update(rawDt);
    // ---- external state --------------------------------------------------
    ctx.get('weapons').fillHud(s);
    ctx.peek('game')?.fillHud(s);
    ctx.get('market').fillHud(s);
    ctx.get('player').fillHud(s);

    // ---- camera basis ----------------------------------------------------
    const m = ctx.camera.matrixWorld.elements;
    let rx = m[0];
    let rz = m[2];
    let fx = -m[8];
    let fz = -m[10];
    const rl = Math.hypot(rx, rz) || 1;
    const fl = Math.hypot(fx, fz) || 1;
    rx /= rl;
    rz /= rl;
    fx /= fl;
    fz /= fl;
    const heading = (Math.atan2(fx, -fz) * 180) / Math.PI;

    // ---- widgets ---------------------------------------------------------
    const hudGoal = this.hudTarget * (this.menu.open || this.shop.active ? 0.15 : 1);
    this.hudVisible = damp(this.hudVisible, hudGoal, 10, rawDt);

    this.hit.update(dt);
    this.arcs.update(dt, rx, rz, fx, fz);
    this.health.update(dt, s);
    this.ammo.update(s, rawElapsed);
    this.killfeed.update(dt);
    if (this.scoreBar.visible) this.scoreBar.update(s);
    if (s.healing) {
      this.setPrompt(
        {
          key: HEAL_KEY,
          text: 'BANDAGING',
          sub: `${Math.max(0, s.bandages | 0)} LEFT`,
          progress: s.healProgress,
        },
        HEAL_PROMPT
      );
    } else this.clearPrompt(HEAL_PROMPT);
    this.prompt.update(dt);
    this.banner.update(dt);
    this.marketCountdown.update(rawDt, s.marketIn);

    this.compass.update(heading, dt);

    // ---- minimap ---------------------------------------------------------
    if (this.pixiHud) {
      const pos = ctx.get('player').position;
      this._mmState.x = pos.x;
      this._mmState.z = pos.z;
      this._mmState.heading = heading;
      this._mmState.fov = ctx.camera.fov;
      const ai = ctx.peek('ai');
      if (ai) this._mmState.blips = ai.getHudActors();
      const intel = this.ctx.peek('intel');
      const intelHud = intel?.getHudState();
      this._mmState.pulses = intelHud?.pulses ?? null;
      this._mmState.pulseTime = intelHud?.pulseTime ?? 0;
      this._mmState.playerY = ctx.get('player').feetPosition.y;
      this.pixiHud.setVisible(!ctx.engine.error);
      this.pixiHud.update(s, this.health, this._mmState, this.hudVisible, this);
    }
  }

  /** Blur and dim the game behind the overlays as they fade, and blur it after a blast. The
   * renderer does it: a CSS filter would copy and filter the whole canvas again. */
  private _updateBackdrop(): void {
    const { menu, shop, gameOver } = BACKDROPS;
    const m = this.menu.opacity,
      s = this.shop.shown,
      g = this.gameOver.opacity;
    const age = this._shockAge / SHOCK_BLUR.seconds;
    const shock = age >= 0 && age < 1 ? SHOCK_BLUR.radius * this._shock * (1 - age * age) : 0;
    this.ctx
      .get('render')
      .backdrop.value.set(
        Math.max(shock, menu.blur * m, shop.blur * s, gameOver.blur * g),
        lerp(1, menu.saturation, m) * lerp(1, shop.saturation, s) * lerp(1, gameOver.saturation, g),
        lerp(1, menu.brightness, m) * lerp(1, shop.brightness, s) * lerp(1, gameOver.brightness, g)
      );
  }

  resize(w: number, h: number): void {
    const k = hudScale(w, h);
    this.root.style.setProperty('--k', k.toFixed(4));
    this.pixiHud?.resize(w, h, k);
  }

  dispose(): void {
    this.startGate?.dispose();
    this.root.remove();
    removeStyles();
    // Last: a GPU cleanup failure must not skip native controls.
    this.shop.dispose();
    this.pixiHud?.dispose();
  }
}
