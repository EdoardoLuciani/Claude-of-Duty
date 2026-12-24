/** Enemy body, perception, combat and per-bone damage.
 * Sight requires cone/LOS plus a reaction delay; hearing supplies uncertain evidence.
 * Squad intent coordinates cover, peeking, suppression, grenades and repositioning.
 * Death transfers the live skeleton and impact impulse to physics.
 */

import * as THREE from 'three';

import type { EngineContext } from '../core/context.ts';
import type { EngineEventMap } from '../core/events.ts';
import type { Rng } from '../core/rng.ts';
import type { PhysicsSystem } from '../physics/index.ts';
import { EVIDENCE, STATE } from './agent-state.ts';
import type { AiState } from './agent-state.ts';
import { Animator } from './animator.ts';
import { INFANTRY } from './capabilities.ts';
import { Combat, RELOCATE_GIVE_UP } from './combat.ts';
import { CoverPeek } from './cover-peek.ts';
import { FiringPositions } from './firing-positions.ts';
import { GrenadeThrow } from './grenade-throw.ts';
import type { AiSystem } from './index.ts';
import { LadderClimb } from './ladder-climb.ts';
import { Locomotion } from './locomotion.ts';
import type { BakedCoverPoint } from './nav-format.ts';
import type { CoverMap, NavCache } from './nav.ts';
import { Patrol } from './patrol.ts';
import { StuckRecovery } from './recovery.ts';
import { Reposition } from './reposition.ts';
import { Rifle } from './rifle.ts';
import { RIG } from './rig.ts';
import { EVIDENCE_TTL, Search, SEARCH_DURATION, SEARCH_RADIUS } from './search.ts';
import type { SoldierModel } from './soldier.ts';
import type { Squad } from './squad.ts';
import { Travel } from './travel.ts';
import { acquireSeconds, COMBAT, COVER_ARRIVE, TACTICS } from './tuning.ts';
import { Vault } from './vault.ts';

const VISUAL_LOCK = 2;
const SOUND_ERROR = 6;

const HITBOXES: Array<[string, string, string, number, number]> = [
  ['head', 'Head', 'HeadTop', 0.098, 4.0],
  ['torso', 'Spine1', 'Neck', 0.185, 1.0],
  ['torso', 'Hips', 'Spine1', 0.175, 0.9],
  ['arm', 'UpperArmR', 'HandR', 0.072, 0.65],
  ['arm', 'UpperArmL', 'HandL', 0.072, 0.65],
  ['leg', 'UpLegR', 'FootR', 0.105, 0.7],
  ['leg', 'UpLegL', 'FootL', 0.105, 0.7],
];

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _boneA = new THREE.Vector3();
const _boneB = new THREE.Vector3();

let _nextId = 1;

/** A capture-staged actor: excluded from combat bookkeeping and driven by `update`. */
export interface StagedAgent {
  noDamage?: boolean;
  update(agent: Agent, dt: number): void;
}
export interface AgentOptions {
  variant?: string;
  position?: THREE.Vector3;
  yaw?: number;
  silentDeath?: boolean;
  team?: number;
  friendly?: boolean;
  name?: string;
  squad?: Squad | null;
  patrol?: THREE.Vector3[] | null;
}

