/** Waves of soldiers, and how the game reaches them. What they do is in soldier.ts. */
import * as THREE from 'three';

import type { EngineContext, SystemId } from '../core/context.ts';
import { claimAsset, prefetchAssets } from '../core/gltf-loader.ts';
import {
  clearGrenades,
  GRENADE_FUSE,
  launchGrenade,
  type LiveGrenade,
  updateGrenades,
} from '../core/grenades.ts';
import type { Rng } from '../core/rng.ts';
import { StrikeDust } from '../core/strike-dust.ts';
import type { PhysicsSystem } from '../physics/index.ts';
import type { Ragdoll } from '../physics/ragdoll.ts';
import {
  dress,
  levelFor,
  type SoldierModel,
  VARIANT_NAMES,
  type VariantName,
  VARIANTS,
} from '../soldiers/model.ts';
import { type Motion, Puppet } from '../soldiers/puppet.ts';
import { Grid } from './grid.ts';
import { Net } from './net.ts';
import { blast, type Field, type Foe, INPUTS, Soldier, Squad, STEPS } from './soldier.ts';

/** Soldiers in each wave; the last entry repeats. */
const WAVES = [1, 2, 3, 3, 4, 4, 5, 5, 6];
/** Seconds of play before the first wave, and between waves. */
const OPENING = 15;
const PAUSE = 30;
/** Metres from the player and from each other a soldier may appear. */
const SPAWN = { near: 25, far: 70, apart: 6 };
/** Trained by tools/train.ts. */
const BRAIN = 'ai/brain.bin';

export function prefetchBrain(): void {
  prefetchAssets([BRAIN]);
}

export interface WaveHudState {
  wave: number;
  enemiesRemaining: number;
  waveIncoming: boolean;
  nextWaveIn: number;
}
interface Body {
  puppet: Puppet;
  mesh: THREE.SkinnedMesh;
  model: SoldierModel;
  height: number;
}

export class AiSystem {
  declare ctx: EngineContext;
  declare rng: Rng;
  declare phys: PhysicsSystem;
  declare grid: Grid;
  declare squad: Squad;
  readonly root: THREE.Group = new THREE.Group();
  readonly dust: StrikeDust = new StrikeDust();
  private readonly models = new Map<VariantName, SoldierModel>();
  declare private motion: Motion;
  declare private net: Net;
  declare private field: Field;
  private readonly bodies = new Map<Soldier | Ragdoll, Body>();
  private readonly grenades: LiveGrenade[] = [];
  private wave = 0;
  /** Game time of the next wave, or Infinity while one is on. */
  private nextAt = Infinity;

  /** The living soldiers. */
  get agents(): readonly Soldier[] {
    return this.squad.members;
  }

  static readonly id = 'ai';
  static readonly deps: SystemId[] = ['physics', 'world', 'soldiers', 'weapons'];

  async init(ctx: EngineContext): Promise<void> {
    this.ctx = ctx;
    this.rng = ctx.rng.fork();
    const phys = (this.phys = ctx.get('physics')),
      soldiers = ctx.get('soldiers'),
      { spawnPoints, transform } = ctx.get('world');
    ctx.scene.add(this.root);
    for (const [name, model] of soldiers.models) this.models.set(name, await model);
    this.motion = await soldiers.motion;
    this.net = new Net(new Float32Array(await claimAsset(BRAIN)), INPUTS);
    this.grid = new Grid(
      phys,
      spawnPoints.map(({ position }) => position),
      {
        cos: transform.elements[0],
        sin: transform.elements[8],
      }
    );
    const { dust, grenades, grid, root } = this,
      weapons = ctx.get('weapons');
    this.field = {
      phys,
      grid,
      events: ctx.events,
      get grenades(): readonly LiveGrenade[] {
        return [...grenades, ...weapons.grenade.live];
      },
      hidden: (from, to): boolean => dust.hides(from, to, ctx.time.elapsed),
      toss(source, from, velocity): void {
        const mesh = weapons.createGrenade();
        root.add(mesh);
        launchGrenade(grenades, { mesh, fuse: GRENADE_FUSE, source }, from, velocity, ctx, phys);
      },
    };
    this.listen(ctx);
    this.reset();
  }

