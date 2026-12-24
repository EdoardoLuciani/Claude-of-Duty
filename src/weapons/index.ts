import * as THREE from 'three';

import { bindingLabel } from '../core/bindings.ts';
import type { EngineContext, EngineSystems, SystemId } from '../core/context.ts';
import type { ReloadPhase } from '../core/events.ts';
import { disposeGLTFLoader, prefetchGLTFs } from '../core/gltf-loader.ts';
import {
  clearGrenades,
  GRENADE_DAMAGE,
  GRENADE_FUSE,
  GRENADE_RADIUS,
  type LiveGrenade,
  updateGrenades,
} from '../core/grenades.ts';
import { isRecord } from '../core/guards.ts';
import { clamp, DEG } from '../core/math.ts';
import type { Rng } from '../core/rng.ts';
import { AMMO_PICKUP_URL, AmmoPickups } from './ammo-pickups.ts';
import { ARMS_URL } from './arm-asset.ts';
import {
  type AttachmentConfig,
  BASE_ATTACHMENTS,
  buildDef,
  isAttachmentConfig,
  RAIL_MODULES,
  resolveShotRecoil,
  type ShotRecoil,
  SLOTS,
} from './attachment-rules.ts';
import {
  ATTACHMENT_URLS,
  type AttachmentAssets,
  configureWeaponAttachments,
  hasAttachmentAssets,
  loadAttachments,
  releaseInstance,
  slotVisuals,
} from './attachments.ts';
import { ProjectileSim } from './ballistics.ts';
import {
  isWeaponId,
  RECOIL,
  shotInterval,
  STANCE_BRACE,
  SWAY_MODS,
  WEAPON_DEFS,
  WEAPON_IDS,
} from './defs.ts';
import type { WeaponDef, WeaponId, WeaponMode } from './defs.ts';
import { WeaponFlashlight } from './flashlight.ts';
import { HandEquipment } from './hand-equipment.ts';
import { createWeaponInspection } from './inspection.ts';
import { DESIGNATOR, WeaponLaser } from './laser.ts';
import { loadWeapon, WEAPON_URLS } from './loaders.ts';
import { ReticleMaterials } from './materials-tsl.ts';
import { GRENADE_URL, loadProp, MISSILE_URL, type PropAsset } from './prop-mesh.ts';
import { RADIO_REQUESTS, RADIO_URL } from './radio-mesh.ts';
import type { ViewState, WeaponEntry, WeaponModelRecord, WeaponState } from './runtime-types.ts';
import { Viewmodel } from './viewmodel.ts';
import type { ViewModel } from './viewmodel.ts';

/** Supplies the player holds or picks up as a model. */
export type SupplyModelId = 'ammo' | 'grenade' | 'bandage' | 'strike';
const GRENADES_PER_LIFE = 2;
const GRENADES_MAX = 6; // bought at the market, +1 per pack
const SLOT_IDS = [
  ...WEAPON_IDS.filter((id): boolean => WEAPON_DEFS[id].slot === 'primary'),
  ...WEAPON_IDS.filter((id): boolean => WEAPON_DEFS[id].slot === 'secondary'),
];
const STARTING_SPARES = 2;
const MAX_SPARES = 4;
const byFullest = (a: number, b: number): number => b - a;
/** Catch-up bound for held AUTO/BURST fire within one frame. The engine clamps
 *  dt to 0.1 s, which needs at most two 1100 rpm rounds; due rounds beyond the
 *  bound are dropped rather than banked into later frames. */
const MAX_SHOTS_PER_FRAME = 3;
/** Missile strikes: bought at the market, up to 3 charges. */
const STRIKES_PER_LIFE = 0;
const STRIKES_MAX = 3;
/** Reach of the radio's marking laser: past the far corner of the map. */
const DESIGNATOR_RANGE = 300;
/** Lift off the marked surface, so that surface doesn't shield the blast. */
const MARK_CLEARANCE = 0.1;
const GRENADE_SPEED = 15; // m/s — SHORT throw keeps roughly today's reach
const GRENADE_LONG_SPEED = 30; // m/s — LONG throw, over double the reach
const GRENADE_SHORT_UP = 1.2; // vertical bias (m/s) of the short toss
const GRENADE_LONG_UP = 2.6; // vertical bias (m/s) — a lofted arc, not a laser

interface AmmoSnapshot {
  /** Rounds available in the weapon, including its chamber. */
  mag: number;
  inMag: number;
  chambered: boolean;
  reserve: number;
  magSize: number;
  total: number;
  empty: boolean;
}

type WeaponPoseState = Required<ViewState>;
interface WeaponHudState {
  name: string;
  mode: WeaponMode;
  spares: readonly number[];
  /** Index of the spare the next reload draws from. */
  nextSpare: number;
  loadedRounds: number;
  magSize: number;
  reloading: boolean;
  magazineOut: boolean;
  reloadProgress: number;
  lethalCount: number;
  cooking: boolean;
  grenadeEquipped: boolean;
  /** Switch state; null when the held weapon doesn't have that emitter. */
  flashlight: boolean | null;
  laser: boolean | null;
}
interface WeaponStats {
  tris: number;
  drawCalls: number;
  live: number;
  fired: number;
}
/** Seconds a dropped magazine stays in the world; also its debris body lifetime. */
const DROPPED_MAG_LIFETIME = 22;
interface DroppedMagazine {
  group: THREE.Object3D;
  body: ReturnType<EngineSystems['physics']['spawnDebris']> | null;
  until: number;
}

/** Boot-only: start every asset weapon init and its deferred mounts load (claimed in init). */
export function prefetchWeaponAssets(): void {
  prefetchGLTFs([
    ARMS_URL,
    ...WEAPON_URLS,
    ...ATTACHMENT_URLS,
    GRENADE_URL,
    RADIO_URL,
    MISSILE_URL,
    AMMO_PICKUP_URL,
  ]);
}

/** Weapons, loadout, handling, authored animation and timed projectile flight.
 * Asset adapters own meshes/mechanisms; shared arms and viewmodel own IK and procedural motion.
 * Fire-mode changes require a fresh press; missed releases while paused must not retain the latch.
 * Physics publishes reached bullet paths and damage. Payloads and ownership: ARCHITECTURE.md.
 */
export class WeaponSystem {
  declare ctx: EngineContext;
  declare rng: Rng;
  mats: ReticleMaterials = new ReticleMaterials();
  private _viewmodel: ViewModel | null = null;
  private _sim: ProjectileSim | null = null;
  private _pickups: AmmoPickups | null = null;
  get viewmodel(): ViewModel {
    if (!this._viewmodel) throw new Error('[weapons] viewmodel not initialized');
    return this._viewmodel;
  }
  set viewmodel(value: ViewModel | null) {
    this._viewmodel = value;
  }
  get sim(): ProjectileSim {
    if (!this._sim) throw new Error('[weapons] projectiles not initialized');
    return this._sim;
  }
  set sim(value: ProjectileSim | null) {
    this._sim = value;
  }
  get pickups(): AmmoPickups {
    if (!this._pickups) throw new Error('[weapons] pickups not initialized');
    return this._pickups;
  }
  set pickups(value: AmmoPickups | null) {
    this._pickups = value;
  }
  private get grenadeAsset(): PropAsset {
    if (!this._grenadeAsset) throw new Error('[weapons] M67 asset not ready');
    return this._grenadeAsset;
  }
  private _attachments: AttachmentAssets = {};
  private _laser: WeaponLaser | null = null;
  _flashlight: WeaponFlashlight | null = null;
  _restTask: Promise<void> | null = null;
  declare player: EngineSystems['player'] | null;
  declare fx: EngineSystems['fx'] | null;
  declare physics: EngineSystems['physics'];
  declare audio: EngineSystems['audio'] | null;
  declare ui: EngineSystems['ui'] | null;
  declare _off: Array<() => void>;
  declare stats: WeaponStats;
  _magPools: Map<WeaponId, DroppedMagazine[]> = new Map();
  declare _tubeLoop: boolean;
  _debugFrame: number = 0;
  declare _scriptFrames: number[] | null;
  declare radioSys: EngineSystems['radio'] | null;

  static readonly id = 'weapons';
  static readonly deps: SystemId[] = ['materials', 'physics', 'models'];