export class Agent {
  declare ai: AiSystem;
  declare ctx: EngineContext;
  id: number = _nextId++;
  declare ragdoll: ReturnType<PhysicsSystem['createRagdoll']> | null;
  declare deadTime: number | undefined;
  declare rng: Rng;
  declare variantName: string;
  declare def: SoldierModel;
  declare scale: number;
  declare bones: ReturnType<typeof RIG.createSkeleton>['bones'];
  declare mesh: THREE.SkinnedMesh;
  group: THREE.Group = new THREE.Group();
  declare mass: number;
  declare position: THREE.Vector3;
  declare yaw: number;
  declare targetYaw: number;
  declare animator: Animator;
  declare phys: PhysicsSystem;
  declare height: number;
  declare radius: number;
  declare controller: ReturnType<PhysicsSystem['createCharacter']> | null;
  velocity: THREE.Vector3 = new THREE.Vector3();
  grounded: boolean = true;
  colliders: ReturnType<PhysicsSystem['addCollider']>[] = [];
  health: number = 100;
  maxHealth: number = 100;
  alive: boolean = true;
  state: AiState = STATE.IDLE;
  stateTime: number = 0;
  declare squad: Squad | null;
  declare team: number;
  declare silentDeath: boolean;
  declare eyeHeight: number;
  viewRange: number = COMBAT.viewRange;
  viewCos: number = Math.cos((COMBAT.viewConeDeg * Math.PI) / 180 / 2);
  awareness: number = 0; // 0..1 build-up before the target is acknowledged
  hasTarget: boolean = false;
  targetVisible: boolean = false;
  targetSample: number = -1; // 0 chest, 1 head, 2 upper body; diagnostic only
  lastKnown: THREE.Vector3 = new THREE.Vector3();
  lastKnownAge: number = Infinity;
  lastKnownKind: string | null = null;
  visualAge: number = Infinity; // independent of hearing, reports and HUD sightings
  lastSeen: number = -Infinity;
  lastFired: number = -Infinity;
  declare lastSeenX: number;
  declare lastSeenZ: number;
  declare fireX: number;
  declare fireZ: number;
  suppression: number = 0;
  /** Shots that already suppressed this actor: the 96 live projectile slots plus instantaneous AI rounds. */
  private suppressedShots: Float64Array = new Float64Array(128);
  private suppressedCursor: number = 0;
  alertness: number = 0;
  private _impactCooldown: number = 0;
  aimTarget: THREE.Vector3 = new THREE.Vector3();
  aimWeight: number = 0;
  wantFire: boolean = false;
  role: string = 'pin';
  combatAction: string | null = null;
  desiredSpeed: number = 0;
  speed: number = 0;
  crouch: boolean = false;
  cover: BakedCoverPoint | null = null;
  coverPos: THREE.Vector3 = new THREE.Vector3();
  /** set by AiSystem._updateRelevance: nothing this actor does reaches a pixel */
  lodIrrelevant: boolean = false;
  /** Level of detail the mesh shows; see AiSystem._updateRelevance. */
  level: number = 0;
  private _animSkip: number = 0;
  private _animAccum: number = 0;
  private readonly _eye: THREE.Vector3 = new THREE.Vector3();
  private readonly _stepPayload: EngineEventMap['ai:footstep'] = {
    position: new THREE.Vector3(),
    surface: 'concrete',
    gait: 'walk',
  };
  clip: string = 'idle';
  declare navStart: NavCache;
  declare navGoal: NavCache;
  declare name?: string;
  declare friendly?: boolean;
  declare isPlayerCorpse?: boolean;
  declare staged?: StagedAgent;
  declare hudX?: number;
  declare hudZ?: number;
  declare hudFade?: number;
  // Each behaviour owns its state; what they share is above.
  readonly travel: Travel;
  readonly locomotion: Locomotion;
  readonly climb: LadderClimb;
  readonly vault: Vault;
  readonly recovery: StuckRecovery;
  readonly patrol: Patrol;
  readonly search: Search;
  readonly positions: FiringPositions;
  readonly combat: Combat;
  readonly peek: CoverPeek;
  readonly reposition: Reposition;
  readonly rifle: Rifle;
  readonly grenade: GrenadeThrow;

