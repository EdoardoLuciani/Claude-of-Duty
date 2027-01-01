/** Recorded firearm/physical audio, spatialisation and mix.
 * Synthesis is intentional electronic/UI feedback, never missing-recording recovery.
 * Public playback is a no-op before graph startup; event contracts live in ARCHITECTURE.md.
 */

import { Line3, Vector3, type Vector3Like } from 'three';

import type { EngineContext, SystemId } from '../core/context.ts';
import type { AiCalloutKind, EngineEventMap, Gait, ReloadPhase } from '../core/events.ts';
import { hasOwn, isPlayerActor, isRecord } from '../core/guards.ts';
import { clamp, SPEED_OF_SOUND } from '../core/math.ts';
import { SESSION_MODE_POLICY } from '../core/playable-maps.ts';
import type { Rng } from '../core/rng.ts';
import type { SurfaceName } from '../physics/surfaces.ts';
import { Ambience } from './ambience.ts';
import { CalloutPlayer } from './callouts.ts';
import { CASING_BANK, COMBAT_MIX, dryBank, nearMissGain } from './combat.ts';
import { gain as mkGain, NoiseBank } from './dsp.ts';
import { ENVIRONMENT_KINDS, type EnvironmentKind } from './environment.ts';
import { EXPLOSION_MIX, explosionDistanceGain } from './explosions.ts';
import { intelSiren, uiSound } from './foley.ts';
import { HEAL_STROKES } from './healing.ts';
import { classifySpace, type SpaceWeights } from './ir.ts';
import { MISSILE_MIX, MissileVoice } from './missile.ts';
import { BUS_NAMES, type BusName, Mixer } from './mixer.ts';
import { TentRadio } from './music.ts';
import { FOLEY_MIX } from './physical.ts';
import { radioCue } from './radio.ts';
import type { ReactionKind } from './reactions.ts';
import { RELOAD_MIX } from './reloads.ts';
import { WeaponSampleBank } from './samples.ts';
import {
  defaultVolumes,
  loadVolumes,
  saveVolume,
  storeVolume,
  volumeGain,
  type VolumeKey,
  type VolumeSettings,
} from './settings.ts';
import { SpatialField } from './spatial.ts';
import type { AudioVoice, WeaponProfile } from './types.ts';
import {
  OWN_SUPPRESSED_GAIN,
  reportDistanceGain,
  resolveProfile,
  WEAPON_PROFILES,
} from './weapons.ts';

const _path = new Line3();
const _near = new Vector3();
const PROBE_RAYS = 9;
const PROBE_DIST = 40;
// Preserve overlapping full-length player report tails.
const DRY_SLOTS = 80;
// Native button clicks also cover keyboard activation inside input-isolating dialogs.
const GESTURES = ['pointerdown', 'mousedown', 'keydown', 'touchstart', 'wheel', 'click'];
/** An enemy boot is at the edge of the mix here, and gone by the fade below it. */
const AI_STEP_RANGE = 32;
const AI_STEP_FADE = 12;
/** Seconds an enemy counts as still firing after a round: within a burst, not between them. */
const ENEMY_FIRE_HOLD = 0.4;
const CALLOUT_BLOCK = { pause: 1, shop: 2, death: 4, error: 8 } as const;
/** The mix is balanced at this rate; the browser resamples to the device. Chromium's HRTF
 * panner gain rises with context rate, so a device-rate graph would lift every spatial
 * source against head-locked anchors. */
const CONTEXT_RATE = 48000;

interface AudioOptions {
  profile?: WeaponProfile | undefined;
  firstPerson?: boolean | undefined;
  miss?: number | undefined;
  gain?: number | undefined;
  surface?: SurfaceName | undefined;
  amount?: number | undefined;
  armourAbsorbed?: number | undefined;
  plateBreak?: boolean | undefined;
  gait?: Gait | undefined;
  level?: number | undefined;
  gear?: number | undefined;
  phase?: ReloadPhase | undefined;
  reloadWeapon?: string | undefined;
  dryWeapon?: string | undefined;
  bark?: ReactionKind;
  which?: EnvironmentKind;
  send?: number;
  maxDist?: number | undefined;
  noDelay?: boolean | undefined;
  extraDelay?: number | undefined;
  occlusion?: number | undefined;
  voice?: number | undefined;
}
interface DryVoice {
  node: AudioNode | null;
  send: AudioNode | null;
  end: number;
}
interface AudioBudget {
  impact: number;
  step: number;
  aiStep: number;
  whizz: number;
}
/** Cues played by name that leave the default bus: foley for play(), ui for ui(). */
const BUS_FOR: Partial<Record<string, BusName>> = {
  dryfire: 'weapons',
  market_equip: 'ui',
  intel_beep: 'ui',
  grenade_throw: 'foley',
};

function actorVoice(actor: unknown): number {
  return isRecord(actor) && typeof actor.id === 'number' ? actor.id | 0 : 0;
}

export class AudioSystem {
  declare tentRadio: TentRadio | null;
  declare ctx: EngineContext;
  declare rng: Rng;