  states: Map<WeaponId, WeaponState> = new Map();
  /** One primary plus one secondary; the player starts with the pistol only. */
  owned: Set<WeaponId> = new Set(['pistol']);
  activeId: WeaponId = 'pistol';
  debugMode: string | null = null;
  disabled: boolean = false;
  _fireTimer: number = 0;
  _burstLeft: number = 0;
  _burstCooldown: number = 0;
  /** Mode-change latch: the new mode needs a fresh trigger press. */
  _triggerLatched: boolean = false;
  /** Between the active reload clip's `magout` and `magin` beats. */
  _magazineOut = false;
  _sinceShot: number = 10;
  _switchTo: WeaponId | null = null;
  _muzzle: THREE.Vector3 = new THREE.Vector3();
  _dir: THREE.Vector3 = new THREE.Vector3();
  _right: THREE.Vector3 = new THREE.Vector3();
  _up: THREE.Vector3 = new THREE.Vector3();
  _tmp: THREE.Vector3 = new THREE.Vector3();
  _baseDir: THREE.Vector3 = new THREE.Vector3();
  _disc: { x: number; y: number } = { x: 0, y: 0 };
  _shotRecoil: ShotRecoil = { push: 0, travel: 0, rise: 0 };
  private _shotSpec: {
    origin: THREE.Vector3;
    dir: THREE.Vector3;
    speed: number;
    damage: number;
    penetration: number;
    dragK: number;
    maxRange: number;
    weapon: WeaponDef;
    tracer: boolean;
    pellet: number;
  } = {
    origin: new THREE.Vector3(),
    dir: new THREE.Vector3(),
    speed: 0,
    damage: 0,
    penetration: 0,
    dragK: 0,
    maxRange: 0,
    weapon: WEAPON_DEFS.rifle,
    tracer: false,
    pellet: 0,
  };
  _firePayload: {
    actor: EngineSystems['player'] | null;
    weapon: WeaponDef;
    origin: THREE.Vector3;
    dir: THREE.Vector3;
    seed: number;
  } = {
    actor: null,
    weapon: WEAPON_DEFS.rifle,
    origin: new THREE.Vector3(),
    dir: new THREE.Vector3(),
    seed: 0,
  };
  _reloadPayload: { weapon: WeaponDef; phase: ReloadPhase } = {
    weapon: WEAPON_DEFS.rifle,
    phase: 'start',
  };
  // `weapon:shell` carries the canonical { position, velocity } plus the real
  // case dimensions and a spin, so fx can size and tumble the brass instead of
  // guessing: a 9x19 case is less than half the length of a 5.56x45 one.
  _shellPayload: {
    position: THREE.Vector3;
    velocity: THREE.Vector3;
    weapon: WeaponDef;
    fxClass: string;
    caseLen: number;
    caseRadius: number;
    spin: number;
  } = {
    position: new THREE.Vector3(),
    velocity: new THREE.Vector3(),
    weapon: WEAPON_DEFS.rifle,
    fxClass: 'rifle',
    caseLen: 0.0446,
    caseRadius: 0.00495,
    spin: 0,
  };
  /** Rounds fired since the last lateUpdate; `_shotSeeds[i]` is round i's seed.
   *  The seed slots are reused, so a firing frame allocates nothing. */
  _pendingShots: number = 0;
  _shotSeeds: number[] = [];
  // Deferred shell ejections (a case leaves the port a few ms after the shot).
  _shellQueue: Array<{ t: number; weapon: WeaponId | null }> = [];
  _droppedMags: DroppedMagazine[] = [];
  _grenades: LiveGrenade[] = [];
  private _grenadeAsset: PropAsset | null = null;
  private _missileAsset: PropAsset | null = null;
  grenades: number = GRENADES_PER_LIFE;
  private readonly _hands = new HandEquipment();
  /** Highlighted LCD request row; 0 is the missile strike. */
  _radioCursor: number = 0;
  strikes: number = STRIKES_PER_LIFE;
  /** Point just clear of the surface under the radio's laser spot, while it has one. */
  readonly _mark: THREE.Vector3 = new THREE.Vector3();
  _marked = false;
  private _marking = false;
  _throwPos: THREE.Vector3 = new THREE.Vector3();
  _state: WeaponPoseState = {
    ads: false,
    sprint: false,
    lowReady: false,
    speed: 0,
    airborne: false,
    empty: false,
    magazineLoaded: true,
    remainingRounds: 0,
    steadiness: 1,
  };
  // Preallocated HUD snapshot handed to `ui` (see getHudState).
  _hudState: WeaponHudState = {
    name: '',
    mode: 'auto',
    spares: [],
    nextSpare: 0,
    loadedRounds: 0,
    magSize: 0,
    reloading: false,
    magazineOut: false,
    reloadProgress: 0,
    lethalCount: GRENADES_PER_LIFE,
    cooking: false,
    grenadeEquipped: false,
    flashlight: null,
    laser: null,
  };

  constructor() {
    for (let i = 0; i < 8; i++) {
      this._shellQueue.push({ t: -1, weapon: null });
    }
  }

  async init(ctx: EngineContext): Promise<void> {
    this.ctx = ctx;
    this.rng = ctx.rng.fork();
    this.physics = ctx.get('physics');
    this._sim = new ProjectileSim(ctx);
    this._viewmodel = new Viewmodel(ctx, this.mats);
    const renderer = ctx.get('render').renderer;
    // Arms parse first in the shared queue; weapons mount once their skins are bound.
    const arms = this.viewmodel.loadArms(renderer);
    // The renderer owns world/local illumination, including the view IBL budget.
    this.viewmodel.onClipEvent = (name, clip): void => this._onClipEvent(name, clip);

    const t0 = performance.now();
    for (const id of WEAPON_IDS) this.states.set(id, this._makeState(id));
    const spawn = [...this.owned];
    const rest = WEAPON_IDS.filter((id): boolean => !this.owned.has(id));
    let tris = 0;
    const load = (id: WeaponId): Promise<WeaponModelRecord> => loadWeapon(id, renderer);
    // Attachments load alongside the spawn weapons. A failed asset only makes that
    // attachment unavailable; the base weapons and their irons remain usable.
    this._laser = new WeaponLaser(ctx.scene);
    this._flashlight = new WeaponFlashlight(ctx.scene, ctx.config.q.shadowMapSize);
    // Stored before init settles (see catch) so dispose() releases them even if a spawn weapon fails.
    const attachments = loadAttachments(renderer).then((assets): void => {
      this._attachments = assets;
    });
    const grenade = loadProp(renderer, GRENADE_URL, 'MESH_grenade', 'MESH_pin').then(
      (asset): void => {
        this._grenadeAsset = asset;
        const [pin] = asset.extras;
        const held = asset.instantiate();
        held.frustumCulled = false; // like the other first-person meshes
        pin.frustumCulled = false;
        this.viewmodel.grenade.add(held);
        this.viewmodel.seatGrenadePin(pin);
      }
    );
    const missile = loadProp(renderer, MISSILE_URL, 'MESH_missile').then((asset): void => {
      this._missileAsset = asset;
    });
    const radio = this.viewmodel.loadRadio(renderer);
    const mounts = Promise.all([Promise.all(spawn.map(load)), attachments, arms]).then(
      ([records]): void => {
        for (let i = 0; i < spawn.length; i++) {
          tris += this.viewmodel.addWeapon(
            records[i],
            this._requireState(spawn[i]).def,
            this._requireState(spawn[i]).attachments,
            this._attachments
          ).tris;
        }
      }
    );
    // Queue pickup parsing after the spawn weapons, but fetch its bytes alongside theirs.
    const pickups = AmmoPickups.load(this, renderer).then((pool): void => {
      this._pickups = pool;
    });
    const startup = [mounts, attachments, grenade, missile, radio, pickups];
    try {
      await Promise.all(startup);
      this._restTask = (async (): Promise<void> => {
        try {
          await this._mountRest(rest, load);
        } finally {
          await disposeGLTFLoader(renderer);
        }
      })();
    } catch (error) {
      // Finish mounting/claiming successful loads before teardown.
      await Promise.allSettled(startup);
      await disposeGLTFLoader(renderer);
      throw error;
    }
    this.viewmodel.setActive(this.activeId);
    this.viewmodel.play('draw');

    // Player hooks (all optional: the viewmodel works standalone).
    this.player = ctx.peek('player');
    this.fx = ctx.peek('fx');
    this.audio = ctx.peek('audio');
    this.ui = ctx.peek('ui');
    this._off = [];
    const armBlood = this.viewmodel.armAsset.blood;
    armBlood.setHealthFraction(this.player?.health.fraction ?? 1);
    // Health snapshots already account for armour absorption and actual healing.
    this._off.push(
      ctx.events.on('player:health', (e): void => armBlood.setHealthFraction(e.fraction))
    );
    this._off.push(
      ctx.events.on('player:land', (e): void => this.viewmodel.land(Math.abs(e.velocity)))
    );
    this._off.push(ctx.events.on('player:jump', (): void => this.viewmodel.jump()));
    this._off.push(ctx.events.on('player:death', (): void => this._onPlayerDeath()));
    this._off.push(
      ctx.events.on('player:respawn', (): void => {
        this._resetHandEquipment();
        this._viewmodel?.resetRecoil();
        this.strikes = STRIKES_PER_LIFE;
        this.grenades = GRENADES_PER_LIFE;
        this.ui?.clearPrompt();
        this._setDeathDisabled(false);
      })
    );
    this._off.push(
      ctx.events.on('actor:death', (e): ReturnType<AmmoPickups['onActorDeath']> =>
        this.pickups.onActorDeath(e)
      )
    );
    this._off.push(ctx.events.on('game:restart', (): void => this.resetForNewGame()));
    // The shop suspends lateUpdate; shots already fired must not play with a later weapon.
    this._off.push(
      ctx.events.on('market:open', (): void => {
        if (this._viewmodel) this._emitPendingShots(this._viewmodel);
      })
    );

    this.stats = { tris, drawCalls: 0, live: 0, fired: 0 };
    console.info(
      `[weapons] ${spawn.length} spawn · ${rest.length} deferred · ${(tris / 1000).toFixed(1)}k tris viewmodel · ` +
        `loaded in ${(performance.now() - t0).toFixed(0)}ms`
    );
  }

  _makeState(id: WeaponId): WeaponState {
    const def = buildDef(id, BASE_ATTACHMENTS);
    return {
      def,
      attachments: BASE_ATTACHMENTS,
      laserEnabled: false,
      flashlightEnabled: false,
      mag: def.magSize,
      chambered: true,
      spares: Array<number>(STARTING_SPARES).fill(def.magSize),
      get reserve(): number {
        let rounds = 0;
        for (const spare of this.spares) rounds += spare;
        return rounds;
      },
      mode: def.modes[0],
      modeIndex: 0,
    };
  }

  fillSpares(s: WeaponState, count: number): void {
    s.spares.length = count;
    s.spares.fill(s.def.magSize);
  }

  private resetWeaponAmmo(s: WeaponState): void {
    s.mag = s.def.magSize;
    s.chambered = true;
    this.fillSpares(s, STARTING_SPARES);
  }