  constructor(ai: AiSystem, opts: AgentOptions = {}) {
    this.ai = ai;
    this.ctx = ai.ctx;
    this.rng = ai.rng.fork();
    this.variantName = opts.variant ?? 'vanguard';
    const def = ai.variant(this.variantName);
    this.def = def;
    this.scale = def.scale;

    const { bones, skeleton, root } = RIG.createSkeleton();
    this.bones = bones;
    this.mesh = new THREE.SkinnedMesh(def.levels[0], def.material);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = true;
    this.mesh.userData.agent = this;
    this.group.name = `enemy${this.id}`;
    this.group.add(root);
    this.group.add(this.mesh);
    this.mesh.bind(skeleton);
    this.group.scale.setScalar(this.scale);
    ai.root.add(this.group);

    /** Physics looks for these when it adopts the skeleton on death. */
    this.mass = 82 * this.scale;

    this.position = new THREE.Vector3().copy(opts.position ?? new THREE.Vector3());
    this.yaw = opts.yaw ?? 0;
    this.targetYaw = this.yaw;
    this.group.position.copy(this.position);
    this.group.rotation.y = this.yaw;
    // The bones' world matrices are derived from the group's, so the group has
    // to be current before anything reads them — including the very first
    // animator pass and a same-frame ragdoll hand-off.
    this.group.updateMatrixWorld(true);

    this.animator = new Animator(RIG, bones, {
      weapon: def.weapon,
      scale: this.scale,
      probe: (x, z, fromY, out): boolean => this.ai.probeGround(x, z, fromY, out),
    });

    const phys = this.ctx.get('physics');
    this.phys = phys;
    this.height = INFANTRY.height * this.scale;
    this.radius = INFANTRY.radius * this.scale;
    this.controller = phys.createCharacter({
      radius: this.radius,
      height: this.height,
      position: this.position,
      stepHeight: INFANTRY.stepHeight,
      slopeLimit: INFANTRY.slopeRadians,
    });
    const navCache = (): NavCache => ({
      nav: null,
      version: -1,
      ref: 0,
      radius: this.radius,
      height: this.height,
      position: new THREE.Vector3(),
      point: new THREE.Vector3(),
    });
    this.navStart = navCache();
    this.navGoal = navCache();

    for (const [part, , , r, dmg] of HITBOXES) {
      const c = phys.addCollider({
        shape: 'capsule',
        layer: phys.LAYER.ACTOR,
        surface: 'flesh',
        owner: this,
        part,
        radius: r * this.scale,
        damageScale: dmg,
      });
      this.colliders.push(c);
    }

    this.squad = opts.squad ?? null;
    this.team = opts.team ?? 1;
    // Player death creates a visual-only corpse through this same ragdoll path;
    // it must not masquerade as an enemy kill in the killfeed/wave director.
    this.silentDeath = opts.silentDeath === true;

    this.eyeHeight = RIG.eyeHeight * this.scale;
    this.lastSeenX = this.position.x;
    this.lastSeenZ = this.position.z;
    this.fireX = this.position.x;
    this.fireZ = this.position.z;

    this.travel = new Travel(this);
    this.locomotion = new Locomotion(this);
    this.climb = new LadderClimb(this);
    this.vault = new Vault(this);
    this.recovery = new StuckRecovery(this);
    this.patrol = new Patrol(this, opts.patrol ?? null);
    this.search = new Search(this);
    this.positions = new FiringPositions(this);
    this.combat = new Combat(this);
    this.reposition = new Reposition(this);
    // These three draw from the actor's seeded stream, in this order.
    this.rifle = new Rifle(this);
    this.peek = new CoverPeek(this);
    this.grenade = new GrenadeThrow(this);
  }

  get coverMap(): CoverMap {
    const cover = this.ai.cover;
    if (!cover) throw new Error('[ai] cover used before navigation readiness');
    return cover;
  }

  get eye(): THREE.Vector3 {
    return this._eye.set(this.position.x, this.position.y + this.eyeHeight, this.position.z);
  }

  update(dt: number): void {
    if (!this.alive) return;
    if (dt <= 0) {
      this.drive(0);
      return;
    }
    if (this.lastKnownAge < 1e6) this.lastKnownAge += dt;
    if (this.climb.live) {
      // Perception is suspended, but retained visual acquisition still expires.
      this.visualAge += dt;
      if (this.visualAge > TACTICS.visualMemory) this.hasTarget = false;
      this.climb.update(dt);
      this.drive(dt);
      return;
    }
    // Under the map they stay on the minimap and cannot be damaged, so the wave never ends.
    if (this.position.y < -3) {
      this.silentDeath = true;
      this.die(this.position, null, 0);
      return;
    }
    this.stateTime += dt;
    this.suppression = Math.max(0, this.suppression - dt * COMBAT.suppressDecay);
    this._impactCooldown = Math.max(0, this._impactCooldown - dt);
    this.rifle.fireCooldown -= dt;
    this.rifle.burstCooldown -= dt;
    this.grenade.cooldown -= dt;
    this.peek.timer -= dt;
    this.travel.repathTimer -= dt;
    this.vault.cooldown -= dt;

    // a path the frame budget deferred: ask again before anything else does
    if (this.travel.pathPending) this.travel.goTo(this.travel.pendingDest);

    this.sense(dt);
    if (this.reposition.plan) this.reposition.finishPlan();
    if (this.recovery.active || this.vault.active) {
      this.wantFire = false;
      this.crouch = false;
      this.desiredSpeed = 1.5;
    } else this.think(dt);
    this.locomotion.update(dt);
    this.recovery.update(dt);
    this.rifle.update(dt);
    this.rifle.updateFireBlock();
    this.drive(dt);
  }