  static readonly id = 'audio';
  static readonly deps: SystemId[] = [];

  running: boolean = false;
  actx: AudioContext | null = null;
  mixer: Mixer | null = null;
  field: SpatialField | null = null;
  ambience: Ambience | null = null;
  bank: NoiseBank | null = null;
  samples: WeaponSampleBank | null = null;
  private _disposed = false;
  /* preallocated scratch — update() allocates nothing */
  _probeDirs: Vector3[] = [];
  _probeHits: Float64Array = new Float64Array(PROBE_RAYS);
  _space: SpaceWeights = {
    tight: 0,
    room: 0,
    street: 0.35,
    tunnel: 0,
    open: 0.65,
  };
  _probeTimer: number = 0;
  _lastProbe: Vector3 = new Vector3(1e9, 0, 0);
  _origin: Vector3 = new Vector3();
  _whizzShots: Float64Array = new Float64Array(64);
  _whizzCursor: number = 0;
  /* dry (head-locked) voice bookkeeping */
  _dry: DryVoice[] = [];
  _dryCursor: number = 0;
  _intelOperating: boolean = false;
  _intelAlarm: ReturnType<typeof intelSiren> | null = null;
  /* per-frame rate limits */
  _budget: AudioBudget = { impact: 0, step: 0, aiStep: 0, whizz: 0 };
  _lastBarkTime: number = -99;
  /** Context time of the last player cue that enemy fire must not bury. */
  _enemyYieldAt: number = -99;
  /** Each shooting enemy's last round: context time and level at the listener. */
  _enemyFire: Map<unknown, { at: number; level: number }> = new Map();
  _lastReactionEnd: number = -99;
  _callouts: CalloutPlayer | null = null;
  _calloutBlocks: number = 0;
  _stance: string = 'stand';
  _ads: boolean = false;
  _gestureHandler: (() => void) | null = null;
  _missiles: Set<MissileVoice> = new Set();
  /** Player percentages; they outlive graph start/teardown, pause and restart. */
  volumes: VolumeSettings = defaultVolumes();

  constructor() {
    for (let i = 0; i < PROBE_RAYS - 1; i++) {
      const a = (i / (PROBE_RAYS - 1)) * Math.PI * 2;
      this._probeDirs.push(new Vector3(Math.cos(a), 0.06, Math.sin(a)));
    }
    this._probeDirs.push(new Vector3(0, 1, 0));

    for (let i = 0; i < DRY_SLOTS; i++) this._dry.push({ node: null, send: null, end: 0 });
  }

  async init(ctx: EngineContext): Promise<void> {
    this.ctx = ctx;
    this.rng = ctx.rng.fork();
    this.volumes = loadVolumes();
    this._wireEvents(ctx);

    // Web Audio needs a user gesture. Arm every plausible one; the first to
    // land builds the graph. Capture mode never gestures, so shots render in
    // silence and stay byte-identical.
    const kick = (): void => {
      this._disarmGesture();
      void this.start();
    };
    this._gestureHandler = kick;
    for (const ev of GESTURES) addEventListener(ev, kick, { passive: true });
  }

  _disarmGesture(): void {
    if (!this._gestureHandler) return;
    for (const ev of GESTURES) removeEventListener(ev, this._gestureHandler);
    this._gestureHandler = null;
  }

  /** Build the graph, once per session. Without Web Audio the game stays silent. */
  async start(): Promise<void> {
    try {
      const AC = (globalThis as Partial<typeof globalThis>).AudioContext;
      if (!AC) throw new Error('no AudioContext');
      const actx = new AC({ latencyHint: 'interactive', sampleRate: CONTEXT_RATE });
      this.actx = actx;

      await Mixer.prepare(actx);
      if (this.actx !== actx) return;

      // Preserve the shared deterministic noise used by finite synthesized events.
      this.bank = new NoiseBank(actx, this.rng.fork(), 9.6);
      const { survivalSystems: enemyCallouts } = SESSION_MODE_POLICY[this.ctx.config.mode];
      const samples = (this.samples = new WeaponSampleBank(actx));
      await samples.load(enemyCallouts);
      if (this.actx !== actx) return;
      const busVolumes: Partial<Record<BusName, number>> = {};
      for (const name of BUS_NAMES) busVolumes[name] = volumeGain(this.volumes[name]);
      const mixer = (this.mixer = new Mixer(actx, this.rng.fork(), {
        masterVolume: volumeGain(this.volumes.master),
        busVolumes,
      }));
      mixer.energyMix.onprocessorerror = (): void => {
        console.error('[audio] energy processor failed; disabling audio');
        this._teardown();
      };
      mixer.buildReverbs();
      this.field = new SpatialField(actx, mixer, this.ctx);
      // Keep the shared ambience RNG stream independent of callout availability.
      const calloutRng = this.rng.fork();
      if (enemyCallouts) this._callouts = new CalloutPlayer(actx, this.field, samples, calloutRng);
      this.ambience = new Ambience(this.rng.fork(), {
        distantVolley: (): void => this._distantVolley(),
        distantBoom: (): void => this._distantBoom(),
        oneShot: (): void => this._ambientOneShot(),
      });
      const tentRadio = (this.tentRadio = new TentRadio(actx, mixer));
      mixer.setSpace(this._space, 0.001);

      if (actx.state === 'suspended') await actx.resume();
      if (this.actx !== actx) return;
      this.running = true;
      // The shop may have opened while the graph was loading.
      if (this.ctx.get('market').open) {
        void tentRadio.start();
        mixer.setShopMix(true);
      }
      console.info(`[audio] online @ ${actx.sampleRate} Hz`);
    } catch (err) {
      if (this._disposed) return;
      console.warn('[audio] disabled:', err instanceof Error ? err.message : err);
      this._teardown();
    }
  }

