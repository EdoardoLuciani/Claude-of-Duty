import * as THREE from 'three';

import { UNITS } from '../core/config.ts';
import type { EngineContext, EngineSystems, SystemId } from '../core/context.ts';
import type { EngineEventMap } from '../core/events.ts';
import { clamp, TAU } from '../core/math.ts';
import type { Rng } from '../core/rng.ts';
import type { SurfaceName } from '../physics/surfaces.ts';
import { SCENE_LUX } from '../sky/atmosphere.ts';
import { Ambience } from './ambience.ts';
import { D, loadFxAtlases, P } from './atlas.ts';
import { DecalSystem } from './decals.ts';
import { motorExhaust } from './exhaust.ts';
import { explode } from './explosions.ts';
import { spawnExit, spawnImpact, spawnIntelSparks } from './impacts.ts';
import { LightPool } from './lights.ts';
import { muzzleFlash } from './muzzle.ts';
import {
  ParticleLayer,
  resetSpawn,
  setSpawnColorRamp,
  setSpawnPosition,
  setSpawnVelocity,
  type SP,
} from './particles.ts';
import { type ShellOptions, ShellSystem } from './shells.ts';
import { strikeDebris } from './strike.ts';
import { cone, V } from './util.ts';

/** Bounded particle and decal rings and instanced casings; quality settings set hard caps.
 * The renderer draws the rings from `motes`, `lit`, `add`, `viewLit`, `viewAdd` and `decals`. */
type DecalOptions = Parameters<DecalSystem['add']>[0];
/** Projection inputs, random orientation and world/time bookkeeping belong to FX, not its callers. */
type FxDecalOptions = Pick<DecalOptions, 'size' | 'tile' | 'life'> &
  Partial<Pick<DecalOptions, 'fade' | 'opacity' | 'maxAngle' | 'depth'>> & {
    primaryImpact?: boolean;
  };
export class FxSystem {
  declare ctx: EngineContext;
  declare rng: Rng;
  declare render: EngineSystems['render'];
  declare physics: EngineSystems['physics'];
  declare _audio: EngineSystems['audio'];
  now: number = 0;
  declare pScale: number;
  declare lit: ParticleLayer;
  declare add: ParticleLayer;
  declare motes: ParticleLayer;
  declare layers: ParticleLayer[];
  declare viewAdd: ParticleLayer;
  declare viewLit: ParticleLayer;
  /** Sprite atlas of every layer. */
  declare atlas: THREE.Texture;
  declare decals: DecalSystem;
  declare lights: LightPool;
  declare shells: ShellSystem;
  declare ambience: Ambience;
  _tmpA: THREE.Vector3 = new THREE.Vector3();
  _tmpB: THREE.Vector3 = new THREE.Vector3();
  declare _decalOpts: DecalOptions;
  /** Capture staging installed by `src/dev/`; null in normal play. */
  _debugTick: ((dt: number) => void) | null = null;
  _sunFactor: number = 0;
  _suppressDecals: boolean = false;
  static readonly id = 'fx';
  static readonly deps: SystemId[] = ['render', 'materials', 'physics'];