  sense(dt: number): void {
    this.visualAge += dt;
    this.targetSample = -1;
    const disabled = this.ai.ctx.get('player').hitbox?.enabled === false;
    let player = disabled ? null : this.ai.playerPosition(_v3);
    if (!player) {
      this.targetVisible = false;
      if (this.visualAge > TACTICS.visualMemory) this.hasTarget = false;
      return;
    }
    const eye = this.eye;
    let dist = 0,
      visible = false;
    const fx = Math.sin(this.yaw),
      fz = Math.cos(this.yaw);
    const cone = this.hasTarget ? -0.2 : this.viewCos - this.alertness * 0.25;
    // Chest first: the common open-combat case still needs only one ray.
    // Each fallback must pass its own cone/range/LOS; awareness advances ONCE.
    for (let sample = 0; sample < 3; sample++) {
      if (sample) player = this.ai.playerPosition(_v3, sample);
      const to = _dir.copy(player).sub(eye);
      dist = to.length();
      const dot = (fx * to.x + fz * to.z) / Math.max(dist, 0.001);
      if (dist >= this.viewRange || (dot <= cone && dist >= COMBAT.closeAcquire)) continue;
      visible =
        !this.ai.dustBlocks(eye, player) &&
        this.phys.lineOfSight(eye, player, this.phys.MASK.SIGHT);
      if (visible) {
        this.targetSample = sample;
        break;
      }
    }
    this.targetVisible = visible;

    if (visible) {
      // reaction: fast head-on and close, slow at the edge of vision
      this.awareness = Math.min(1, this.awareness + dt / acquireSeconds(dist, this.alertness));
      this.noteEvidence(player, EVIDENCE.VISUAL, 0);
      this.alertness = 1;
      if (this.awareness >= 1) {
        if (!this.hasTarget)
          this.ctx.events.emit('ai:bark', {
            kind: 'spot',
            position: this.position,
            voice: this.id,
          });
        this.hasTarget = true;
      }
    } else {
      this.awareness = Math.max(0, this.awareness - dt * COMBAT.acquireDecay);
      if (this.hasTarget && this.visualAge > TACTICS.visualMemory) this.hasTarget = false;
    }
  }

  /** A gunshot or footstep heard from `pos` with a given loudness (metres). */
  hear(pos: THREE.Vector3, loudness: number, kind = EVIDENCE.SOUND): void {
    if (!this.alive) return;
    const d = this.position.distanceTo(pos);
    if (d > loudness) return;
    const strength = 1 - d / loudness;
    this.alertness = Math.max(this.alertness, Math.min(1, 0.35 + strength));
    const err = (1 - strength) * SOUND_ERROR;
    const ang = this.rng.float() * Math.PI * 2;
    _v.set(pos.x + Math.cos(ang) * err, pos.y, pos.z + Math.sin(ang) * err);
    this.noteEvidence(_v, kind, 0);
    // hearing alone never grants a target; it turns the head and the body
    if (this.awareness < 0.85) this.awareness = Math.min(0.85, this.awareness + strength * 0.5);
    if (this.state === STATE.IDLE || this.state === STATE.PATROL) this.setState(STATE.ALERT);
  }

  /** Impact locations are danger, not shooter locations. Penetration exits
   * cannot stack a dozen suppression impulses from one round in one frame. */
  hearImpact(pos: THREE.Vector3): void {
    const d = this.position.distanceTo(pos);
    if (d >= 12) return;
    this.alertness = Math.max(this.alertness, 0.5);
    if (d < 3.2 && this._impactCooldown <= 0) {
      this.suppress(0.5 * (1 - d / 3.2));
      this._impactCooldown = TACTICS.impactInterval;
    }
  }