  _teardown(): void {
    this._onIntelOperation({ active: false });
    this._callouts = null;
    this._stopMissiles(true);
    this.tentRadio?.dispose();
    // Closing takes a moment; cutting the output makes the silence immediate.
    this.mixer?.masterGain.disconnect();
    // The browser keeps a worklet node after close; its handler would keep the whole session.
    if (this.mixer) this.mixer.energyMix.onprocessorerror = null;
    void this.actx?.close();
    this.tentRadio = this.ambience = this.field = this.mixer = this.samples = this.bank = null;
    this.actx = null;
    this.running = false;
  }

  dispose(): void {
    this._disposed = true;
    this._disarmGesture();
    this._teardown();
  }

  update(dt: number, ctx: EngineContext): void {
    if (!this.running) return;
    const actx = this.actx!;
    if (actx.state === 'suspended') return; // tab hidden, or resume pending
    if (this._intelOperating && !this._intelAlarm) this._onIntelOperation({ active: true });

    /* ---- listener from the render camera ----------------------- */
    const cam = ctx.camera;
    cam.updateMatrixWorld();
    const e = cam.matrixWorld.elements;
    this.field!.setListener(e[12], e[13], e[14], -e[8], -e[9], -e[10], e[4], e[5], e[6]);

    /* ---- space probe ------------------------------------------- */
    this._probeTimer -= dt;
    const moved =
      Math.abs(e[12] - this._lastProbe.x) +
      Math.abs(e[13] - this._lastProbe.y) +
      Math.abs(e[14] - this._lastProbe.z);
    if (this._probeTimer <= 0 || moved > 1.6) {
      this._probeTimer = 0.45;
      this._lastProbe.set(e[12], e[13], e[14]);
      this._probeSpace(ctx, e[12], e[13], e[14]);
    }

    /* ---- subsystems -------------------------------------------- */
    this.mixer!.update(dt);
    this._callouts?.update();
    this.field!.update();
    for (const voice of this._missiles) if (voice.ended) this._missiles.delete(voice);
    this.ambience!.update(dt);

    /* ---- head-locked voice teardown ---------------------------- */
    const now = actx.currentTime;
    for (const d of this._dry) {
      if (!d.node || now < d.end) continue;
      d.node.disconnect();
      d.send?.disconnect();
      d.node = null;
      d.send = null;
    }

    /* ---- reset per-frame budgets ------------------------------- */
    const b = this._budget;
    b.impact = 0;
    b.step = 0;
    b.aiStep = 0;
    b.whizz = 0;
  }

  /** Start one missile motor in the existing tracked pool. */
  startMissile(position: Vector3Like): MissileVoice | null {
    if (!this.running || this.actx?.state !== 'running') return null;
    const field = this.field!;
    const dist = field.distanceTo(position);
    const emitter = field.acquire({
      x: position.x,
      y: position.y,
      z: position.z,
      bus: 'explosions',
      tracked: true,
      priority: MISSILE_MIX.priority,
      gain: MISSILE_MIX.gain,
      send: MISSILE_MIX.send,
    });
    if (!emitter) return null;
    const voice = new MissileVoice(
      this.actx,
      field,
      emitter,
      this.bank!,
      this.rng,
      this.actx.currentTime + dist / SPEED_OF_SOUND
    );
    this._missiles.add(voice);
    return voice;
  }

  _stopMissiles(immediate = false): void {
    for (const voice of this._missiles) {
      if (immediate) voice.dispose();
      else voice.stop();
    }
    if (immediate) this._missiles.clear();
  }

  _pauseMissiles(): void {
    for (const voice of this._missiles) voice.setPaused(true);
  }

  _probeSpace(ctx: EngineContext, x: number, y: number, z: number): void {
    const phys = ctx.get('physics');
    const hits = this._probeHits;
    const mask = phys.MASK.WORLD;
    const o = this._origin.set(x, y, z);
    // One probe direction per ray (PROBE_RAYS entries, built at boot).
    let i = 0;
    for (const dir of this._probeDirs) {
      const h = phys.raycast(o, dir, PROBE_DIST, mask);
      hits[i++] = h.hit ? h.distance : PROBE_DIST;
    }
    classifySpace(hits, PROBE_DIST, this._space);
    this.mixer!.setSpace(this._space, 0.4);
  }