  async init(ctx: EngineContext): Promise<void> {
    this.ctx = ctx;
    this.rng = ctx.rng.fork();
    this.render = ctx.get('render');
    this.physics = ctx.get('physics');
    this._audio = ctx.get('audio');

    const q = ctx.config.q;
    const budget = q.particleBudget;
    const big = budget >= 10000;

    const t0 = performance.now();
    const atlasSize = big ? 1024 : 512;
    // Preserve seeded FX substreams after retiring the runtime atlas bake.
    this.rng.fork();
    this.rng.fork();
    const { particles, decals } = await loadFxAtlases(atlasSize);
    this.atlas = particles;
    const bakeMs = performance.now() - t0;

    const mote = clampI(Math.round(budget * 0.06), 96, 600);
    const viewAdd = clampI(Math.round(budget * 0.03), 48, 400);
    const viewLit = clampI(Math.round(budget * 0.02), 32, 256);
    const rest = Math.max(256, budget - mote - viewAdd - viewLit);
    const litCap = Math.round(rest * 0.55);
    const addCap = rest - litCap;

    /** Particles spawned per impact scale with the budget. */
    this.pScale = clamp(budget / 12000, 0.4, 1.25);

    this.lit = new ParticleLayer(litCap);
    this.add = new ParticleLayer(addCap);
    this.motes = new ParticleLayer(mote);
    // Viewmodel-space layers.
    this.viewAdd = new ParticleLayer(viewAdd);
    this.viewLit = new ParticleLayer(viewLit);
    this.layers = [this.lit, this.add, this.motes, this.viewAdd, this.viewLit];

    this.decals = new DecalSystem({ capacity: q.decalBudget, albedo: decals });

    this.lights = new LightPool(ctx.scene, 4);

    this.shells = new ShellSystem(this);
    ctx.scene.add(this.shells.mesh, this.shells.hullMesh);

    this.ambience = new Ambience(this, mote);

    this._decalOpts = {
      point: this._tmpA,
      normal: this._tmpB,
      size: 0.15,
      tile: 0,
      roll: 0,
      life: 60,
      fade: 0.72,
      opacity: 1,
      maxAngle: 62,
      depth: 0.08,
      flip: false,
      world: this.physics.staticWorld,
      mask: this.physics.MASK.WORLD,
      now: 0,
    };

    // events
    ctx.events.on('bullet:impact', (e): void => this.onImpact(e));
    ctx.events.on('intel:secured', (e): void => this.onIntelSpark(e));
    ctx.events.on('intel:spark', (e): void => this.onIntelSpark(e));
    ctx.events.on('weapon:fire', (e): void => this.onWeaponFire(e));
    ctx.events.on('weapon:shell', (e): void => this.spawnShell(e.position, e.velocity, e));
    ctx.events.on('explosion', (e): void => this.explosion(e));
    ctx.events.on('actor:death', (e): void => this.onActorDeath(e));
    ctx.events.on('player:land', (e): void => this.onLand(e));
    ctx.events.on('player:footstep', (e): void => this.onFootstep(e));

    console.info(
      `[fx] atlases ${atlasSize}px in ${bakeMs.toFixed(0)}ms · particles ` +
        `lit ${litCap} add ${addCap} motes ${mote} · decals ${this.decals.capacity}`
    );
  }

  emitAdd = (s: typeof SP): number => this.add.emit(s, this.now);
  emitLit = (s: typeof SP): number => this.lit.emit(s, this.now);
  emitMote = (s: typeof SP): number => this.motes.emit(s, this.now);
  emitViewAdd = (s: typeof SP): number => this.viewAdd.emit(s, this.now);
  emitViewLit = (s: typeof SP): number => this.viewLit.emit(s, this.now);

  /** Electrical arcs from the exposed cache controller, also on completion. */
  onIntelSpark(e: EngineEventMap['intel:spark']): void {
    this.now = this.ctx.time.elapsed;
    spawnIntelSparks(this, e.position);
  }

  /** Handle a `bullet:impact` payload. */
  onImpact(e: EngineEventMap['bullet:impact']): void {
    this.now = this.ctx.time.elapsed;
    let energy = clamp(0.7 + e.damage / 55, 0.7, 1.7);
    if (e.exit) energy *= 0.75;
    const spawn = e.exit ? spawnExit : spawnImpact;
    spawn(this, e.point, e.normal, e.incident, e.surface, energy);
  }

  onWeaponFire(e: EngineEventMap['weapon:fire']): void {
    this.now = this.ctx.time.elapsed;
    muzzleFlash(this, e);
  }

  /** Full explosion: fireball, shockwave, debris, light, scorch, and grenade smoke or strike dust. */
  explosion(e: EngineEventMap['explosion']): void {
    this.now = this.ctx.time.elapsed;
    explode(this, e);
    if (e.kind === 'bomb') strikeDebris(this, e.position, e.radius);
  }

  /** One frame of a missile's motor, `dt` seconds after the last. */
  missileExhaust(nozzle: THREE.Vector3, aft: THREE.Vector3, speed: number, dt: number): void {
    this.now = this.ctx.time.elapsed;
    motorExhaust(this, nozzle, aft, speed, speed * dt);
  }

  /** Eject a casing or spent shotgun hull as a pooled physics body. */
  spawnShell(position: THREE.Vector3, velocity: THREE.Vector3, opts: ShellOptions = {}): void {
    this.now = this.ctx.time.elapsed;
    this.shells.spawn(position, velocity, opts);
  }