  /** Record a contact. Reports never rejuvenate an unexpired clock. */
  noteEvidence(pos: THREE.Vector3, kind: string, age: number): boolean {
    const had = this.lastKnownAge < 1e6;
    // A crack never blocks better evidence, such as the direction of the hit that follows it.
    const located = had && this.lastKnownKind !== EVIDENCE.CRACK;
    if (kind === EVIDENCE.REPORT) {
      if (located && this.lastKnownAge < EVIDENCE_TTL) return false;
    } else {
      if (kind === EVIDENCE.CRACK && located && this.lastKnownAge < TACTICS.gunfireLock)
        return false;
      if (
        this.lastKnownKind === EVIDENCE.GUNFIRE &&
        kind === EVIDENCE.SOUND &&
        this.lastKnownAge < TACTICS.gunfireLock
      )
        return false;
      if (located && age > this.lastKnownAge) return false;
      if (
        this.lastKnownKind === EVIDENCE.VISUAL &&
        this.lastKnownAge < VISUAL_LOCK &&
        kind !== EVIDENCE.VISUAL
      )
        return false;
    }

    const jump = !had || this.lastKnown.distanceToSquared(pos) > 4;
    this.lastKnown.copy(pos);
    this.lastKnownKind = kind;
    this.lastKnownAge = age;
    if (kind === EVIDENCE.VISUAL) this.visualAge = age;

    if (kind === EVIDENCE.REPORT) return true;
    if (this.state === STATE.ALERT) {
      if (this.search.until <= 0) this.search.begin();
      else if (
        jump &&
        !this.climb.live &&
        !this.recovery.active &&
        !this.vault.active &&
        ((!this.travel.hasMoveTarget && !this.travel.pathPending) ||
          this.search.origin.distanceToSquared(pos) > (SEARCH_RADIUS * 2) ** 2)
      ) {
        // Noisy nearby sounds update evidence without cancelling a valid route.
        if (age < 0.25) this.search.until = this.stateTime + SEARCH_DURATION;
        this.search.rebuild();
      }
    }
    return true;
  }

  /** Give up the claimed cover point, so another soldier can take it. */
  releaseCover(): void {
    this.ai.cover?.release(this.id);
    this.cover = null;
  }

  /** Rounds cracking past raise suppression, which drives the flinch + duck. */
  suppress(amount: number): void {
    if (!this.alive) return;
    this.suppression = Math.min(COMBAT.suppressMax, this.suppression + amount);
    this.alertness = 1;
  }

  /** Suppress once per shot, however many segments of its flight pass by. */
  suppressByShot(shot: number | undefined, amount: number): void {
    if (shot) {
      if (this.suppressedShots.includes(shot)) return;
      this.suppressedShots[this.suppressedCursor++ % this.suppressedShots.length] = shot;
    }
    this.suppress(amount);
  }

  setState(s: AiState): void {
    if (this.climb.live) return;
    if (this.state === s) return;
    const prev = this.state;
    this.state = s;
    this.stateTime = 0;
    this.wantFire = false;
    this.combat.relocateWait = 0;
    this.peek.wait = 0;
    this.combat.coverHold = 0;
    if (s !== STATE.COMBAT) {
      this.peek.end();
      this.reposition.active = false;
    }
    if (s === STATE.SUPPRESSED) this.travel.repathTimer = 0;
    if (s === STATE.ALERT) this.search.begin();
    else if (prev === STATE.ALERT) this.search.finish();
    if (s === STATE.COMBAT || s === STATE.ALERT) {
      this.patrol.holding = false;
      this.patrol.wait = 0;
      this.patrol.failStreak = 0;
    }
  }