  /**
   * Build a voice by name. `when` is absolute context time, `dist` is metres
   * from the listener — voices use it to rebalance their own layers.
   */
  _build(kind: string, when: number, dist: number, o: AudioOptions): AudioVoice {
    const actx = this.actx!,
      bank = this.bank!;
    const rng = this.rng;
    switch (kind) {
      case 'shot':
        return this.samples!.shot(o.profile ?? WEAPON_PROFILES.rifle, {
          when,
          distance: dist,
          firstPerson: o.firstPerson,
          level: o.level,
        });
      case 'whizz':
        return this.samples!.combat('whizz', rng, {
          when,
          level: COMBAT_MIX.whizzLevel * nearMissGain(o.miss) * (o.level ?? 1),
          send: COMBAT_MIX.whizzSend,
        });
      case 'dryfire':
        return this.samples!.combat(dryBank(o.dryWeapon), rng, {
          when,
          level: COMBAT_MIX.dryLevel * (o.level ?? 1),
          send: COMBAT_MIX.drySend,
        });
      case 'fire_selector':
        // Switch detent only; reuse the recorded mechanical click without static.
        return this.samples!.radio('fire_selector', rng, { when, level: o.level });
      case 'grenade_throw':
        return this.samples!.combat('grenade-throw', rng, {
          when,
          level: o.level,
          send: COMBAT_MIX.handlingSend,
        });
      case 'damage':
        return this.samples!.damage(rng, {
          when,
          amount: o.amount ?? 25,
          armourAbsorbed: o.armourAbsorbed ?? 0,
          plateBreak: o.plateBreak ?? false,
          level: o.level,
        });
      case 'impact':
        return this.samples!.impact(rng, { when, surface: o.surface, level: o.level });
      case 'step':
        return this.samples!.step(rng, {
          when,
          surface: o.surface,
          gait: o.gait,
          level: o.level,
          gear: o.gear,
        });
      case 'shell':
        return this.samples!.combat(
          CASING_BANK[o.surface ?? 'concrete'] ?? CASING_BANK.concrete,
          rng,
          {
            when,
            level: o.level,
            send: COMBAT_MIX.casingSend,
          }
        );
      case 'reload':
        return this.samples!.reload(o.reloadWeapon ?? '', o.phase, rng, {
          when,
          level: o.phase === 'pump' ? RELOAD_MIX.pumpLevel : RELOAD_MIX.level,
        });
      case 'grenade':
      case 'bomb':
        return this.samples!.explosion(kind, rng, {
          when,
          distance: dist,
          level: o.level,
        });
      case 'radio_open':
      case 'radio_strike':
      case 'intel_call': {
        const recorded = this.samples!.radio(kind, rng, { when, level: o.level });
        return radioCue(actx, bank, rng, kind, recorded, when, o.level);
      }
      case 'bodyfall':
        return this.samples!.fall(rng, { when, surface: o.surface, level: o.level });
      case 'market_buy':
        return this.samples!.supply(rng, { when, level: o.level });
      case 'market_equip':
        // The equipped gun's own action closing, dry like the other shop cues.
        return {
          ...this.samples!.reload(o.reloadWeapon ?? '', 'boltclose', rng, { when }),
          send: 0,
        };
      case 'cloth':
        return this.samples!.cloth(rng, { when, level: o.level });
      case 'heartbeat':
        return this.samples!.heartbeat({ when, level: o.level });
      case 'bark': {
        const voice = this.samples!.reaction(o.bark!, o.voice ?? 0, rng, { when, level: o.level });
        this._lastReactionEnd = Math.max(this._lastReactionEnd, voice.end);
        return voice;
      }
      case 'ambient':
        return this.samples!.environment(o.which!, rng, { when, level: o.level });
      default:
        if (hasOwn(HEAL_STROKES, kind))
          return this.samples!.heal(kind, rng, { when, level: o.level });
        return uiSound(actx, bank, rng, kind, { when, level: o.level });
    }
  }

  /**
   * Spatialised one-shot: propagation delay, occlusion, air absorption and the
   * reverb send. Returns false when the voice budget refused it.
   */
  _playAt(kind: string, at: Vector3Like, o: AudioOptions, bus: BusName, priority = 0.5): boolean {
    if (!this.running || this.actx!.state === 'suspended') return false;
    const actx = this.actx!,
      field = this.field!;
    const dist = field.distanceTo(at);
    if (dist > (o.maxDist ?? 320)) return false;
    const delay = o.noDelay ? 0 : dist / SPEED_OF_SOUND;
    const when = actx.currentTime + delay + (o.extraDelay ?? 0);
    const voice = this._build(kind, when, dist, o);
    const em = field.acquire({
      x: at.x,
      y: at.y,
      z: at.z,
      when,
      dist,
      bus,
      priority,
      // Selected presentation reference + fixed digital-bank energy matching.
      // The sample selector and correction share the same perspective rule.
      atten:
        kind === 'shot'
          ? reportDistanceGain(dist, o.profile ?? WEAPON_PROFILES.rifle)
          : kind === 'grenade' || kind === 'bomb'
            ? explosionDistanceGain(dist, kind)
            : undefined,
      send: voice.send,
      gain: o.gain ?? 1,
      occlusion: o.occlusion,
    });
    if (!em) {
      voice.node.disconnect();
      return false;
    }
    field.hold(em, voice.node, voice.end);
    return true;
  }