  /** Read-only market inspection; never mounts or animates the equipped model. */
  async createInspectionModel(
    id: WeaponId,
    config: AttachmentConfig
  ): Promise<ReturnType<typeof createWeaponInspection>> {
    await this._restTask;
    const entry = this.viewmodel.weapons.get(id);
    if (!entry) throw new Error(`[weapons] inspection unavailable: ${id}`);
    return createWeaponInspection(entry, config, this._attachments);
  }

  /** Like `createInspectionModel`, for a supply; the models are ready since boot. */
  createSupplyInspection(id: SupplyModelId): ReturnType<typeof createWeaponInspection> {
    const scene = new THREE.Group();
    if (id === 'grenade') {
      // A new mesh: cooking moves the held pin to the left hand.
      const { geometry, material } = this.grenadeAsset.extras[0];
      scene.add(this.createGrenade(), new THREE.Mesh(geometry, material));
    } else if (id === 'strike') {
      scene.add(this.createMissile());
    } else if (id === 'ammo') {
      const { geometries, materials } = this.pickups;
      scene.add(new THREE.Mesh(geometries.case, materials.case));
    } else {
      const roll = this.viewmodel.bandageAsset;
      if (!roll) throw new Error('[weapons] bandage asset not ready');
      // New meshes: bandaging leaves the held roll shrunk and turned.
      for (const { geometry, material } of [roll.body, roll.cap])
        scene.add(new THREE.Mesh(geometry, material));
    }
    return { scene, dispose: (): void => releaseInstance(scene) };
  }

  getAttachments(id: WeaponId): AttachmentConfig {
    return this._requireState(id).attachments;
  }

  /** Includes asset readiness, not just the authored fit. Also works for unowned guns. */
  canConfigure(id: WeaponId, config: AttachmentConfig): boolean {
    return (
      isAttachmentConfig(config, id) &&
      this._hasMesh(id) &&
      hasAttachmentAssets(id, config, this._attachments)
    );
  }

  /** Market: change an owned gun's attachments, or buy `id` fitted with `config`, replacing
   * the gun in its slot and refreshing ammo. A new gun is fitted before ownership changes,
   * so a rejected build never drops the old gun. */
  applyBuild(id: WeaponId, config: AttachmentConfig): boolean {
    if (this.owns(id)) return this.setAttachments(id, config);
    if (!this._configureAttachments(id, config)) return false;
    const state = this._requireState(id);
    const slot = WEAPON_DEFS[id].slot;
    for (const weapon of WEAPON_IDS)
      if (weapon !== id && WEAPON_DEFS[weapon].slot === slot && this.owned.delete(weapon))
        this._resetAttachments(weapon);
    this.owned.add(id);
    this.resetWeaponAmmo(state);
    this.setWeaponImmediate(id);
    return true;
  }

  /** Synchronous, outside the frame loop; reject changes to unowned/unloaded guns. */
  setAttachments(id: WeaponId, config: AttachmentConfig): boolean {
    return this.owned.has(id) && this._configureAttachments(id, config);
  }

  _configureAttachments(id: WeaponId, config: AttachmentConfig): boolean {
    if (!this.canConfigure(id, config)) return false;
    const state = this._requireState(id);
    if (SLOTS.every((slot): boolean => config[slot] === state.attachments[slot])) return true;
    const entry = this._viewmodel?.weapons.get(id);
    if (!entry) return false;
    configureWeaponAttachments(entry, config, this._attachments);
    if (config.rail !== state.attachments.rail) {
      state.laserEnabled = config.rail !== null && RAIL_MODULES[config.rail].laserOnMount;
      state.flashlightEnabled = false;
      if (this.activeId === id) this._hideModuleEffects();
    }
    this._storeBuild(state, Object.freeze({ ...config }));
    if (this.activeId === id) {
      this.viewmodel.reticle.visible = false;
      this.viewmodel.scopeOverlay.visible = false;
      if (this._laser) this._laser.mesh.visible = false;
    }
    return true;
  }

  /** The stored build and the stats it gives the gun's private definition change together. */
  _storeBuild(state: WeaponState, attachments: AttachmentConfig): void {
    state.attachments = attachments;
    Object.assign(state.def, buildDef(state.def.id, attachments));
  }

  /** Attachments belong to the gun: dropping it or restarting returns the base build. */
  _resetAttachments(id: WeaponId): void {
    const state = this._requireState(id);
    state.laserEnabled = false;
    state.flashlightEnabled = false;
    if (state.attachments === BASE_ATTACHMENTS) return;
    this._storeBuild(state, BASE_ATTACHMENTS);
    const entry = this._viewmodel?.weapons.get(id);
    if (entry) configureWeaponAttachments(entry, BASE_ATTACHMENTS, this._attachments);
    if (id === this.activeId) this._hideModuleEffects();
  }

  _hasMesh(id: WeaponId): boolean {
    const map = this._viewmodel?.weapons;
    return !map || map.has(id);
  }

  async _mountRest(
    ids: WeaponId[],
    load: (id: WeaponId) => Promise<WeaponModelRecord>
  ): Promise<void> {
    const records = await Promise.all(
      ids.map(async (id: WeaponId): Promise<WeaponModelRecord | null> => {
        try {
          return await load(id);
        } catch (err: unknown) {
          console.error(`[weapons] deferred load failed for ${id}`, err);
          return null;
        }
      })
    );
    let tris = 0;
    for (let i = 0; i < ids.length; i++) {
      const record = records[i];
      if (!record) continue;
      tris += this.viewmodel.addWeapon(
        record,
        this._requireState(ids[i]).def,
        this._requireState(ids[i]).attachments,
        this._attachments
      ).tris;
    }
    this.stats.tris += tris;
  }

  /** Boot-only: stage hidden equipment variants for the shared graph warm. */
  async prewarmMaterials(): Promise<() => void> {
    const render = this.ctx.get('render');
    if (!this._viewmodel?.grenade.children.length)
      throw new Error('[weapons] warmup viewmodel not ready');
    // Deferred assets must finish before the loading screen is released.
    await this._restTask;
    const visible: Array<[THREE.Object3D, boolean]> = [];
    const staged: THREE.Object3D[] = [];
    const reveal = (object: THREE.Object3D): void => {
      visible.push([object, object.visible]);
      object.visible = true;
    };
    // The owned source retains warm shader variants between mounted instances.
    for (const asset of Object.values(this._attachments)) {
      staged.push(asset.scene);
      this.viewmodel.rig.add(asset.scene);
    }
    if (this._laser) reveal(this._laser.mesh);
    // Warm both bare and fitted states of the authored slot hardware.
    for (const w of this.viewmodel.weapons.values()) {
      for (const slot of SLOTS) {
        const nodes = slotVisuals(w.model, slot);
        if (nodes?.bare) reveal(nodes.bare);
        if (nodes?.fitted) reveal(nodes.fitted);
      }
    }
    const groups = Array.from(this.viewmodel.weapons.values(), (w): THREE.Object3D => w.group);
    groups.push(
      this.viewmodel.radio,
      this.viewmodel.grenade,
      this.viewmodel.reticle,
      this.viewmodel.reticleRing,
      this.viewmodel.scopeOverlay,
      ...staged
    );
    for (const group of groups) {
      reveal(group);
      render.patchMaterials(group);
    }
    // Discarded magazines need world depth/lighting/shadow variants, not the
    // view shader. Pool creation consumes no body, item ID or gameplay RNG.
    for (const weapon of this.viewmodel.weapons.values()) {
      if (weapon.parts.magazine && !this._magPools.has(weapon.id)) this._magProxy(weapon);
    }
    for (const { group } of this._droppedMags) reveal(group);
    // A held instance alone misses the world depth and lighting shader variants.
    for (const object of [
      this._pickups?._makeVisual(),
      this.createGrenade(),
      this.createMissile(),
    ]) {
      if (!object) continue;
      staged.push(object);
      this.ctx.scene.add(object);
      render.patchMaterials(object);
    }
    return (): void => {
      for (const [object, value] of visible) object.visible = value;
      for (const object of staged) object.removeFromParent();
    };
  }

  _requireState(id: WeaponId): WeaponState {
    const state = this.states.get(id);
    if (!state) throw new Error(`[weapons] unknown weapon ${id}`);
    return state;
  }

  get state(): WeaponState | undefined {
    return this.states.get(this.activeId);
  }

  get current(): WeaponState['def'] | null {
    return this.state?.def ?? null;
  }

  get weaponIds(): WeaponId[] {
    return SLOT_IDS.filter((id): boolean => this.owned.has(id));
  }

  /** Buy grenades at the market: +n up to the cap. */
  addGrenades(n: number): void {
    this.grenades = Math.min(GRENADES_MAX, this.grenades + n);
  }

  /** True when the player owns `id` — non-owned weapons can't be drawn. */
  owns(id: WeaponId): boolean {
    return this.owned.has(id);
  }

  /** Fraction 0..1 of total reserve ammo left across owned weapons (market). */
  ammoFraction(): number {
    let have = 0,
      max = 0;
    this.states.forEach((s, id): void => {
      if (!this.owned.has(id)) return;
      have += s.reserve;
      max += s.def.magSize * MAX_SPARES;
    });
    return max > 0 ? have / max : 1;
  }

  /** Market: top every owned weapon's reserve back to full. */
  refillAmmo(): void {
    this.states.forEach((s, id): void => {
      if (this.owned.has(id)) this.fillSpares(s, MAX_SPARES);
    });
  }

  get ammo(): AmmoSnapshot {
    const s = this.state;
    if (!s)
      return { mag: 0, inMag: 0, chambered: false, reserve: 0, magSize: 0, total: 0, empty: true };
    const mag = s.mag;
    const ch = s.chambered ? 1 : 0;
    const reserve = s.reserve;
    return {
      mag: mag + ch,
      inMag: mag,
      chambered: s.chambered,
      reserve,
      magSize: s.def.magSize,
      total: mag + ch + reserve,
      empty: mag + ch === 0,
    };
  }