  think(dt: number): void {
    if (this.climb.live) {
      this.wantFire = false;
      return;
    }
    this.wantFire = false;
    this.combatAction = null;
    this.combat.clock += dt;
    // Incoming fire sends a covered fighter back to protection before another
    // peek. Without cover, keep fighting while the normal picker finds shelter.
    if (
      this.state === STATE.COMBAT &&
      this.cover &&
      this.suppression >= TACTICS.strongSuppression
    ) {
      this.setState(STATE.SUPPRESSED);
    }
    if (this.reposition.update()) return;
    if (this.combat.engageClose(dt)) return;
    if (this.combat.tryElevation(dt)) return;
    switch (this.state) {
      case STATE.IDLE:
        this.desiredSpeed = 0;
        this.crouch = false;
        if (this.hasTarget && this.canFireAtLastKnown()) this.combat.enter();
        else if (this.patrol.points && this.stateTime > 2.5) this.setState(STATE.PATROL);
        break;

      case STATE.PATROL:
        this.crouch = false;
        if (this.hasTarget && this.canFireAtLastKnown()) this.combat.enter();
        else this.patrol.update(dt);
        break;

      case STATE.ALERT: {
        this.crouch = false;
        // Seeing over a roof edge is not a firing position. Finish the useful
        // approach until the rifle lane clears instead of cancelling the climb.
        const ready =
          this.hasTarget &&
          this.canFireAtLastKnown() &&
          (!(this.travel.hasMoveTarget || this.travel.pathPending || this.search.firing) ||
            this.rifle.laneClear(this.lastKnown));
        this.search.laneTime = ready ? this.search.laneTime + dt : 0;
        // Recovery needs a stable lane, not one clear animation frame that
        // abandons the approach at the same ineffective position again.
        if (ready && (!this.search.firing || this.search.laneTime >= TACTICS.firingLaneSettle)) {
          this.combat.enter();
          break;
        }
        if (this.search.until > 0) {
          this.search.update(dt);
          if (this.search.until <= 0) {
            this.setState(this.patrol.points ? STATE.PATROL : STATE.IDLE);
          }
          break;
        }
        this.desiredSpeed = 0;
        if (this.stateTime > 12) this.setState(this.patrol.points ? STATE.PATROL : STATE.IDLE);
        break;
      }

      case STATE.COMBAT:
        this.combat.update(dt);
        break;

      case STATE.SUPPRESSED: {
        this.wantFire = false;
        const height = INFANTRY.crouchHeight * this.scale;
        if (!this.cover || !this.coverMap.protects(this.coverPos, this.lastKnown, height)) {
          this.releaseCover();
          this.setState(STATE.COMBAT);
          this.combat.update(dt);
          break;
        }
        const safe =
          this.position.distanceTo(this.coverPos) < COVER_ARRIVE &&
          this.coverMap.protects(this.position, this.lastKnown, height);
        this.crouch = safe;
        this.aimWeight = safe ? 0.55 : 1;
        this.combatAction = safe ? 'suppressed-hide' : 'suppressed-move';
        this.desiredSpeed = safe ? 0 : TACTICS.suppressedMoveSpeed;
        if (
          !safe &&
          !this.travel.pathPending &&
          this.travel.repathTimer <= 0 &&
          (!this.travel.hasMoveTarget ||
            this.travel.moveTarget.distanceToSquared(this.coverPos) > 0.01)
        ) {
          this.travel.goTo(this.coverPos);
          this.travel.repathTimer = 0.5;
        }
        if (this.suppression < TACTICS.suppressionRelease) this.setState(STATE.COMBAT);
        break;
      }

      case STATE.FLANK: {
        this.crouch = false;
        this.desiredSpeed = 4.4;
        this.wantFire = false;
        if (
          this.position.distanceTo(this.travel.moveTarget) < 1.2 ||
          (!this.travel.hasMoveTarget && !this.travel.pathPending) ||
          this.stateTime > 20 ||
          (this.travel.pathPending &&
            !this.travel.hasMoveTarget &&
            this.stateTime > RELOCATE_GIVE_UP)
        ) {
          if (this.travel.pathPending && !this.travel.hasMoveTarget)
            this.travel.pathPending = false;
          this.setState(STATE.COMBAT);
          this.cover = null;
        }
        if (this.suppression > 1.0) this.setState(STATE.COMBAT);
        break;
      }

      case STATE.RETREAT: {
        this.crouch = false;
        this.desiredSpeed = 4.6;
        this.wantFire = false;
        if (!this.travel.hasMoveTarget || this.position.distanceTo(this.travel.moveTarget) < 1.2) {
          this.setState(STATE.COMBAT);
        }
        if (this.health > 45 && this.stateTime > 4) this.setState(STATE.COMBAT);
        break;
      }
    }

    // Suppression is not a firing veto. Outside verified protection, retain
    // acquired defensive fire without cancelling the route to shelter/retreat.
    if (
      (this.state === STATE.SUPPRESSED && !this.crouch) ||
      (this.suppression >= TACTICS.strongSuppression &&
        (this.state === STATE.COMBAT || this.state === STATE.FLANK || this.state === STATE.RETREAT))
    ) {
      this.wantFire =
        this.hasTarget &&
        this.position.distanceTo(this.lastKnown) < this.rifle.range &&
        this.canFireAtLastKnown();
      this.aimWeight = this.wantFire ? 1 : 0.55;
      this.combatAction =
        this.desiredSpeed > 0 && (this.travel.hasMoveTarget || this.travel.pathPending)
          ? 'suppressed-move'
          : 'suppressed-engage';
    }
  }

  canFireAtLastKnown(): boolean {
    return (
      this.targetVisible ||
      (this.lastKnownKind === EVIDENCE.VISUAL && this.lastKnownAge < TACTICS.suppressFireAge)
    );
  }