  /** Head-locked one-shot: own weapon, UI, player grunts, heartbeat. */
  _playDry(kind: string, o: AudioOptions, bus: BusName, send: number): boolean {
    if (!this.running || this.actx!.state === 'suspended') return false;
    const actx = this.actx!,
      mixer = this.mixer!;
    const voice = this._build(kind, actx.currentTime, 0, o);
    // Reuse the voice output at unity; it remains the teardown/steal handle.
    const level = o.gain ?? 1;
    const g = level === 1 ? voice.node : mkGain(actx, level);
    if (g !== voice.node) voice.node.connect(g);
    g.connect(mixer.bus(bus));
    let sendNode = null;
    const sendLevel = send * voice.send;
    if (sendLevel > 0.001) {
      sendNode = mkGain(actx, sendLevel);
      g.connect(sendNode);
      sendNode.connect(mixer.sendBus(bus));
    }
    // Claim a bookkeeping slot; steal the oldest if all are busy.
    let slot = null;
    for (let i = 0; i < this._dry.length; i++) {
      const idx = (this._dryCursor + i) % this._dry.length;
      if (!this._dry[idx].node) {
        slot = this._dry[idx];
        this._dryCursor = (idx + 1) % this._dry.length;
        break;
      }
    }
    if (!slot) {
      slot = this._dry[this._dryCursor];
      slot.node!.disconnect();
      slot.send?.disconnect();
      this._dryCursor = (this._dryCursor + 1) % this._dry.length;
    }
    slot.node = g;
    slot.send = sendNode;
    slot.end = voice.end + 0.05;
    return true;
  }

  play(kind: string, position: Vector3Like | null, opts: AudioOptions): boolean {
    const bus = BUS_FOR[kind] ?? 'foley';
    if (position) return this._playAt(kind, position, opts, bus);
    return this._playDry(kind, opts, bus, opts.send ?? 0.15);
  }

  ui(kind: string, level: number): boolean {
    return this._playDry(kind, { level }, BUS_FOR[kind] ?? 'ui', 0);
  }

  /** A casing landing: each recording holds the whole tumble, so play one per case. */
  playShell(position: Vector3Like, gain: number, surface: SurfaceName): boolean {
    return this._playAt('shell', position, { level: gain, surface, maxDist: 22 }, 'foley', 0.25);
  }

  /** Intent-correct nearby speech. Never invent a cue. */
  _callout(kind: AiCalloutKind, position: Vector3Like, voice: number): boolean {
    if (!this.running || this._calloutBlocks) return false;
    return this._callouts?.play(kind, position, voice) ?? false;
  }

  /** Nonverbal reaction to being hit: death always sounds, pain waits its turn. */
  _react(kind: ReactionKind, position: Vector3Like, voice: number): boolean {
    if (!this.running || this.actx!.state === 'suspended') return false;
    const now = this.actx!.currentTime;
    if (kind === 'hurt' && (now - this._lastBarkTime < 0.42 || now < this._lastReactionEnd))
      return false;
    this._lastBarkTime = now;
    const o = { bark: kind, voice, level: kind === 'hurt' ? 0.65 : 0.7 };
    const played = this._playAt('bark', position, o, 'voice', 0.85);
    if (played) this._callouts?.stop(voice);
    return played;
  }

  _blockCallouts(reason: number, blocked: boolean): void {
    if (blocked) {
      this._calloutBlocks |= reason;
      this._callouts?.stop();
    } else this._calloutBlocks &= ~reason;
  }

  /** Store and apply one player percentage; live voices follow immediately. */
  setVolume(key: VolumeKey, percent: number): void {
    if (!storeVolume(this.volumes, key, percent)) return;
    const value = this.volumes[key];
    if (key === 'master') this.mixer?.setMasterVolume(volumeGain(value));
    else this.mixer?.setBusVolume(key, volumeGain(value));
  }

  saveVolume(key: VolumeKey): void {
    saveVolume(this.volumes, key);
  }

  _onIntelOperation(e: { active?: boolean }): void {
    this._intelOperating = e.active === true;
    if (!this._intelOperating) {
      this._intelAlarm?.stop();
      this._intelAlarm = null;
      return;
    }
    const actx = this.actx!;
    if (this._intelAlarm || !this.running || actx.state === 'suspended') return;
    this._intelAlarm = intelSiren(actx);
    // Work is within arm's reach; keep the warning above gunfire/foley ducking.
    this._intelAlarm.node.connect(this.mixer!.bus('ui'));
  }