  get adsProgress(): number {
    return this._viewmodel?.adsT ?? 0;
  }

  get grenadeEquipped(): boolean {
    return this._hands.grenadeEquipped;
  }

  get cooking(): boolean {
    return this._hands.cookAction !== null;
  }

  get radioEquipped(): boolean {
    return this._hands.state === 'radio';
  }

  get healing(): boolean {
    return this._hands.state === 'bandage';
  }

  get reloading(): boolean {
    const n = this._viewmodel?.clipName;
    return n === 'reloadTac' || n === 'reloadEmpty';
  }

  get pumping(): boolean {
    return this._viewmodel?.clipName === 'pump';
  }

  get cycling(): boolean {
    return this._viewmodel?.clipName === 'cycle';
  }

  get inspecting(): boolean {
    return this._viewmodel?.clipName === 'inspect';
  }

  get switching(): boolean {
    return this._switchTo !== null;
  }

  private get canUseRailModule(): boolean {
    const clip = this._viewmodel?.clipName;
    return (
      !this.disabled &&
      !this.player?.dead &&
      !this.player?.mantling &&
      this.owned.has(this.activeId) &&
      !this.switching &&
      clip !== 'holster' &&
      clip !== 'draw' &&
      this._hands.state === 'weapon'
    );
  }

  /** The held weapon's mounted instance while its rail modules may emit. */
  private get heldRailEntry(): WeaponEntry | null {
    const entry = this._viewmodel?.active;
    return this.canUseRailModule && entry?.id === this.activeId ? entry : null;
  }

  get flashlightEmitter(): THREE.Object3D | null {
    return this.heldRailEntry?.flashlightEmitter ?? null;
  }

  /** Recompute the beam every frame after the final viewmodel pose, like the laser. */
  _updateFlashlight(dt: number): void {
    const flashlight = this._flashlight;
    if (!flashlight || dt <= 0) return;
    const emitter = this.state?.flashlightEnabled ? this.flashlightEmitter : null;
    if (emitter) flashlight.update(this.ctx.camera, this.ctx.viewCamera, emitter, this.physics);
    else flashlight.suppress();
  }

  private _hideModuleEffects(): void {
    this._flashlight?.suppress();
    if (this._laser) this._laser.mesh.visible = false;
  }

  muzzleWorld(out: THREE.Vector3): THREE.Vector3 {
    return this.viewmodel.muzzleWorld(out);
  }

  /**
   * HUD adapter polled by `ui` every lateUpdate. Shape is fixed by the contract
   * documented at the top of src/ui/index.ts; the object is preallocated and
   * mutated in place because `ui` reads it once per frame and never keeps it.
   */
  getHudState(): WeaponHudState {
    const h = this._hudState;
    const s = this.state;
    if (!s) return h;
    const vm = this._viewmodel;
    h.name = s.def.label;
    h.mode = s.mode;
    h.spares = s.spares;
    // Tube reloads finish the open bundle; magazine swaps take the fullest spare.
    h.nextSpare = s.def.reloadStyle === 'tube' ? s.spares.length - 1 : 0;
    // A lone chambered round still shows as loaded.
    h.loadedRounds = s.mag || (s.chambered ? 1 : 0);
    h.magSize = s.def.magSize;
    h.reloading = this.reloading;
    // Only detachable magazines (and belt pouches) have out/in beats.
    h.magazineOut = h.reloading && this._magazineOut;
    // 0..1 through the active reload clip, independent of magazine fill.
    h.reloadProgress =
      h.reloading && vm?.clip?.duration ? Math.min(1, vm.clipT / vm.clip.duration) : 0;
    h.lethalCount = this.grenades;
    h.cooking = this.cooking;
    h.grenadeEquipped = this.grenadeEquipped;
    const held = this.heldRailEntry;
    h.flashlight = held?.flashlightEmitter ? s.flashlightEnabled : null;
    h.laser = held?.laserEmitter ? s.laserEnabled : null;
    return h;
  }

  /** Net reserve rounds from a box for the equipped weapon. Zero leaves the box alone. */
  get ammoBoxGain(): number {
    const s = this.state;
    if (!s) return 0;
    const spares = s.spares;
    return s.def.magSize - (spares.length === MAX_SPARES ? spares[spares.length - 1] : 0);
  }

  collectAmmoBox(): number {
    const s = this.state;
    const gain = this.ammoBoxGain;
    if (!s || gain <= 0) return 0;
    const spares = s.spares;
    if (spares.length === MAX_SPARES) spares.pop();
    spares.unshift(s.def.magSize);
    return gain;
  }

  /** Buy missile strikes at the market: +n up to the cap. */
  addStrikes(n: number): void {
    this.strikes = Math.min(STRIKES_MAX, this.strikes + n);
  }

  /** Reset the complete loadout and transient combat state for a fresh run. */
  resetForNewGame(): void {
    this._viewmodel?.armAsset.blood.setHealthFraction(1);
    for (const [id, s] of this.states) {
      this._resetAttachments(id);
      this.resetWeaponAmmo(s);
      s.modeIndex = 0;
      s.mode = s.def.modes[0];
    }
    this.disabled = false;
    this._fireTimer = 0;
    this._burstLeft = 0;
    this._burstCooldown = 0;
    this._triggerLatched = false;
    this._sinceShot = 10;
    this._pendingShots = 0;
    this._switchTo = null;
    this._tubeLoop = false;
    this._sim?.clear();
    this._pickups?.clear();
    this._resetHandEquipment();
    this.grenades = GRENADES_PER_LIFE;
    this.strikes = STRIKES_PER_LIFE;
    this.ui?.clearPrompt();
    this._clearGrenades();
    for (const p of this._droppedMags) {
      p.group.visible = false;
      this._releaseMagBody(p);
      p.until = 0;
    }
    this.owned = new Set(['pistol']);
    this.activeId = 'pistol';
    this.player?.clearFireVibe();
    const vm = this._viewmodel;
    if (vm) {
      vm.anchor.visible = true;
      vm.stopClip();
      vm.resetRecoil();
      vm.setActive(this.activeId);
      vm.adsT = 0;
      vm.play('draw');
    }
  }

  setWeapon(id: string): boolean {
    if (!isWeaponId(id) || this.disabled || !this.owned.has(id) || this._switchTo) return false;
    if (id === this.activeId) {
      // Selecting the active weapon draws it back from a held grenade or radio.
      if (!this._stowGrenade() && !this._stowRadio()) return false;
      this._viewmodel?.play('draw');
      return true;
    }
    if (!this._hasMesh(id) || this.cycling || this._hands.grenadeLive) return false;
    this._interruptHeal('switch');
    this._stowGrenade();
    this._stowRadio();
    this._switchTo = id;
    this._hideModuleEffects();
    this._tubeLoop = false;
    // A burst queued on the outgoing gun must not resume when it comes back.
    this._burstLeft = 0;
    this.player?.clearFireVibe();
    this.viewmodel.play('holster');
    return true;
  }

  nextWeapon(): boolean {
    const ids = this.weaponIds;
    const i = ids.indexOf(this.activeId);
    return this.setWeapon(ids[(i + 1) % ids.length]);
  }

  cycleFireMode(): WeaponMode | undefined {
    const s = this.state;
    if (this.disabled || !s || s.def.modes.length < 2) return s?.mode;
    s.modeIndex = (s.modeIndex + 1) % s.def.modes.length;
    s.mode = s.def.modes[s.modeIndex];
    // A burst in flight dies with the old mode; the new mode needs a fresh
    // press, not an inherited held pull. Release or press clears the latch,
    // even if the release happened while paused/frozen.
    this._burstLeft = 0;
    this._triggerLatched = true;
    this.audio?.play('fire_selector', null, { send: 0 });
    return s.mode;
  }

  reload(): boolean {
    this._interruptHeal('reload');
    const s = this.state;
    if (this.disabled || !s || this.reloading || this.switching || this.cycling || this.pumping)
      return false;
    if (this._hands.state !== 'weapon') return false;
    if (s.spares.length === 0) return false;
    const tube = s.def.reloadStyle === 'tube';
    if (tube && s.chambered && s.mag >= s.def.magSize) return false;
    this.viewmodel.stopClip();
    const empty = !s.chambered && (s.mag === 0 || s.def.boltAction);
    this.viewmodel.play(empty ? 'reloadEmpty' : 'reloadTac');
    this._tubeLoop = tube;
    return true;
  }

  inspect(): boolean {
    this._interruptHeal('inspect');
    if (
      this.disabled ||
      this.reloading ||
      this.switching ||
      this.inspecting ||
      this.pumping ||
      this.cycling
    )
      return false;
    if (this._hands.state !== 'weapon') return false;
    this.viewmodel.play('inspect');
    return true;
  }

  canBeginHeal(): boolean {
    return !(
      this.disabled ||
      this.player?.dead === true ||
      this._hands.state !== 'weapon' ||
      this.reloading ||
      this.switching ||
      this.pumping ||
      this.cycling ||
      this.inspecting
    );
  }

  beginHeal(): boolean {
    if (!this.canBeginHeal() || !this._hands.hold('bandage')) return false;
    this._hideModuleEffects();
    this._viewmodel?.stopClip();
    this._viewmodel?.holdBandage();
    return true;
  }

  setHealProgress(p: number): void {
    this._viewmodel?.setBandageProgress(p);
  }

  endHeal(): void {
    if (this._hands.stow('bandage')) this._viewmodel?.endBandage();
  }