  private listen({ events, time }: EngineContext): void {
    const hear = (at: THREE.Vector3, loudness: number): void =>
      this.squad.hear(at, loudness, this.rng);
    events.on('weapon:fire', ({ weapon, origin }): void => {
      // Only the player's guns come as a build.
      if (weapon && typeof weapon === 'object') hear(origin, weapon.reportRange ?? 0);
    });
    events.on('player:footstep', ({ position, running }): void =>
      hear(position.clone().setY(position.y + 1), running ? STEPS.run : STEPS.walk)
    );
    events.on('intel:noise', ({ position, loudness }): void => hear(position, loudness));
    events.on('damage:dealt', (e): void => {
      if (!(e.target instanceof Soldier) || !e.target.alive) return;
      e.target.hurt(
        e.amount,
        e.point ?? e.target.position,
        e.incident ?? new THREE.Vector3(0, 1, 0)
      );
      if (!e.target.alive) e.killed = true;
      // A bullet tells where it came from, a blast does not.
      if (e.from) this.squad.learn(e.from);
    });
    events.on('explosion', (e): void => {
      if (e.kind === 'bomb') this.dust.raise(e.position, e.radius, time.elapsed);
      blast(this.agents, this.field, e);
    });
    events.on('actor:death', ({ actor, point, impulse }): void => {
      if (actor instanceof Soldier) this.fall(actor, point, impulse);
    });
    events.on('game:restart', (): void => this.reset());
  }

  /** Remove the previous run and start the opening countdown. */
  private reset(): void {
    this.clear();
    clearGrenades(this.grenades, this.phys);
    this.dust.clear();
    const { ctx } = this,
      player: Foe = {
        get alive(): boolean {
          return !ctx.get('player').health.dead;
        },
        get position(): THREE.Vector3 {
          return ctx.get('player').feetPosition;
        },
        target: (sample, out): THREE.Vector3 => this.playerPoint(sample, out),
      };
    this.squad = new Squad(this.field, [player]);
    this.wave = 0;
    // `?enemies=0` leaves the map empty; capture sessions stage their own.
    const empty = new URLSearchParams(globalThis.location?.search).get('enemies') === '0';
    this.nextAt = empty || ctx.config.deterministic ? Infinity : ctx.time.elapsed + OPENING;
  }

  /** The player's chest, head or neck, on the capsule that bullets hit. */
  playerPoint(sample: number, out: THREE.Vector3): THREE.Vector3 {
    const { hitbox, position, height } = this.ctx.get('player'),
      up = [Math.max(0.32, Math.min(height - 0.22, height * 0.62)), height - 0.12, height * 0.8][
        sample
      ];
    out.copy(position);
    if (hitbox)
      out.lerpVectors(
        _low.set(hitbox.ax, 0, hitbox.az),
        _high.set(hitbox.bx, 0, hitbox.bz),
        up / height
      );
    return out.setY(position.y + up);
  }

  /** Show the warm-up every mesh it will draw. */
  prewarmMaterials(): () => void {
    const stage = new THREE.Group(),
      { root, bones } = new Puppet(this.motion);
    stage.add(root);
    for (const model of this.models.values())
      for (const geometry of model.levels) {
        const mesh = dress(model, bones);
        mesh.geometry = geometry;
        stage.add(mesh);
      }
    this.ctx.scene.add(stage);
    this.ctx.get('render').patchMaterials(stage);
    return (): void => void stage.removeFromParent();
  }

  spawn(variant: VariantName, at: THREE.Vector3, yaw: number): Soldier {
    const soldier = new Soldier(
      this.squad,
      this.net,
      this.rng.fork(),
      this.motion,
      at,
      yaw,
      VARIANTS[variant]
    );
    this.bodies.set(soldier, this.embody(variant, soldier.puppet));
    return soldier;
  }
  private embody(variant: VariantName, puppet: Puppet): Body {
    const model = this.models.get(variant)!,
      mesh = dress(model, puppet.bones);
    puppet.sockets = model.sockets;
    puppet.root.add(mesh);
    this.root.add(puppet.root);
    return { puppet, mesh, model, height: 1.8 * VARIANTS[variant] };
  }
  /** Take a soldier out of the game at once. */
  remove(soldier: Soldier): void {
    this.take(soldier);
    this.squad.members = this.agents.filter((a): boolean => a !== soldier);
  }