  /** Project a decal onto the static world. */
  addDecal(point: THREE.Vector3Like, normal: THREE.Vector3Like, opts: FxDecalOptions): void {
    if (this._suppressDecals) return;
    const o = this._decalOpts;
    o.point = point;
    o.normal = normal;
    o.size = opts.size;
    o.tile = opts.tile;
    o.life = opts.life;
    // Use the ordinary projected impact (not a second ray from the camera).
    // Keep the primary mark readable downrange until reset or budget eviction.
    if (opts.primaryImpact && this.ctx.get('world').queries.rangeTargetAt(point, normal)) {
      o.life = Infinity;
      o.size = Math.max(o.size, 0.18);
    }
    o.fade = opts.fade ?? 0.72;
    o.opacity = opts.opacity ?? 1;
    o.maxAngle = opts.maxAngle ?? 62;
    o.depth = opts.depth ?? Math.max(0.04, o.size * 0.32);
    // Asymmetric tiles: roll and mirror stop a walked burst from being copies of one sprite.
    o.roll = this.rng.float() * TAU;
    o.flip = this.rng.float() < 0.5;
    o.now = this.now;
    this.decals.add(o);
  }

  /** Soot ring under an explosion. */
  scorch(x: number, y: number, z: number, radius: number): void {
    const ph = this.physics;
    const point = this._tmpA.set(x, y + 0.4, z);
    const normal = this._tmpB.set(0, -1, 0);
    const hit = ph.raycast(point, normal, radius * 1.5 + 1, ph.MASK.WORLD);
    if (hit.hit) {
      point.copy(hit.point);
      normal.copy(hit.normal);
    } else {
      point.set(x, y, z);
      normal.set(0, 1, 0);
    }
    this.addDecal(point, normal, {
      tile: D.SCORCH,
      size: radius * 1.05,
      life: 120,
      fade: 0.55,
      opacity: 0.9,
      maxAngle: 80,
      depth: radius * 0.35,
    });
  }

  /** Blood on whatever is behind the body we just hit. */
  bloodSpatterBehind(point: THREE.Vector3Like, incident: THREE.Vector3Like): void {
    const ph = this.physics;
    this._tmpA.copy(point);
    this._tmpB.copy(incident);
    const hit = ph.raycast(this._tmpA, this._tmpB, 2.6, ph.MASK.WORLD);
    if (!hit.hit) return;
    this.addDecal(hit.point, hit.normal, {
      tile: this.rng.float() < 0.5 ? D.BLOOD_A : D.BLOOD_B,
      size: this.rng.range(0.32, 0.62),
      life: 90,
      fade: 0.8,
      opacity: this.rng.range(0.7, 1),
      maxAngle: 70,
    });
  }

  audioPing(x: number, y: number, z: number, gain: number, surface: SurfaceName): void {
    this._tmpA.set(x, y, z);
    this._audio.playShell(this._tmpA, gain, surface);
  }

  onActorDeath(e: EngineEventMap['actor:death']): void {
    this.now = this.ctx.time.elapsed;
    const rng = this.rng;
    // a heavier burst of mist than a body shot, plus spatter on the ground
    for (let i = 0; i < Math.round(8 * this.pScale) + 3; i++) {
      cone(V, rng, 0, 1, 0, 1.4, 0.7);
      const s = resetSpawn(rng.float());
      setSpawnPosition(s, e.point.x, e.point.y, e.point.z);
      s.vx = V.x * rng.range(0.6, 2.4);
      s.vy = V.y * rng.range(0.4, 1.6);
      s.vz = V.z * rng.range(0.6, 2.4);
      s.tile = i % 2 ? P.MIST : P.SMOKE_A;
      s.size0 = rng.range(0.05, 0.1);
      s.size1 = rng.range(0.2, 0.4);
      s.sizeCurve = 0.5;
      s.life = rng.range(0.4, 0.8);
      s.drag = 5;
      s.gravity = -3.5;
      s.rot = rng.float() * 6.283;
      setSpawnColorRamp(s, 0.3, 0.03, 0.026, 0.15, 0.015, 0.013);
      s.alpha = rng.range(0.4, 0.75);
      s.alphaCurve = 1.5;
      s.soft = 0.2;
      this.emitLit(s);
    }
    const gy = this.physics.groundHeight(e.point.x, e.point.z, e.point.y + 1);
    if (Number.isFinite(gy)) {
      this._tmpA.set(e.point.x, gy, e.point.z);
      this._tmpB.set(0, 1, 0);
      this.addDecal(this._tmpA, this._tmpB, {
        tile: this.rng.float() < 0.5 ? D.BLOOD_A : D.BLOOD_B,
        size: this.rng.range(0.5, 0.9),
        life: 120,
        fade: 0.85,
        maxAngle: 80,
      });
    }
  }