  _interruptHeal(reason: string): void {
    if (!this.healing) return;
    this.player?.cancelHeal(reason);
  }

  /** A loaded tube can fire out of reload; dry clicks still need the same input gate. */
  private canPullTrigger(s: WeaponState): boolean {
    return (
      !this.disabled &&
      this.player?.dead !== true &&
      !this.switching &&
      !this.pumping &&
      this._fireTimer <= 0 &&
      (!this.reloading || s.def.reloadStyle === 'tube')
    );
  }

  /** One round leaves the barrel. Returns false if the trigger clicked dry. */
  tryFire(): boolean {
    const s = this.state;
    if (!s || !this.canPullTrigger(s)) return false;
    this._interruptHeal('fire');
    if (this._hands.state !== 'weapon') return false;
    if (!s.chambered) {
      // Physical empty-trigger feedback; do not emit a shot/muzzle flash or alert AI.
      this.audio?.play('dryfire', null, { dryWeapon: s.def.id });
      this._fireTimer = 0.25;
      return false;
    }
    if (this.inspecting || this.reloading) this.viewmodel.stopClip(true);
    this._tubeLoop = false;

    const def = s.def;
    // ---- feed the next round ----
    s.chambered = false;
    const boltAction = def.boltAction === true;
    if (!boltAction && s.mag > 0) {
      s.mag--;
      s.chambered = true;
    }

    // ---- aim: along the bore as held, plus a spread cone ----
    const cam = this.ctx.camera;
    this.viewmodel.syncToCamera(); // gameplay pose; overlay is applied after lateUpdate
    cam.updateMatrixWorld();
    this._right.set(1, 0, 0).applyQuaternion(cam.quaternion);
    this._up.set(0, 1, 0).applyQuaternion(cam.quaternion);
    this.viewmodel.muzzleWorld(this._muzzle);
    // Hip and ADS alike: sway, bob, lag and the gun's own kick move the shot, and the
    // sights show it. The bore runs parallel to the sight line, unzeroed.
    this.viewmodel.aimDir(this._baseDir);
    const seed = this.rng.u32();
    const pellets = Math.max(1, def.pellets ?? 1);
    const spreadRad = def.spreadAds * DEG;
    // Reuse one bag per shot: `spawn` copies the fields out, and only the aim
    // direction and the pellet index change per pellet.
    const shot = this._shotSpec;
    shot.origin = this._muzzle;
    shot.dir = this._dir;
    shot.speed = def.muzzleVelocity;
    shot.damage = def.damage;
    shot.penetration = def.penetration;
    shot.dragK = def.dragK;
    shot.maxRange = def.maxRange;
    shot.weapon = def;
    shot.tracer = false;
    for (let i = 0; i < pellets; i++) {
      this._dir.copy(this._baseDir);
      if (spreadRad > 1e-5) {
        const d = this.rng.disc(this._disc);
        this._dir
          .addScaledVector(this._right, Math.tan(spreadRad) * d.x)
          .addScaledVector(this._up, Math.tan(spreadRad) * d.y)
          .normalize();
      }
      shot.pellet = i;
      this.sim.spawn(shot);
    }

    // ---- feedback ----
    // The shot's conserved momentum splits between rearward shove and pitch torque based
    // on the hold's control (shouldered vs hip, shaped by stance brace and airborne
    // looseness). All recoil stays on the weapon rig while the camera takes only the brief punch.
    const recoil = def.recoil;
    const p = this.player;
    let brace = STANCE_BRACE[p?.stance ?? 'stand'];
    if (this._state.airborne) brace *= RECOIL.airborne;
    resolveShotRecoil(recoil, this.adsProgress, this._shotRecoil, brace);
    const rise = this._shotRecoil.rise * (1 + RECOIL.jitter * this.rng.signed());
    // Negative swing drifts right; the twist follows the swing, so a straight shot barely rolls.
    const swing = rise * (RECOIL.side * this.rng.signed() - RECOIL.bias);
    const yaw = swing * recoil.sideways;
    const roll = swing * recoil.roll * RECOIL.rollShare;
    this.viewmodel.addRecoil(rise, yaw, roll, this._shotRecoil.travel);
    p?.addPunch(this._shotRecoil.push * RECOIL.punch);
    p?.addFireVibe(def.fireVibeAmp);
    this._sinceShot = 0;
    this.stats.fired++;
    this._shotSeeds[this._pendingShots++] = seed;

    this._fireTimer = shotInterval(def);
    if (boltAction) {
      if (s.mag > 0) this.viewmodel.play('cycle');
      else this._queueShell(0.05);
    } else if (def.action === 'pump') {
      this.viewmodel.play('pump');
    } else {
      this._queueShell(
        this.viewmodel.active?.animation.ejectDelay ?? Math.min(0.05, this._fireTimer * 0.45)
      );
    }
    return true;
  }

  _queueShell(delay: number): void {
    for (const q of this._shellQueue) {
      if (q.t < 0) {
        q.t = delay;
        q.weapon = this.activeId;
        return;
      }
    }
  }

  private chamberFromMagazine(onlyWhileCycling = false): void {
    const s = this.state;
    if (s && !s.chambered && s.mag > 0 && (!onlyWhileCycling || this.cycling)) {
      s.mag--;
      s.chambered = true;
    }
  }

  _onClipEvent(name: string, clipName: string): void {
    const isReload = clipName === 'reloadTac' || clipName === 'reloadEmpty';
    switch (name) {
      case 'start':
        if (isReload) {
          this._magazineOut = false;
          this._emitReload('start');
        }
        break;
      case 'magout':
        if (isReload) {
          this._magazineOut = true;
          this._emitReload('magout');
        }
        break;
      case 'magdrop':
        if (isReload && this.state?.mag === 0) this._dropMagazine();
        break;
      case 'magin':
        if (isReload) {
          this._magazineOut = false;
          this._emitReload('magin');
          this._completeReload(clipName === 'reloadEmpty');
        }
        break;
      case 'shellin':
        if (isReload) {
          if (this._insertShell()) this._emitReload('shellin');
        }
        break;
      case 'pump':
        // Each native rear/forward stop owns a separate recorded contact.
        this._emitReload(isReload ? 'boltopen' : 'pump');
        if (!isReload) this._queueShell(0);
        break;
      case 'charge':
        if (isReload) this._emitReload('charge');
        break;
      case 'boltrelease':
      case 'bolt:close':
        this._emitReload('boltclose');
        break;
      case 'bolt:open':
        this._emitReload('boltopen');
        this._queueShell(0);
        break;
      case 'chamber':
        this.chamberFromMagazine();
        break;
      case 'grenade:release':
        this._releaseGrenade();
        break;
      case 'grenade:done':
        if (this._hands.finishThrow()) this.ui?.clearPrompt();
        break;
      case 'end':
        if (isReload) {
          this._emitReload('end');
          if (this._tubeLoop) this._continueTubeReload();
        }
        if (clipName === 'holster' && this._switchTo) {
          this.activeId = this._switchTo;
          this._switchTo = null;
          this._syncAmmoState(this._requireState(this.activeId));
          this.viewmodel.setActive(this.activeId);
          this.viewmodel.play('draw');
          this._fireTimer = 0;
        }
        break;
      default:
        break;
    }
  }

  /** A tactical reload keeps the chambered round; an empty reload feeds one from the spare. */
  _completeReload(empty: boolean): void {
    const s = this.state;
    if (!s) return;
    const spares = s.spares;
    // Commit both sides of the swap at magin. Cancelling before it changes neither.
    const next = spares[0];
    if (!next) return;
    if (s.mag === 0) spares.shift();
    else {
      spares[0] = s.mag;
      spares.sort(byFullest);
    }
    s.mag = next;
    if (empty && !s.chambered && s.mag > 0) {
      s.mag--;
      s.chambered = true;
    }
    if (s.def.id === 'lmg') this._syncAmmoState(s);
  }

  _syncAmmoState(s: WeaponState): void {
    this._state.remainingRounds = s.mag + (s.chambered ? 1 : 0);
    this._state.empty = !this._state.remainingRounds;
    this._state.magazineLoaded = s.mag > 0;
  }

  _insertShell(): boolean {
    const s = this.state;
    if (!s || (s.chambered && s.mag >= s.def.magSize)) return false;
    const spares = s.spares;
    const last = spares.length - 1;
    if (last < 0) return false;
    // Finish the open shell bundle before opening another one.
    if (spares[last] === 1) spares.pop();
    else spares[last]--;
    if (s.chambered) s.mag++;
    else s.chambered = true;
    return true;
  }

  _continueTubeReload(): void {
    const s = this.state;
    if (!this._tubeLoop || !s || s.spares.length === 0 || s.mag >= s.def.magSize) {
      this._tubeLoop = false;
      return;
    }
    this.viewmodel.play('reloadTac');
  }

  _emitReload(phase: ReloadPhase): void {
    const current = this.current;
    if (!current) return;
    this._reloadPayload.weapon = current;
    this._reloadPayload.phase = phase;
    this.ctx.events.emit('weapon:reload', this._reloadPayload);
  }

  /** Spawn the discarded magazine as a real rigid body in the world. */
  _dropMagazine(): void {
    const w = this.viewmodel.active;
    if (!w) return;
    const proxy = this._magProxy(w);
    if (!proxy) return;
    const mag = w.parts.magazine;
    if (!mag) return;
    mag.updateMatrixWorld();
    proxy.group.position.setFromMatrixPosition(mag.matrixWorld);
    proxy.group.quaternion.setFromRotationMatrix(mag.matrixWorld);
    proxy.group.visible = true;
    // Magazine geometry hangs below its origin, so bias the body centre down.
    const half = w.magLen * 0.45;
    proxy.group.position.y -= half * 0.4;

    const vel = this._tmp.set(0, -0.7, 0);
    const pv = this.player?.velocity;
    if (pv) vel.add(pv);
    vel.x += this.rng.signed() * 0.25;
    vel.z += this.rng.signed() * 0.25;

    proxy.body = this.physics.spawnDebris(proxy.group.position, vel, {
      size: Math.max(0.02, w.magLen * 0.28),
      surface: 'rubber',
      mass: 0.38,
      lifetime: DROPPED_MAG_LIFETIME,
      restitution: 0.18,
      object3D: proxy.group,
    });
    proxy.until = this.ctx.time.elapsed + DROPPED_MAG_LIFETIME;
  }