  _wireEvents(ctx: EngineContext): void {
    const ev = ctx.events;
    ev.on('weapon:fire', (p): void => this._onFire(p));
    ev.on('weapon:reload', (p): void => this._onReload(p));
    ev.on('bullet:impact', (p): void => this._onImpact(p));
    ev.on('bullet:segment', (p): void => this._onBulletSegment(p));
    ev.on('explosion', (p): void => this._onExplosion(p));
    ev.on('player:footstep', (p): void => this._onFootstep(p));
    ev.on('ai:footstep', (p): void => this._onAiFootstep(p));
    ev.on('player:land', (p): void => this._onLand(p));
    ev.on('player:state', (p): void => this._onPlayerState(p));
    ev.on('damage:dealt', (p): void => this._onDamageDealt(p));
    ev.on('damage:taken', (p): void => this._onDamageTaken(p));
    // Head-locked warning: keep it above the gunfire ducking on the foley bus.
    ev.on('player:heartbeat', (p): boolean =>
      this._playDry('heartbeat', { level: Math.min(0.5, 0.12 + p.strength * 0.65) }, 'ui', 0)
    );
    ev.on('actor:death', (p): void => this._onDeath(p));
    ev.on('ai:bark', (p): boolean => this._callout(p.kind, p.position, p.voice ?? 0));
    ev.on('intel:operation', (e): void => this._onIntelOperation(e));
    const stopIntel = (): void => this._onIntelOperation({ active: false });
    ev.on('game:restart', (): void => {
      stopIntel();
      this._lastReactionEnd = -99;
      this._lastBarkTime = -99;
      this._callouts?.reset();
      this._calloutBlocks &= CALLOUT_BLOCK.pause | CALLOUT_BLOCK.error;
      this._stopMissiles();
      this.mixer?.resetHearing();
    });
    ev.on('player:death', (): void => {
      stopIntel();
      this._blockCallouts(CALLOUT_BLOCK.death, true);
    });
    ev.on('engine:error', (): void => {
      stopIntel();
      this._blockCallouts(CALLOUT_BLOCK.error, true);
      this._stopMissiles(true);
      this.tentRadio?.stop();
    });
    ev.on('ui:pause', (e): void => {
      this._blockCallouts(CALLOUT_BLOCK.pause, e.paused);
      if (e.paused) {
        stopIntel();
        this._pauseMissiles();
      }
    });
    ev.on('market:open', (): void => {
      this._blockCallouts(CALLOUT_BLOCK.shop, true);
      stopIntel();
      this._pauseMissiles();
      if (!this.running) return;
      void this.tentRadio?.start();
      this.mixer?.setShopMix(true);
    });
    ev.on('market:close', (): void => {
      this._blockCallouts(CALLOUT_BLOCK.shop, false);
      this.tentRadio?.stop();
      this.mixer?.setShopMix(false);
    });
  }

  _onFire(p: EngineEventMap['weapon:fire']): void {
    if (!this.running) return;
    const mixer = this.mixer!;
    const w = p.weapon;
    const name = typeof w === 'string' ? w : (w?.audio ?? w?.id);
    const suppressed = typeof w === 'object' && w?.muzzleGas === 'trapped';
    const profile = resolveProfile(name, suppressed);
    if (!profile) return;

    if (isPlayerActor(p.actor)) {
      // The complete recording owns its action and decay; no additional body or reverb.
      this._playDry(
        'shot',
        { profile, firstPerson: true, level: suppressed ? OWN_SUPPRESSED_GAIN : 1 },
        'weapons',
        0
      );
      if (suppressed) this._enemyYieldAt = this.actx!.currentTime;
      mixer.duck(0.55, 0.1, 'weapons');
    } else {
      const dist = this.field!.distanceTo(p.origin);
      const occlusion = this.field!.occlusionAt(p.origin.x, p.origin.y, p.origin.z);
      // A solid wall takes about 20 dB off a report, counting the highs it muffles.
      const level = reportDistanceGain(dist) * (1 - 0.9 * occlusion);
      const gain = this._shareEnemyFire(p.actor, level);
      this._playAt('shot', p.origin, { profile, gain, occlusion }, 'weapons', 0.95);
      mixer.duck(clamp(0.5 - dist * 0.004, 0.12, 0.5), 0.08, 'weapons');
    }
  }

  /** Enemies firing together share the loudness of one, or a squad buries the player's gun. They
   * also give way to a suppressed player gun and to hits on the player.
   * Louder rifles count fully and fainter ones less, so the clearest threat stays on top. */
  _shareEnemyFire(actor: unknown, level: number): number {
    const now = this.actx!.currentTime;
    let others = 0;
    for (const [shooter, last] of this._enemyFire) {
      if (now - last.at > ENEMY_FIRE_HOLD) this._enemyFire.delete(shooter);
      else if (shooter !== actor) others += Math.min(1, (last.level / level) ** 2);
    }
    const own = this._enemyFire.get(actor);
    if (own) {
      own.at = now;
      own.level = level;
    } else this._enemyFire.set(actor, { at: now, level });
    const yielding = now - this._enemyYieldAt <= ENEMY_FIRE_HOLD ? 0.5 : 1;
    return yielding / Math.sqrt(1 + others);
  }