  onLand(e: EngineEventMap['player:land']): void {
    const v = Math.abs(e.velocity);
    if (v < 3.2) return;
    this.now = this.ctx.time.elapsed;
    const rng = this.rng;
    const cam = this.ctx.camera;
    const x = cam.position.x;
    const z = cam.position.z;
    let y = cam.position.y - UNITS.playerHeight + UNITS.eyeOffset;
    const gy = this.physics.groundHeight(x, z, cam.position.y + 1);
    if (Number.isFinite(gy)) y = gy;
    const strength = clamp((v - 3) / 7, 0.2, 1.3);
    for (let i = 0; i < Math.round(7 * this.pScale * strength) + 2; i++) {
      const a = rng.float() * 6.283;
      const sp = rng.range(0.7, 2.4) * strength;
      const s = resetSpawn(rng.float());
      setSpawnPosition(s, x + Math.cos(a) * 0.22, y + 0.03, z + Math.sin(a) * 0.22);
      setSpawnVelocity(s, Math.cos(a) * sp, rng.range(0.1, 0.6), Math.sin(a) * sp);
      s.tile = P.DUST;
      s.size0 = rng.range(0.05, 0.1);
      s.size1 = rng.range(0.3, 0.55);
      s.sizeCurve = 0.45;
      s.life = rng.range(0.5, 1.0);
      s.drag = 3.2;
      s.gravity = -0.6;
      s.rot = rng.float() * 6.283;
      s.spin = rng.signed() * 1.2;
      setSpawnColorRamp(s, 0.48, 0.44, 0.39, 0.4, 0.37, 0.33);
      s.alpha = rng.range(0.25, 0.5) * strength;
      s.alphaCurve = 1.6;
      s.soft = 0.3;
      s.turb = 0.05;
      s.turbFreq = 2;
      this.emitLit(s);
    }
  }

  onFootstep(e: EngineEventMap['player:footstep']): void {
    if (!e.running) return;
    if (this.rng.float() > 0.55) return;
    this.now = this.ctx.time.elapsed;
    const rng = this.rng;
    const s = resetSpawn(rng.float());
    s.x = e.position.x + rng.signed() * 0.08;
    s.y = e.position.y + 0.02;
    s.z = e.position.z + rng.signed() * 0.08;
    s.vy = rng.range(0.1, 0.35);
    s.vx = rng.signed() * 0.3;
    s.vz = rng.signed() * 0.3;
    s.tile = P.DUST;
    s.size0 = 0.04;
    s.size1 = rng.range(0.18, 0.32);
    s.sizeCurve = 0.45;
    s.life = rng.range(0.4, 0.75);
    s.drag = 3.4;
    s.gravity = -0.5;
    s.rot = rng.float() * 6.283;
    setSpawnColorRamp(s, 0.46, 0.42, 0.37, 0.4, 0.36, 0.32);
    s.alpha = rng.range(0.1, 0.22);
    s.alphaCurve = 1.7;
    s.soft = 0.25;
    this.emitLit(s);
  }

  update(dt: number, ctx: EngineContext): void {
    this.now = ctx.time.elapsed;
    this._sunFactor = clamp(ctx.get('sky').keyLight.intensity / (107500 / SCENE_LUX), 0, 1.6);
    this.lights.update(dt);
    this._debugTick?.(dt);
    this.ambience.update(dt, ctx.camera, this._sunFactor);
  }

  lateUpdate(dt: number, ctx: EngineContext): void {
    this.now = ctx.time.elapsed;
    this.shells.update(dt);
    for (const layer of this.layers) layer.flush(this.now);
    this.decals.flush(this.now);
  }
}

const clampI = (v: number, a: number, b: number): number => Math.round(clamp(v, a, b));