  _releaseMagBody(p: DroppedMagazine): void {
    if (p.body) this.physics.removeRigidBody(p.body);
    p.body = null;
  }

  /** Two reusable world-space magazine props per weapon. */
  _magProxy(w: NonNullable<ViewModel['active']>): DroppedMagazine | null {
    const magazine = w.parts.magazine;
    if (!magazine) return null;
    let pool = this._magPools.get(w.id);
    if (!pool) {
      pool = [];
      for (let i = 0; i < 2; i++) {
        const group = new THREE.Object3D();
        group.name = `dropped-mag-${w.id}-${i}`;
        group.visible = false;
        // Share the viewmodel's geometry and materials; the world copy needs no
        // resources of its own.
        magazine.traverse((object: THREE.Object3D): void => {
          if (object instanceof THREE.Mesh) {
            const m = new THREE.Mesh(object.geometry, object.material);
            m.position.copy(object.position);
            m.quaternion.copy(object.quaternion);
            m.castShadow = true;
            group.add(m);
          }
        });
        this.ctx.scene.add(group);
        pool.push({ group, body: null, until: 0 });
        this._droppedMags.push(pool[i]);
      }
      this._magPools.set(w.id, pool);
    }
    // Reuse the oldest.
    let best = pool[0];
    for (const p of pool) if (p.until < best.until) best = p;
    this._releaseMagBody(best);
    return best;
  }

  _setDeathDisabled(on: boolean): void {
    this.disabled = on;
    if (!this._viewmodel) return;
    this._viewmodel.anchor.visible = !this.disabled;
    if (this.disabled) {
      this._burstLeft = 0;
      this._triggerLatched = false;
      this._pendingShots = 0;
      this._state.ads = false;
      this.viewmodel.stopClip();
    }
  }

  fixedUpdate(h: number): void {
    this.sim.fixedUpdate(h);
  }

  private canEquipAccessory(): boolean {
    return !this.switching && !this.cycling;
  }

  /**
   * Grenade flow: G equips the grenade (weapon stowed). While it is in hand,
   * LMB cooks and throws LONG, RMB cooks and throws SHORT. The fuse burns only
   * while a mouse button is held — releasing commits the throw with whatever
   * fuse is left. Overcooking detonates in your hand. Equipping is free:
   * selecting a weapon stows the grenade unspent. G only arms; it never
   * throws or stows.
   */
  _updateGrenade(dt: number, input: EngineContext['input'], live: boolean): void {
    if (!live) return; // death drops the grenade via its own listener

    // G equips the grenade; weapon keys stow it.
    if (!this.grenadeEquipped && input.actionPressed('grenade')) {
      if (!this.canEquipAccessory()) return;
      this._interruptHeal('grenade');
      if (this.grenades > 0) {
        this._stowRadio();
        if (!this._hands.hold('grenade')) return;
        this._hideModuleEffects();
        // Arming interrupts a reload in progress, like a weapon switch does.
        if (this.reloading) this._viewmodel?.stopClip();
        this._viewmodel?.holdGrenade();
        this.ui?.setPrompt({
          key: bindingLabel('fire'),
          text: 'LONG THROW',
          sub: `${bindingLabel('ads')} SHORT THROW · ${bindingLabel('slot1')}/${bindingLabel('slot2')} STOWS`,
        });
      }
      return;
    }
    const cookAction = this._hands.cookAction;
    if (cookAction === null) {
      if (this._hands.state !== 'grenade' || this.grenades <= 0) return;
      const action = input.actionPressed('fire')
        ? 'fire'
        : input.actionPressed('ads')
          ? 'ads'
          : null;
      if (action && this._hands.startCook(action)) {
        this.grenades--;
        this._viewmodel?.cookGrenade(this._hands.throwType);
      }
      return;
    }

    const released = input.actionReleased(cookAction) || !input.action(cookAction);
    const result = this._hands.updateCook(dt, GRENADE_FUSE, released);
    if (result === 'committed') {
      // The arm throws; the grenade leaves at the release beat.
      this._viewmodel?.throwGrenade(this._hands.throwType);
    } else if (result === 'overcooked') {
      this._viewmodel?.endGrenade();
      this.ui?.clearPrompt();
      this.ctx.events.emit('explosion', {
        kind: 'grenade',
        position: this._throwOrigin().clone(),
        radius: GRENADE_RADIUS,
        damage: GRENADE_DAMAGE,
        source: this.player,
      });
    }
  }

  /** Restart/respawn discard the hand state, including any pending release. */
  _resetHandEquipment(): void {
    this._hands.reset();
    this._viewmodel?.endGrenade();
    this._viewmodel?.endRadio();
    this._viewmodel?.endBandage();
  }

  /** Free when equipped; a forced stow releases a committed throw before ending its clip. */
  _stowGrenade(force = false): boolean {
    if (force) this._releaseGrenade();
    let stowed = this._hands.stow('grenade');
    if (force && !stowed) stowed = this._hands.finishThrow();
    if (!stowed) return false;
    this._viewmodel?.endGrenade();
    this.ui?.clearPrompt();
    return true;
  }

  _releaseGrenade(): void {
    const fuse = this._hands.releaseThrow();
    if (fuse !== null) this._throwGrenade(fuse, this._hands.throwType);
  }

  /** Eye position pushed a little along the view; the grenade leaves from here. */
  _throwOrigin(): THREE.Vector3 {
    const player = this.player ?? (this.player = this.ctx.peek('player'));
    const eye = player?.eyePosition ?? this.ctx.camera.position;
    const fwd = player?.forward;
    this._throwPos.copy(eye);
    if (fwd) this._throwPos.addScaledVector(fwd, 0.4);
    this._throwPos.y -= 0.05;
    return this._throwPos;
  }

  /** Only the transform belongs to the caller; weapons own the shared asset. */
  createGrenade(): THREE.Mesh {
    return this.grenadeAsset.instantiate();
  }

  createMissile(): THREE.Mesh {
    if (!this._missileAsset) throw new Error('[weapons] AGM-114R asset not ready');
    return this._missileAsset.instantiate();
  }

  /** Add a live grenade to the world with the shared rigid-body setup. */
  _spawnGrenade(
    position: { x: number; y: number; z: number },
    velocity: { x: number; y: number; z: number },
    fuse: number
  ): void {
    const source = this.player ?? this.ctx.peek('player');
    const mesh = this.createGrenade();
    // Release can occur after this frame's physics-to-render sync.
    mesh.position.set(position.x, position.y, position.z);
    this.ctx.scene.add(mesh);
    const body = this.physics.addRigidBody({
      shape: 'sphere',
      radius: 0.05,
      mass: 0.42,
      position,
      velocity,
      restitution: 0.28,
      friction: 0.7,
      lifetime: 9,
      object3D: mesh,
      surfaceType: 'metal',
    });
    this._grenades.push({ body, mesh, fuse, source });
  }

  /** Launch a live grenade from the hand at the release beat. The long throw
   *  is a full-power heave (double today's reach), the short throw a compact
   *  toss that lands about where the old G-throw did. */
  _throwGrenade(fuse: number, type = 'long'): void {
    const player = this.player ?? (this.player = this.ctx.peek('player'));
    const fwd = player?.forward ?? { x: 0, y: 0, z: -1 };
    const vel = player?.velocity;
    const long = type !== 'short';
    const speed = long ? GRENADE_LONG_SPEED : GRENADE_SPEED;
    const up = long ? GRENADE_LONG_UP : GRENADE_SHORT_UP;
    const at = this._viewmodel?.grenadeReleaseWorld
      ? this._viewmodel.grenadeReleaseWorld(this._throwPos)
      : this._throwOrigin();
    this._spawnGrenade(
      at,
      {
        x: fwd.x * speed + (vel?.x ?? 0) * 0.6,
        y: fwd.y * speed + up,
        z: fwd.z * speed + (vel?.z ?? 0) * 0.6,
      },
      fuse
    );
    player?.addTrauma(long ? 0.11 : 0.05);
    this.audio?.playUi('grenade_throw', long ? 0.5 : 0.38);
  }

  /** Dying with a live grenade in hand drops it, still cooking, at your feet. */
  _dropCookedGrenade(): void {
    const fuse = this._hands.dropCooked(GRENADE_FUSE);
    if (fuse === null) return;
    const player = this.player ?? (this.player = this.ctx.peek('player'));
    const at = player?.feetPosition ?? this.ctx.camera.position;
    this._spawnGrenade(
      at,
      {
        x: this.rng.signed() * 0.4,
        y: 1,
        z: this.rng.signed() * 0.4,
      },
      Math.max(0.05, fuse)
    );
  }

  /** Death: a cooking grenade drops and cooks; a committed throw (pin pulled,
   *  arm mid-swing) releases where it is so the spent grenade does not vanish;
   *  a stowed one stays safe in the pouch. Never `endGrenade()` a committed
   *  throw without releasing it — the release beat must fire exactly once. */
  _onPlayerDeath(): void {
    for (const state of this.states.values()) state.laserEnabled = false;
    this._hideModuleEffects();
    this._viewmodel?.resetRecoil();
    this._dropCookedGrenade();
    this._stowGrenade(true);
    this._stowRadio();
    this._setDeathDisabled(true);
  }