  private fall(soldier: Soldier, point: THREE.Vector3, impulse: THREE.Vector3): void {
    const body = this.bodies.get(soldier);
    if (!body) return;
    this.bodies.delete(soldier);
    this.drop(body, soldier, soldier.velocity, soldier.scale).kick(point, impulse, 0.5);
  }
  private drop(body: Body, actor: unknown, velocity: THREE.Vector3, scale: number): Ragdoll {
    const ragdoll = this.phys.createRagdoll(
      actor,
      body.mesh.skeleton,
      scale,
      velocity.clone().multiplyScalar(0.6).setY(0)
    );
    this.bodies.set(ragdoll, body);
    return ragdoll;
  }
  /** What the death camera looks down on. */
  spawnPlayerCorpse(at: THREE.Vector3, yaw: number, impulse: THREE.Vector3 | null): void {
    const puppet = new Puppet(this.motion);
    puppet.root.position.copy(at);
    puppet.root.rotation.y = yaw;
    const body = this.embody('vanguard', puppet);
    puppet.root.updateMatrixWorld(true);
    const ragdoll = this.drop(body, null, new THREE.Vector3(), 1);
    if (impulse) ragdoll.kick(at.clone().setY(at.y + 1.15), impulse, 0.5);
  }
  /** Remove everyone, living and dead. */
  private clear(): void {
    for (const owner of this.bodies.keys()) this.take(owner);
  }
  private take(owner: Soldier | Ragdoll): void {
    const body = this.bodies.get(owner);
    if (!body) return;
    this.bodies.delete(owner);
    if (owner instanceof Soldier) owner.leave();
    else this.phys.removeRagdoll(owner);
    body.puppet.root.removeFromParent();
    body.mesh.skeleton.dispose();
  }

  update(dt: number, ctx: EngineContext): void {
    if (dt > 0) this.squad.update(dt);
    for (const a of this.agents) a.update(dt);
    this.squad.members = this.agents.filter((a): boolean => a.alive);
    updateGrenades(this.grenades, dt, ctx, this.phys);
    const pixels = (ctx.camera.projectionMatrix.elements[5] * ctx.canvas.height) / 2;
    for (const { puppet, mesh, model, height } of this.bodies.values()) {
      const away = Math.max(0.1, ctx.camera.position.distanceTo(puppet.joint('Hips', _low)));
      mesh.geometry = model.levels[levelFor((height * pixels) / away)];
    }
    this.direct(ctx.time.elapsed);
  }

  /** The next wave comes a while after the last soldier falls. */
  private direct(now: number): void {
    const { events } = this.ctx;
    if (this.nextAt === Infinity) {
      if (!this.wave || this.agents.length) return;
      this.nextAt = now + PAUSE;
      events.emit('wave:complete', { wave: this.wave, nextWave: this.wave + 1, delay: PAUSE });
    }
    if (now < this.nextAt) return;
    this.clear();
    this.squad = new Squad(this.field, this.squad.foes);
    const enemies = this.populate(WAVES[Math.min(this.wave, WAVES.length - 1)]);
    this.nextAt = enemies ? Infinity : now + 2;
    if (enemies) events.emit('wave:start', { wave: ++this.wave, enemies });
  }

  /** Put up to `count` soldiers where the player cannot see them. Returns how many fit. */
  populate(count: number): number {
    const eye = this.playerPoint(1, new THREE.Vector3()),
      taken: THREE.Vector3[] = [],
      { grid, phys, rng } = this;
    for (let tries = 0; taken.length < count && tries < 4000; tries++) {
      const at = new THREE.Vector3().fromArray(grid.at, rng.int(0, grid.size - 1) * 3),
        away = at.distanceTo(eye);
      if (away < SPAWN.near || away > SPAWN.far) continue;
      if (taken.some((t): boolean => t.distanceTo(at) < SPAWN.apart)) continue;
      if ([0.3, 1, 1.7].some((h): boolean => phys.lineOfSight(eye, _low.copy(at).setY(at.y + h))))
        continue;
      this.spawn(
        VARIANT_NAMES[taken.length % VARIANT_NAMES.length],
        at,
        rng.range(-Math.PI, Math.PI)
      );
      taken.push(at);
    }
    return taken.length;
  }

  fillHud(h: WaveHudState): void {
    h.wave = this.wave;
    h.enemiesRemaining = this.agents.length;
    h.waveIncoming = this.nextAt < Infinity;
    h.nextWaveIn = h.waveIncoming ? Math.max(0, Math.ceil(this.nextAt - this.ctx.time.elapsed)) : 0;
  }
}
const _low = new THREE.Vector3();
const _high = new THREE.Vector3();