  _onReload(p: EngineEventMap['weapon:reload']): void {
    if (!this.running) return;
    const w = p.weapon;
    const options = {
      phase: p.phase,
      reloadWeapon: typeof w === 'string' ? w : (w?.id ?? ''),
    };
    if (p.position) {
      this._playAt('reload', p.position, options, 'foley', 0.6);
    } else {
      this._playDry('reload', options, 'foley', 0.22);
    }
  }

  _onImpact(p: EngineEventMap['bullet:impact']): void {
    if (!this.running) return;
    const field = this.field!;
    if (p.exit) return; // only the entry side gets a sound
    // Player contact precedes armour/health resolution. damage:taken owns the
    // immediate headlocked feedback, including armour-only hits; never double it.
    if (isPlayerActor(p.actor)) return;
    if (this._budget.impact++ > 4) return;
    const pt = p.point;
    const dist = field.distanceTo(pt);
    if (dist > 90) return;
    this._playAt(
      'impact',
      pt,
      {
        surface: p.surface,
        level: clamp(p.damage / 34, 0.35, 1.5),
      },
      'foley',
      0.55
    );
    // Only reached bullet:segment flight owns the whizz, not a nearby wall
    // contact (including the player's own rounds). Never duplicate the pass.
  }

  _onBulletSegment(p: EngineEventMap['bullet:segment']): void {
    if (!this.running) return;
    const lp = this.field!.listenerPos;
    if (isPlayerActor(p.shooter)) return;
    if (p.shot && this._whizzShots.includes(p.shot)) return;
    // Closest approach of the trajectory to the listener.
    if (p.from.distanceToSquared(p.to) < 1e-6) return;
    const near = _path.set(p.from, p.to).closestPointToPoint(lp, true, _near);
    const miss = near.distanceTo(lp);
    if (miss > 5) return;
    if (p.from.distanceTo(lp) < 3) return; // our own muzzle
    if (this._budget.whizz++ > 2) return;
    if (p.shot) this._whizzShots[this._whizzCursor++ % this._whizzShots.length] = p.shot;
    this._playAt('whizz', near, { miss, noDelay: true }, 'foley', 0.75);
  }

  _onExplosion(p: EngineEventMap['explosion']): void {
    if (!this.running) return;
    const field = this.field!,
      mixer = this.mixer!;
    const pos = p.position;
    const dist = field.distanceTo(pos);
    this._playAt(p.kind, pos, { gain: EXPLOSION_MIX.gain[p.kind] }, 'explosions', 1);
    // Only as deep as the blast is loud here, so a distant one leaves the mix alone.
    mixer.duck(0.85 * explosionDistanceGain(dist, p.kind), 0.35, 'explosions');
    // Let the pressure crack arrive before hearing damage muffles the world.
    // Starting both together buried the explosion while the tinnitus bypassed it.
    const near = clamp(1 - dist / EXPLOSION_MIX.concussion[p.kind], 0, 1);
    if (near > 0.1) {
      mixer.concuss(Math.pow(near, 1.4), dist / SPEED_OF_SOUND + 0.2, 0.045);
    }
  }

  _onFootstep(p: EngineEventMap['player:footstep']): void {
    if (!this.running) return;
    if (this._budget.step++ > 3) return;
    const { position: pos, stance } = p;
    const gait = stance === 'crouch' || stance === 'prone' ? 'crouch' : p.running ? 'run' : 'walk';
    this._playAt(
      'step',
      pos,
      {
        surface: p.surface,
        gait,
        level: FOLEY_MIX.ownStep[gait],
      },
      'foley',
      0.4
    );
  }

  /**
   * An enemy's boot: culled by distance before anything is built, faded out at
   * the far edge so a man walking away does not cut out mid-stride, and rationed
   * so a squad that starts walking together cannot eat the emitter pool.
   */
  _onAiFootstep(p: EngineEventMap['ai:footstep']): void {
    if (!this.running) return;
    const field = this.field!;
    const pos = p.position;
    const dist = field.distanceTo(pos);
    if (dist > AI_STEP_RANGE) return;
    if (this._budget.aiStep++ > 2) return;
    this._playAt(
      'step',
      pos,
      {
        surface: p.surface,
        gait: p.gait,
        level: FOLEY_MIX.enemyStep * clamp((AI_STEP_RANGE - dist) / AI_STEP_FADE, 0, 1),
      },
      'foley',
      0.3
    );
  }

  _onLand(p: EngineEventMap['player:land']): void {
    if (!this.running) return;
    const pos = p.position;
    const v = Math.abs(p.velocity);
    this._playAt(
      'step',
      pos,
      {
        surface: p.surface,
        gait: 'land',
        level: clamp(v / 7, 0.35, 1.7),
        gear: 1,
      },
      'foley',
      0.7
    );
    // Landing gear is already part of this composite; do not add a second rustle.
  }