  /**
   * Take a hit.
   * @param amount  post-falloff damage
   * @param part    'head' | 'torso' | 'arm' | 'leg'
   * @param point   world impact point
   * @param dir     incident direction (unit)
   */
  applyDamage(amount: number, part: string, point: THREE.Vector3, dir?: THREE.Vector3): void {
    if (!this.alive) return;
    this.health -= amount;
    this.alertness = 1;
    this.suppression = Math.min(COMBAT.suppressMax, this.suppression + 0.35);
    // knowing where it came from
    if (dir) {
      _v.copy(point).addScaledVector(dir, -14);
      this.noteEvidence(_v, EVIDENCE.FIRE, 0.4);
    }
    if (this.state === STATE.IDLE || this.state === STATE.PATROL) this.setState(STATE.ALERT);

    if (this.health <= 0) {
      this.die(point, dir ?? null, amount);
      return;
    }
    // hit reaction by region, with the side the round came from
    const side = dir ? Math.sign(dir.x * Math.cos(this.yaw) - dir.z * Math.sin(this.yaw)) || 1 : 1;
    const region =
      part === 'head'
        ? 'head'
        : part === 'arm'
          ? this._sideOf(point) < 0
            ? 'armR'
            : 'armL'
          : part === 'leg'
            ? this._sideOf(point) < 0
              ? 'legR'
              : 'legL'
            : 'torso';
    this.animator.hit(region, side, Math.min(1.4, 0.5 + amount / 45));
    if (part === 'leg') this.speed *= 0.4;
  }

  /** Which side of the body a world point is on: <0 right, >0 left. */
  private _sideOf(p: THREE.Vector3): number {
    const dx = p.x - this.position.x;
    const dz = p.z - this.position.z;
    return dx * Math.cos(this.yaw) - dz * Math.sin(this.yaw);
  }

  die(point: THREE.Vector3, dir: THREE.Vector3 | null, amount = 30): void {
    if (!this.alive) return;
    // Evaluate the current controller-rooted pose before handing it to ragdoll.
    if (this.climb.live) {
      this.lodIrrelevant = false;
      this.drive(0);
    }
    this.climb.release();
    this.travel.cancelProof();
    this.peek.end();
    this.search.clear();
    this.squad?.noteDeath(this);
    this.alive = false;
    this.state = STATE.DEAD;
    this.wantFire = false;
    this.animator.enabled = false;
    this.ai.cover?.release(this.id);
    if (this.controller) this.phys.removeCharacter(this.controller);
    this.controller = null;
    for (const c of this.colliders) this.phys.removeCollider(c);
    this.colliders.length = 0;

    // Impulse is N·s, and the ragdoll turns it into a velocity change on the
    // particles it lands near: a 5.56 round carries ~4 N·s, so anything in the
    // hundreds launches the body across the street instead of dropping it.
    this.group.updateMatrixWorld(true);
    const impulse = _v2
      .copy(dir ?? _v.set(0, 0, 1))
      .normalize()
      .multiplyScalar(Math.min(5.5, 1.5 + amount * 0.02));
    const hitPoint = point;

    // Own the hand-off: build the capsule spec from the *live* animated pose,
    // hand it to the solver and let it drive the skeleton from here.
    const rd = this._makeRagdoll(impulse, hitPoint);
    if (rd) this.ragdoll = rd;
    if (!this.silentDeath) {
      this.ctx.events.emit('actor:death', {
        actor: this,
        point: hitPoint,
        impulse,
        headshot: false,
      });
    }
    this.deadTime = 0;
  }