  _clearGrenades(): void {
    clearGrenades(this._grenades, this.physics);
  }

  /** X equips the radio; weapon keys stow it. Arrows move the LCD cursor and Enter sends.
   * The strike request turns the laser on: fire launches at its spot, aim cancels. */
  _updateRadio(input: EngineContext['input'], live: boolean): void {
    if (!live) return;
    if (!this.radioEquipped) {
      if (!input.actionPressed('radio') || this.grenadeEquipped || !this.canEquipAccessory())
        return;
      this._interruptHeal('radio');
      if (!this._equipRadio()) return;
      this.audio?.playUi('radio_open', 0.9);
    } else if (this.markingTarget) {
      if (input.actionPressed('ads')) this._setMarking(false);
      else if (input.actionPressed('fire') || input.actionPressed('radioSend'))
        this._launchStrike();
    } else {
      const step =
        Number(input.actionPressed('radioDown')) - Number(input.actionPressed('radioUp'));
      this._radioCursor = clamp(this._radioCursor + step, 0, RADIO_REQUESTS - 1);
      if (input.actionPressed('radioSend')) this._sendRequest();
    }
    // The LCD redraws only when what it shows actually changes.
    this._viewmodel?.setRadioScreen(this.strikes, this._radioCursor, this.markingTarget);
  }

  /** The radio is out with its laser on. */
  get markingTarget(): boolean {
    return this.radioEquipped && this._marking;
  }

  _equipRadio(): boolean {
    if (!this._hands.hold('radio')) return false;
    this._hideModuleEffects();
    this._radioCursor = 0;
    this._marking = false;
    if (this.reloading) this._viewmodel?.stopClip();
    this._viewmodel?.holdRadio();
    return true;
  }

  _setMarking(on: boolean): void {
    this._marking = on;
    this._marked = false;
    if (on)
      this.ui?.setPrompt({
        key: bindingLabel('fire'),
        text: 'LAUNCH AT LASER',
        sub: `${bindingLabel('ads')} CANCEL`,
      });
    else this.ui?.clearPrompt();
  }

  _sendRequest(): void {
    const strike = this._radioCursor === 0;
    if (!strike) this._denyRequest('radioSend', 'TOP-SECRET', 'REQUEST LOCKED BY HIGHER AUTHORITY');
    else if (this.strikes <= 0)
      this._denyRequest('radioSend', 'NO CHARGES', 'BUY MISSILE STRIKES AT THE MARKET');
    else this._setMarking(true);
  }

  /** Spend a charge on the marked spot; a refused launch keeps it and the laser. */
  _launchStrike(): void {
    this.radioSys ??= this.ctx.peek('radio');
    if (this.radioSys?.airborne) {
      this._denyRequest('fire', 'STAND BY', 'A MISSILE IS ALREADY INBOUND');
      return;
    }
    if (!this._marked || !this.radioSys?.callStrike(this._mark, this.ctx.camera.position)) {
      this._denyRequest('fire', 'NO CLEAR SHOT', 'MARK A SPOT OPEN TO THE SKY');
      return;
    }
    this.strikes--;
    // The launching press must not also fire the weapon it brings back.
    this._triggerLatched = true;
    // Back to the weapon; the accepted radio:strike event owns the UI/audio acknowledgment once.
    this._stowRadio();
    this._viewmodel?.play('draw');
  }

  private _denyRequest(key: 'radioSend' | 'fire', text: string, sub: string): void {
    this.audio?.playUi('radio_denied', 0.9);
    this.ui?.setPrompt({ key: bindingLabel(key), text, sub });
  }

  /** Point the radio's laser down the view axis and remember where it lands. */
  private _updateDesignator(laser: WeaponLaser, ctx: EngineContext): void {
    const { designator, radio } = this.viewmodel;
    // Steady in the hand: the aperture follows the view, not the radio's sway.
    radio.getWorldQuaternion(designator.quaternion).invert();
    designator.quaternion.multiply(ctx.viewCamera.quaternion);
    const hit = laser.update(
      ctx.camera,
      ctx.viewCamera,
      designator,
      this.physics,
      this.player,
      ctx.get('render').screenSize.height,
      DESIGNATOR_RANGE,
      DESIGNATOR
    );
    this._marked = hit !== null;
    if (!hit) return;
    const { actor } = hit;
    if (isRecord(actor) && actor.position instanceof THREE.Vector3) {
      // A soldier moves on before impact, so strike the ground they stand on. Drop from their
      // feet, not the hit: an arm on a balcony can reach out over the street.
      const { x, y, z } = actor.position;
      this._mark.set(x, this.physics.groundHeight(x, z, y + 1) + MARK_CLEARANCE, z);
    } else this._mark.copy(hit.point).addScaledVector(hit.normal, MARK_CLEARANCE);
  }

  _stowRadio(): boolean {
    if (!this._hands.stow('radio')) return false;
    this._viewmodel?.endRadio();
    this.ui?.clearPrompt();
    return true;
  }

  update(dt: number, ctx: EngineContext): void {
    const s = this.state;
    if (!s) return;
    const def = s.def;
    const input = ctx.input;
    const player = this.player ?? (this.player = ctx.peek('player'));
    const st = this._state;

    updateGrenades(this._grenades, dt, this.ctx, this.physics);

    this._sinceShot += dt;
    if (this._fireTimer > 0) this._fireTimer -= dt;
    if (this._burstCooldown > 0) this._burstCooldown -= dt;

    // ---- gather state ----------------------------------------------------
    const live =
      !this.disabled &&
      player?.dead !== true &&
      player?.controlEnabled !== false &&
      !input.frozen &&
      input.enabled &&
      this.debugMode === null;
    // The selector latch lives only while the pull is continuously live: a
    // frozen/disabled input gate drops the physical release, so a non-live
    // frame must break the pull instead of leaving the next press dead
    // behind a latch that no edge can clear.
    if (!live) this._triggerLatched = false;
    if (
      this.healing &&
      live &&
      (input.ads || player?.adsRequested === true || input.fire || input.firePressed)
    ) {
      this._interruptHeal(input.ads || player?.adsRequested ? 'ads' : 'fire');
    }
    st.ads = live
      ? (input.ads || player?.adsRequested === true) && this._hands.state === 'weapon'
      : this.debugMode === 'ads';
    st.sprint = live ? player?.sprinting === true && this._sinceShot > 0.3 : false;
    st.speed = player?.horizontalSpeed ?? player?.speed ?? 0;
    st.airborne = player?.airborne === true;
    st.lowReady = player?.state === 'mantle' || player?.mantling === true;
    // Posture and footing steady or unsettle the hold (sway); mechanical dispersion is fixed.
    const stance = player?.stance;
    const support =
      stance === 'crouch' ? SWAY_MODS.crouch : stance === 'prone' ? SWAY_MODS.prone : 1;
    st.steadiness = support * this._motionSteadiness(st);
    this._syncAmmoState(s);

    // ---- input -----------------------------------------------------------
    if (live) {
      if (
        dt > 0 &&
        input.actionPressed('laser') &&
        s.attachments.rail !== null &&
        this.canUseRailModule
      )
        s.laserEnabled = !s.laserEnabled;
      if (dt > 0 && input.actionPressed('flashlight') && this.flashlightEmitter)
        s.flashlightEnabled = !s.flashlightEnabled;
      if (input.actionPressed('reload')) this.reload();
      if (input.actionPressed('fireMode')) this.cycleFireMode();
      if (input.actionPressed('inspect')) this.inspect();
      if (input.actionPressed('slot1')) {
        const primary = WEAPON_IDS.find(
          (id): boolean => WEAPON_DEFS[id].slot === 'primary' && this.owned.has(id)
        );
        if (primary) this.setWeapon(primary);
      }
      if (input.actionPressed('slot2')) {
        const secondary = WEAPON_IDS.find(
          (id): boolean => WEAPON_DEFS[id].slot === 'secondary' && this.owned.has(id)
        );
        if (secondary) this.setWeapon(secondary);
      }
      if (input.wheel) this.nextWeapon();
      this._runTrigger(input.fire, input.firePressed, def, s);
      // Auto-reload on a dry trigger pull, like every modern shooter.
      if (input.firePressed && st.empty) this.reload();
    } else if (this.debugMode && !this.disabled && player?.dead !== true) {
      this._runDebug();
    }
    // A cooldown that ran out this frame may credit its overshoot only to a
    // round fired in this same frame; idle or gated time never banks shots.
    if (this._fireTimer < 0) this._fireTimer = 0;

    // Push the ADS curve to the player so camera FOV / move speed follow it.
    player?.setAdsProgress(this.disabled ? 0 : this.viewmodel.adsT);
    if (player) {
      const cfg = this.ctx.config;
      const worldFov = cfg.adsFovScale;
      player.adsFovScale = def.adsFovScale ?? worldFov;
      player.adsSensScale = def.adsSensScale ?? cfg.adsSensScale;
    }
    this._updateGrenade(dt, input, live);
    this._updateRadio(input, live);
    this._pickups?.update(dt);

    this.stats.live = this.sim.stats.live;
    this.stats.fired = this.sim.stats.fired;
  }