  _onPlayerState(p: EngineEventMap['player:state']): void {
    if (!this.running) return;
    if (p.stance !== this._stance) {
      this._stance = p.stance;
      this._playDry('cloth', { level: 0.7 }, 'foley', 0.12);
    }
    if (p.ads !== this._ads) {
      this._ads = p.ads;
      this._playDry('cloth', { level: 0.4 }, 'foley', 0.1);
    }
  }

  _onDamageDealt(p: EngineEventMap['damage:dealt']): void {
    if (!this.running) return;
    // "Damage dealt TO p.target" — `ai` also uses this for rounds that hit the
    // player, and a hitmarker tick for being shot at is backwards. Incoming
    // damage is handled by _onDamageTaken.
    if (isPlayerActor(p.target)) return;
    this.ui(p.headshot ? 'headshot' : 'hitmarker', 1);
    if (p.killed) this.ui('kill', 1);
    else if (p.point && p.target && this.rng.float() < 0.3) {
      this._react('hurt', p.point, actorVoice(p.target));
    }
  }

  _onDamageTaken(p: EngineEventMap['damage:taken']): void {
    if (!this.running) return;
    const amount = Math.max(0, p.amount);
    const armourAbsorbed = Math.max(0, p.armourAbsorbed);
    if (amount === 0 && armourAbsorbed === 0) return;
    // Subjective bodily damage (also explosions), not another literal gunshot.
    // UI is deliberately unducked/unmuffled; one composite has no propagation
    // or room send. A break already includes its plate/gear contact.
    this._playDry('damage', { amount, armourAbsorbed, plateBreak: p.plateBreak }, 'ui', 0);
    this._enemyYieldAt = this.actx!.currentTime;
    this.mixer!.duck(0.6, 0.15, 'ui');
  }

  _onDeath(p: EngineEventMap['actor:death']): void {
    this._callouts?.forget(actorVoice(p.actor));
    if (!this.running) return;
    const pt = p.point;
    this._react('death', pt, actorVoice(p.actor));
    const phys = this.ctx.get('physics');
    const ground = phys.raycastCoords(pt.x, pt.y + 0.5, pt.z, 0, -1, 0, 4, phys.MASK.WORLD);
    this._playAt(
      'bodyfall',
      pt,
      {
        surface: ground.hit ? ground.surface : 'concrete',
        extraDelay: 0.45 + this.rng.range(0, 0.4),
      },
      'foley',
      0.6
    );
  }

  /** A burst of gunfire a long way off, with correct propagation delay. */
  _distantVolley(): void {
    const rng = this.rng;
    const lp = this.field!.listenerPos;
    const a = rng.range(0, Math.PI * 2);
    const d = rng.range(70, 240);
    const at = {
      x: lp.x + Math.cos(a) * d,
      y: lp.y + rng.range(-2, 6),
      z: lp.z + Math.sin(a) * d,
    };
    const profile = rng.pick([
      WEAPON_PROFILES.ak,
      WEAPON_PROFILES.rifle,
      WEAPON_PROFILES.lmg,
      WEAPON_PROFILES.sniper,
    ]);
    const rounds = 1 + ((rng.u32() % 6) | 0);
    const rate = rng.range(0.075, 0.13);
    for (let i = 0; i < rounds; i++) {
      this._playAt(
        'shot',
        at,
        {
          profile,
          extraDelay: i * rate * rng.range(0.9, 1.1),
          maxDist: 400,
          gain: 0.7,
          occlusion: 0, // it is over the rooftops, not through them
        },
        'weapons',
        0.2
      );
    }
  }

  _distantBoom(): void {
    const rng = this.rng;
    const lp = this.field!.listenerPos;
    const a = rng.range(0, Math.PI * 2);
    const d = rng.range(120, 330);
    this._playAt(
      'bomb',
      { x: lp.x + Math.cos(a) * d, y: lp.y + rng.range(0, 8), z: lp.z + Math.sin(a) * d },
      {
        maxDist: 400,
        occlusion: 0,
        // Distant environmental punctuation, not a second foreground blast.
        gain: 0.1,
      },
      'explosions',
      0.25
    );
  }

  _ambientOneShot(): void {
    const rng = this.rng;
    const lp = this.field!.listenerPos;
    const which = rng.pick(ENVIRONMENT_KINDS);
    const far = which === 'heli' || which === 'siren';
    const d = far ? rng.range(90, 260) : rng.range(14, 90);
    const a = rng.range(0, Math.PI * 2);
    this._playAt(
      'ambient',
      {
        x: lp.x + Math.cos(a) * d,
        y: lp.y + rng.range(-1, which === 'heli' ? 28 : 5),
        z: lp.z + Math.sin(a) * d,
      },
      {
        which,
        level: rng.range(0.55, 1),
        maxDist: 400,
        // Random points mostly land behind walls, which would mute every one of these.
        occlusion: 0,
      },
      'ambience',
      0.15
    );
  }
}