  /**
   * Hand the live pose to the ragdoll solver. `physics` derives the capsule
   * chain from the skeleton itself, so the doll starts exactly in the pose the
   * animator left — the death has no pop. `radiusRatio` fattens the capsules
   * (its default is thin enough that a settled body reads as a pancake).
   */
  private _makeRagdoll(
    impulse: THREE.Vector3,
    point: THREE.Vector3
  ): import('../physics/ragdoll.ts').Ragdoll | null {
    const phys = this.phys;
    // Fat capsules that start half-buried in the floor tunnel straight through
    // it: the contact normal flips once a bone's axis is on the far side. Lift
    // the pose clear of the ground for the one frame it takes to build the doll,
    // then put the group back — the body drops the 15 cm invisibly.
    const lift = 0.15 * this.scale;
    this.group.position.y += lift;
    this.group.updateMatrixWorld(true);
    const rd = phys.createRagdollFromSkeleton(this.mesh, {
      actor: this,
      mass: this.mass,
      radiusRatio: 0.42,
      cone: 74,
      twist: 38,
      iterations: 8,
      velocity: new THREE.Vector3(this.velocity.x * 0.6, 0, this.velocity.z * 0.6),
    });
    this.group.position.y -= lift;
    this.group.updateMatrixWorld(true);
    if (!rd) return null;
    // wide radius: a tight one dumps all of it into whichever light bone is
    // nearest and whips the limb across the street
    rd.applyImpulse(point.x, point.y, point.z, impulse.x, impulse.y, impulse.z, 0.85);
    return rd;
  }

  drive(dt: number): void {
    this.group.position.copy(this.position);
    this.group.rotation.y = this.yaw;
    this.group.updateMatrixWorld(true);

    const moving = this.speed > 0.25;
    let clip: 'crouchIdle' | 'crouchWalk' | 'hurtIdle' | 'idle' | 'run' | 'walk';
    if (this.crouch) clip = moving ? 'crouchWalk' : 'crouchIdle';
    else if (this.speed > 2.6) clip = 'run';
    else if (moving) clip = 'walk';
    else clip = this.health < 35 ? 'hurtIdle' : 'idle';
    this.clip = clip;

    const an = this.animator;
    an.setState({
      clip,
      speed: this.speed,
      crouch: this.crouch,
      aimTarget: this.aimTarget,
      lookTarget:
        this.hasTarget || this.lastKnownAge < 4 || this.search.until > 0
          ? this.lastKnown
          : this.aimTarget,
      aimWeight: this.aimWeight,
      suppress: Math.min(1, this.suppression * 0.8),
    });

    // ANIMATION RATE LOD. The pose write, the three IK chains and the two foot
    // ground rays are the whole per-actor cost, and for an actor that cannot
    // reach a pixel this frame (see AiSystem._updateRelevance) they buy nothing.
    // Evaluate a third as often and hand the solver the accumulated dt, so the
    // stride phase, the recoil envelope and the reload timeline stay on the same
    // clock — nothing skates or slides when the actor becomes visible again, and
    // the frame it does become visible is always a full evaluation because
    // lodIrrelevant is false by then.
    this._animAccum += dt;
    if (this.lodIrrelevant) {
      if (this._animSkip > 0) {
        this._animSkip--;
        return;
      }
      this._animSkip = 2; // one evaluation in three while nothing can see it
    } else {
      this._animSkip = 0;
    }
    an.update(this._animAccum, this.ctx.time.elapsed);
    this._animAccum = 0;

    // Airborne or vaulting the stride phase still ticks, but nobody lands.
    if (an.footfall && this.grounded && !an.vaulting) {
      const p = this._stepPayload;
      p.position.copy(this.position);
      p.surface = this.controller?.groundSurfaceName ?? 'concrete';
      p.gait = clip === 'run' ? 'run' : clip === 'crouchWalk' ? 'crouch' : 'walk';
      this.ctx.events.emit('ai:footstep', p);
    }
  }

  /** Push the hit capsules onto the animated skeleton. */
  syncHitboxes(): void {
    if (!this.alive) return;
    const an = this.animator;
    // Colliders are created in HITBOXES order and only ever cleared together.
    for (let i = 0; i < this.colliders.length; i++) {
      const c = this.colliders[i];
      const box = HITBOXES[i];
      an.bonePos(box[1], _boneA);
      an.bonePos(box[2], _boneB);
      c.setSegment(_boneA.x, _boneA.y, _boneA.z, _boneB.x, _boneB.y, _boneB.z);
    }
  }

  dispose(): void {
    this.climb.release();
    this.travel.cancelProof();
    this.peek.end();
    this.search.clear();
    this.releaseCover();
    this.alive = false;
    this.wantFire = false;
    this.travel.stop();
    if (this.controller) this.phys.removeCharacter(this.controller);
    this.controller = null;
    for (const c of this.colliders) this.phys.removeCollider(c);
    this.colliders.length = 0;
    if (this.ragdoll) this.phys.removeRagdoll(this.ragdoll);
    this.ragdoll = null;
    this.group.parent?.remove(this.group);
  }
}