  /**
   * Fire-mode state machine. Held AUTO and queued BURST rounds add their
   * interval to the timer instead of resetting it, so the remainder of a frame
   * counts toward the next round and cadence does not depend on frame rate.
   */
  _runTrigger(held: boolean, pressed: boolean, def: WeaponState['def'], s: WeaponState): void {
    // A new mode needs a fresh press. Either release or press clears the latch,
    // so a release missed while paused/frozen cannot strand the next press,
    // even when another gate refuses that press's shot.
    if (!held || pressed) this._triggerLatched = false;
    if (this._triggerLatched) return;
    switch (s.mode) {
      case 'auto':
        for (let n = 0; held && n < MAX_SHOTS_PER_FRAME && this._fireTimer <= 0; n++) {
          const carry = this._fireTimer;
          if (!this.tryFire()) break;
          this._fireTimer += carry;
        }
        break;
      case 'burst':
        if (pressed && this._burstLeft === 0 && this._burstCooldown <= 0) {
          this._burstLeft = requiredTuning(def.burstCount, 'burstCount');
        }
        for (
          let n = 0;
          this._burstLeft > 0 && n < MAX_SHOTS_PER_FRAME && this._fireTimer <= 0;
          n++
        ) {
          const carry = this._fireTimer;
          if (this.tryFire()) {
            this._burstLeft--;
            this._fireTimer = 60 / requiredTuning(def.burstRpm, 'burstRpm') + carry;
            if (this._burstLeft === 0)
              this._burstCooldown = requiredTuning(def.burstDelay, 'burstDelay');
          } else {
            this._burstLeft = 0;
          }
        }
        break;
      default: // semi
        if (pressed) this.tryFire();
        break;
    }
  }

  /** How much moving, standing still or being airborne unsettles the gun. */
  _motionSteadiness(st: WeaponPoseState): number {
    let k = 1;
    if (st.speed < 0.4) k *= SWAY_MODS.still;
    else if (st.speed > 3.2) k *= SWAY_MODS.walking;
    if (st.airborne) k *= SWAY_MODS.airborne;
    return k;
  }

  private _emitPendingShots(vm: ViewModel): void {
    if (this._pendingShots === 0) return;
    const def = this.current;
    vm.muzzleWorld(this._firePayload.origin);
    vm.boreDir(this._firePayload.dir);
    if (def) this._firePayload.weapon = def;
    this._firePayload.actor = this.ctx.peek('player');
    for (let i = 0; i < this._pendingShots; i++) {
      this._firePayload.seed = this._shotSeeds[i];
      this.ctx.events.emit('weapon:fire', this._firePayload);
    }
    this._pendingShots = 0;
  }

  lateUpdate(dt: number, ctx: EngineContext): void {
    const vm = this._viewmodel;
    if (!vm) return;
    // Input may fire after update gathered the pose state. Supply the belt's
    // post-shot count, including the final departing cartridge, this frame.
    if (this.state?.def.id === 'lmg') this._syncAmmoState(this.state);
    vm.update(dt, this._state);

    // ---- muzzle flash / audio, now that the pose is final ---------------
    this._emitPendingShots(vm);

    this.player?.applyFireVibe(vm.anchor);
    vm.applyScopeRecoil(dt);
    this._updateFlashlight(dt);

    // ---- deferred shell ejection ---------------------------------------
    for (const q of this._shellQueue) {
      if (q.t < 0) continue;
      q.t -= dt;
      if (q.t > 0) continue;
      q.t = -1;
      if (q.weapon !== this.activeId || this.disabled) continue;
      const { position, velocity } = this._shellPayload;
      vm.ejectCase(position, velocity);
      velocity.multiplyScalar(2.3 + this.rng.float() * 1.2);
      const pv = this.player?.velocity;
      if (pv) velocity.add(pv);
      const current = this.current;
      if (current) this._shellPayload.weapon = current;
      const model = vm.active?.model;
      this._shellPayload.fxClass = model?.fxClass ?? current?.class ?? 'rifle';
      const shell = vm.active?.shell;
      this._shellPayload.caseLen = shell?.caseLen ?? 0.0446;
      this._shellPayload.caseRadius = shell?.rimR ?? 0.00495;
      this._shellPayload.spin = 28 + this.rng.float() * 34;
      ctx.events.emit('weapon:shell', this._shellPayload);
    }

    const laser = this._laser;
    const emitter = this.heldRailEntry?.laserEmitter;
    const def = this.current;
    const showLaser = laser && emitter && def && this.state?.laserEnabled;
    if (laser) laser.mesh.visible = false;

    if (laser && this.markingTarget) this._updateDesignator(laser, ctx);
    else if (showLaser) {
      laser.update(
        ctx.camera,
        ctx.viewCamera,
        emitter,
        this.physics,
        this.player,
        ctx.get('render').screenSize.height,
        def.maxRange
      );
    }

    // ---- retire dropped magazines --------------------------------------
    if (this._droppedMags.length) {
      const now = ctx.time.elapsed;
      for (const p of this._droppedMags) {
        if (p.group.visible && p.until && now > p.until) {
          p.group.visible = false;
          this._releaseMagBody(p);
        }
      }
    }
  }

  /**
   * Freeze the viewmodel in a photogenic state.
   * The harness applies a shot, then pumps `SETTLE` frames before grabbing the
   * frame, so 'fire' schedules a short burst that peaks right at the capture.
   */
  debugPose(kind: string = 'idle', opts: { grabFrame?: number } = {}): void {
    const vm = this.viewmodel;
    this.debugMode = kind;
    this.setWeaponImmediate('rifle');
    this._resetHandEquipment();
    vm.stopClip();
    vm.resetRecoil();
    vm.lag.reset();
    vm.lagRot.reset();
    vm.sprintT = 0;
    vm.lowReadyT = 0;
    vm.bobPhase = 0;
    vm._angVel.yaw = 0;
    vm._angVel.pitch = 0;
    vm._hasPrev = false;
    // A fixed, non-zero noise phase: a settled but not artificially symmetric pose.
    vm.noiseT = 12.37;
    vm.debugFrozen = true;
    vm.steadiness = this._state.steadiness;
    this._sinceShot = 10;
    this._debugFrame = 0;

    const s = this.state;
    if (s) {
      this.resetWeaponAmmo(s);
      if (kind === 'fire') s.mag = 22;
    }

    if (kind === 'ads') {
      vm.adsT = 1;
      this._state.ads = true;
    } else {
      vm.adsT = 0;
      this._state.ads = false;
    }
    this._state.sprint = false;
    this._state.speed = 0;
    // Stage smoke and brass first, then fire on the exact lockstep capture frame
    // (pump and bolt guns fire only the capture-frame shot; see _runDebug()).
    if (kind === 'fire') {
      const grab = Math.round(opts.grabFrame ?? 90);
      this._scriptFrames = [grab - 21, grab - 14, grab - 7, grab].filter((f): boolean => f >= 2);
    } else {
      this._scriptFrames = null;
    }
  }

  /** Swap without the draw animation: market purchases, harness and debug. */
  setWeaponImmediate(id: string): boolean {
    if (!isWeaponId(id) || !this.states.has(id)) return false;
    if (!this._hasMesh(id)) return false;
    // Finish a bolt cycle cut short by the swap; stopClip() below drops its chamber event.
    this.chamberFromMagazine(true);
    this._switchTo = null;
    if (this.activeId !== id) this._hideModuleEffects();
    this.activeId = id;
    // A forced swap can skip the release beat, but not a committed throw.
    this._stowGrenade(true);
    this._stowRadio();
    this._interruptHeal('switch');
    // Drop any in-flight viewmodel clip (a mid-reload market purchase is the
    // case that matters): `reloading` is derived from clipName, so a leftover
    // reloadTac/reloadEmpty clip would keep tryFire() blocked after the swap.
    // Same pattern as resetForNewGame() — the bought gun must be idle and
    // shootable the moment the shop closes.
    this.viewmodel.stopClip();
    this.viewmodel.resetRecoil();
    this.viewmodel.setActive(id);
    this.player?.clearFireVibe();
    this._fireTimer = 0;
    this._burstLeft = 0;
    this._tubeLoop = false;
    return true;
  }

  _runDebug(): void {
    this._debugFrame = this._debugFrame + 1;
    const frames = this._scriptFrames;
    if (!frames) return;
    // Checked here, not in debugPose(): the harness equips the requested weapon afterwards.
    // A pump or bolt cycle outlasts the staging shots and would block the capture-frame shot.
    const def = this.state?.def;
    const stage = def?.action !== 'pump' && def?.boltAction !== true;
    const grab = frames[frames.length - 1];
    for (const f of frames) {
      if (f === this._debugFrame && (stage || f === grab)) {
        this._fireTimer = 0;
        this.tryFire();
      }
    }
  }

  // Engine teardown disposes every system, even one whose init never ran or failed.
  /* oxlint-disable typescript/no-unnecessary-condition */
  async dispose(): Promise<void> {
    const renderer = this.ctx?.peek('render')?.renderer;
    if (renderer) await disposeGLTFLoader(renderer);
    // Deferred mounts must finish before their viewmodel is destroyed (HMR/init failure).
    await this._restTask?.catch((): void => {});
    for (const off of this._off ?? []) off();
    this._sim?.clear();
    this._clearGrenades();
    for (const p of this._droppedMags) {
      p.group.removeFromParent();
      this._releaseMagBody(p);
    }
    this._droppedMags.length = 0;
    this._pickups?.dispose();
    this._pickups = null;
    this._viewmodel?.dispose();
    this._grenadeAsset?.dispose();
    this._grenadeAsset = null;
    this._missileAsset?.dispose();
    this._missileAsset = null;
    this._laser?.dispose();
    this._laser = null;
    this._flashlight?.dispose();
    this._flashlight = null;
    for (const asset of Object.values(this._attachments)) asset.dispose();
    this._attachments = {};
    this.mats?.dispose();
  }
  /* oxlint-enable typescript/no-unnecessary-condition */
}

function requiredTuning(value: number | undefined, name: string): number {
  if (value === undefined) throw new Error(`[weapons] missing ${name} tuning`);
  return value;
}
