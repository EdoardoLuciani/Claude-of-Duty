/** Player movement, camera feel and health. Public/event contracts: ARCHITECTURE.md.
 * Position is the interpolated capsule foot; eyePosition is the composed camera.
 * Collision belongs to physics.createCharacter(), not the movement state machine.
 * Weapon ADS drives camera FOV, sway and movement through setAdsProgress().
 */

import * as THREE from 'three';

import type { EngineContext, SystemId } from '../core/context.ts';
import type { EngineEventMap } from '../core/events.ts';
import { clamp, clamp01, DEG, lerp, smootherstep } from '../core/math.ts';
import type { Collider, PhysicsSystem } from '../physics/index.ts';
import { CameraRig } from './camera.ts';
import { HealController, type HealHudState } from './heal.ts';
import { Health } from './health.ts';
import { LowHealthPass } from './lowhealth.ts';
import { Movement } from './movement.ts';
import type { PlayerMoveState } from './movement.ts';
import { CAMERA, FOOTSTEP, HEALTH, JUMP_SPEED, MOVE, STANCE } from './tuning.ts';

/** Presentation adds leaning without inventing a locomotion transition. */
export type PlayerState = PlayerMoveState | 'lean';

interface PlayerHudState extends HealHudState {
  health: number;
  maxHealth: number;
  armour: number;
  hurt: number;
  pulse: number;
}

const _path = new THREE.Line3();
const DEATH_CAMERA_TIME = 3.2; // seconds
const DEATH_CAMERA_FOV = 54;

export class PlayerSystem {
  private recoveryFloor = -Infinity;
  declare movement: Movement;
  declare rig: CameraRig;
  declare health: Health;
  declare healCtrl: HealController;
  // A Camera's lookAt uses -Z as forward; a plain Object3D uses +Z and would
  // make the final quaternion face exactly away from the corpse.
  _deathLook: THREE.PerspectiveCamera = new THREE.PerspectiveCamera();
  declare ctx: EngineContext;
  declare physics: PhysicsSystem;
  /** The held weapon's own ADS look sensitivity, if it has one. Published by `weapons`. */

  static readonly id = 'player';
  static readonly deps: SystemId[] = ['physics', 'world', 'render'];

  /** Lets `ai` / `physics` recognise the local player from an owner pointer. */
  isPlayer: boolean = true;
  lowHealthPass: LowHealthPass | null = null;
  hitbox: Collider | null = null;
  _nearMissShots: Float64Array = new Float64Array(64);
  _nearMissCursor: number = 0;
  controlEnabled: boolean = true;
  _lookFrame: number = -1;
  // Death camera. The local body is not rendered in first person, so death
  // hands a corpse to `ai` and then cranes the world camera above it. All
  // values are retained here so the one-off transition allocates nothing per
  // frame.
  _death: {
    active: boolean;
    elapsed: number;
    target: THREE.Vector3;
    startPosition: THREE.Vector3;
    endPosition: THREE.Vector3;
    startQuaternion: THREE.Quaternion;
    endQuaternion: THREE.Quaternion;
    startFov: number;
  } = {
    active: false,
    elapsed: 0,
    target: new THREE.Vector3(),
    startPosition: new THREE.Vector3(),
    endPosition: new THREE.Vector3(),
    startQuaternion: new THREE.Quaternion(),
    endQuaternion: new THREE.Quaternion(),
    startFov: 0,
  };
  /** Last emitted discrete state; compared before each emit. */
  _statePayload: EngineEventMap['player:state'] = {
    stance: 'stand',
    sprinting: false,
    sliding: false,
    ads: false,
    state: 'stand',
    grounded: true,
    mantling: false,
  };
  _tmp: THREE.Vector3 = new THREE.Vector3();
  _offEvents: Array<() => void> = [];

  init(ctx: EngineContext): void {
    this.ctx = ctx;
    this.physics = ctx.get('physics');
    ctx.rng.fork(); // keeps later systems' seeds

    this.movement = new Movement(ctx);
    this.rig = new CameraRig(ctx);
    this.health = new Health(ctx, this.rig);
    this.health.addArmour(HEALTH.plateSize);
    this.healCtrl = new HealController(this);

    // ---- spawn -----------------------------------------------------------
    this.recoveryFloor = ctx.get('world').bounds.min.y;
    const spawn = this._resolveSpawn();
    this.movement.init(this.physics, spawn.feet);
    this.movement.yaw = spawn.yaw;
    this.movement.pitch = 0;
    this.rig.reset(STANCE.stand.eye);
    this.rig.update(1 / 60, this.movement, this.health);
    this.rig.applyTo(ctx.camera);

    // ---- hitbox ----------------------------------------------------------
    // All bullets encounter this capsule; the resolver explicitly excludes the
    // shooter. Movement sweeps still omit PLAYER.
    this.hitbox = this.physics.addCollider({
      layer: this.physics.LAYER.PLAYER,
      surface: 'flesh',
      owner: this,
      part: 'torso',
      radius: 0.3,
    });
    this._syncHitbox();

    // ---- low-health treatment -------------------------------------------
    this.lowHealthPass = new LowHealthPass();
    ctx.get('render').registerPass(this.lowHealthPass);

    // ---- incoming damage / suppression ----------------------------------
    const on = <K extends keyof EngineEventMap>(
      type: K,
      fn: (event: EngineEventMap[K]) => void
    ): void => {
      this._offEvents.push(ctx.events.on(type, fn));
    };
    on('damage:dealt', (e): void => this._onDamageDealt(e));
    on('explosion', (e): void => this._onExplosion(e));
    on('bullet:segment', (e): void => this._onBulletSegment(e));
    on('player:death', (e): void => this._beginDeath(e));
    on('game:restart', (): void => this.respawn());

    console.info(
      `[player] spawn ${spawn.feet.x.toFixed(1)}, ${spawn.feet.y.toFixed(2)}, ` +
        `${spawn.feet.z.toFixed(1)} · walk ${STANCE.stand.speed} sprint ${MOVE.sprintSpeed} m/s · ` +
        `jump ${JUMP_SPEED.toFixed(2)} m/s (apex 0.60 m)`
    );
  }

  _resolveSpawn(): { feet: THREE.Vector3; yaw: number } {
    const { position, yaw } = this.ctx.get('world').spawnPoints[0];
    const feet = position.clone();
    // Physics owns the exact floor; drop onto it so we never start embedded.
    const gy = this.physics.groundHeight(feet.x, feet.z, feet.y + 6);
    feet.y = Number.isFinite(gy) ? gy + 0.03 : feet.y + 0.2;
    return { feet, yaw };
  }

  /**
   * Mouse/stick look is consumed once per rendered frame. It happens in the
   * first fixed step when there is one (so movement uses this frame's yaw with
   * zero latency) and in update() otherwise — above 120 fps a frame can contain
   * no fixed step at all and dropping the delta there would feel like a hitch.
   */
  _consumeLook(dt: number): void {
    const frame = this.ctx.time.frame;
    if (frame === this._lookFrame) return;
    this._lookFrame = frame;
    const m = this.movement;
    if (!this.controlEnabled) {
      m.yawRate = 0;
      return;
    }
    const input = this.ctx.input;
    const cfg = this.ctx.config;
    const adsSens = this.rig.adsFovScale ?? cfg.adsSensScale;
    const sens = lerp(1, adsSens, this.movement.adsAmount);

    let dYaw = -input.look.x * sens;
    let dPitch = -input.look.y * sens;

    // Gamepad: rate-based, already curved by Input.
    const stick = input.stick;
    if (stick.lookX || stick.lookY) {
      const rate = 3.1 * sens; // rad/s at full deflection
      dYaw -= stick.lookX * rate * dt;
      dPitch -= stick.lookY * rate * dt;
    }
    // Mantles are rooted: you keep your head, but the shoulders are committed.
    if (m.mantleMotion.active || m.climbMotion.active) {
      dYaw *= 0.55;
      dPitch *= 0.55;
    }

    m.yaw += dYaw;
    m.pitch = clamp(m.pitch + dPitch, -CAMERA.pitchLimit, CAMERA.pitchLimit);
    // Keep yaw bounded so long sessions never lose float precision.
    if (m.yaw > Math.PI) m.yaw -= Math.PI * 2;
    else if (m.yaw < -Math.PI) m.yaw += Math.PI * 2;

    m.yawRate = dt > 1e-5 ? dYaw / dt : 0;
  }

  fixedUpdate(h: number, ctx: EngineContext): void {
    this._consumeLook(ctx.time.dt > 1e-5 ? ctx.time.dt : h);
    this.movement.latchInput(ctx.time.frame);
    if (!this.controlEnabled) return;
    this.movement.step(h);
    if (this.movement.position.y < this.recoveryFloor) {
      // Recover a fall beyond the authored floor without firing respawn events or resetting gear.
      const { feet, yaw } = this._resolveSpawn();
      feet.y += STANCE.stand.eye;
      this.teleport(feet, yaw);
    }
  }

  update(dt: number, ctx: EngineContext): void {
    if (!this.health.dead) this._endDeath();
    this._consumeLook(dt);
    this.movement.latchInput(ctx.time.frame);

    this._drainMovementEvents();
    this.health.update(dt);
    this.healCtrl.update(dt);

    if (this.health.dead) {
      this._updateDeathCamera(dt);
    } else {
      this.rig.update(dt, this.movement, this.health);
      if (this.controlEnabled) this.rig.applyTo(ctx.camera);
      else this.rig.forward.set(0, 0, -1).applyQuaternion(ctx.camera.quaternion);
    }

    this.lowHealthPass?.sync(this.health);
    this._syncHitbox();
    this._publishState();
  }

  /** Lock gameplay and stage the overhead death shot exactly once. */
  _beginDeath(e: EngineEventMap['player:death']): void {
    const d = this._death;
    if (d.active) return;
    d.active = true;
    d.elapsed = 0;

    this.setControlEnabled(false);

    // Focus the torso of the body spawned at the capsule's feet. Copy the
    // interpolated position now: the gameplay capsule is frozen from here on.
    d.target.copy(this.movement.renderPosition);
    d.target.y += 0.38;
    d.startPosition.copy(this.ctx.camera.position);
    d.startQuaternion.copy(this.ctx.camera.quaternion);
    d.startFov = this.ctx.camera.fov;

    // Finish almost overhead, with a small behind-the-body offset. A perfectly
    // vertical look vector is singular with three's default +Y camera up, while
    // this 0.9 m offset is visually top-down and keeps the roll deterministic.
    const yaw = this.movement.yaw;
    d.endPosition.set(
      d.target.x + Math.sin(yaw) * 0.9,
      d.target.y + 7.2,
      d.target.z + Math.cos(yaw) * 0.9
    );

    // Do not crane through an interior ceiling. Stop just below the first world
    // surface above the body, provided there is enough room for a useful shot.
    const ceiling = this.physics.raycastCoords(
      d.target.x,
      d.target.y + 0.35,
      d.target.z,
      0,
      1,
      0,
      7.2,
      this.physics.MASK.WORLD
    );
    if (ceiling.hit && ceiling.distance > 1.45) {
      d.endPosition.y = Math.min(d.endPosition.y, ceiling.point.y - 0.22);
    }

    this._deathLook.position.copy(d.endPosition);
    this._deathLook.lookAt(d.target);
    d.endQuaternion.copy(this._deathLook.quaternion);

    // The first-person player has no world mesh. Reuse the already-loaded AI
    // character/ragdoll pipeline so the camera has a real, physically settling
    // body to look at; standalone player harnesses simply omit it.
    const dir = this._tmp.set(0, 0, 1);
    if (e.from) {
      dir.copy(d.target).sub(e.from);
      dir.y = Math.max(0.05, dir.y);
      if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1);
    }
    this.ctx.peek('ai')?.spawnPlayerCorpse(this.movement.renderPosition, yaw, dir.normalize());
  }

  _updateDeathCamera(dt: number): void {
    const d = this._death;
    d.elapsed += dt;
    const t = smootherstep(0, DEATH_CAMERA_TIME, d.elapsed);
    const camera = this.ctx.camera;
    camera.position.lerpVectors(d.startPosition, d.endPosition, t);
    camera.quaternion.slerpQuaternions(d.startQuaternion, d.endQuaternion, t);
    const fov = lerp(d.startFov, DEATH_CAMERA_FOV, t);
    if (Math.abs(camera.fov - fov) > 1e-3) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
    camera.updateMatrixWorld();
    this.rig.eyePosition.copy(camera.position);
    this.rig.forward.set(0, 0, -1).applyQuaternion(camera.quaternion);
  }

  _endDeath(): void {
    if (!this._death.active) return;
    this._death.active = false;
    this.setControlEnabled(true);
    this.ctx.events.emit('player:respawn', { position: this.movement.renderPosition });
  }

  /** Keep the AI-facing hitbox on the interpolated capsule. */
  _syncHitbox(): void {
    if (!this.hitbox) return;
    const m = this.movement;
    const p = m.renderPosition;
    const r = 0.3;
    const h = STANCE[m.stance].height;
    // Lean moves the damageable upper body with the gameplay lean, not with
    // cosmetic camera bob/recoil. Keep the feet and capsule radius unchanged.
    const drop = Math.abs(m.leanAmount) * MOVE.lean.drop;
    this.hitbox.setSegment(
      p.x,
      p.y + r,
      p.z,
      p.x + m.leanOffsetX,
      p.y + Math.max(r, h - r - drop),
      p.z + m.leanOffsetZ
    );
    this.hitbox.enabled = !this.health.dead;
  }

  /** Turn the movement machine's one-shot flags into events + camera impulses. */
  _drainMovementEvents(): void {
    const m = this.movement;

    if (m.landEvent) {
      const { speed, surface } = m.landEvent;
      m.landEvent = null;
      const mag = this.rig.onLand(speed);
      this.ctx.events.emit('player:land', { velocity: speed, surface, position: m.position });
      // Fall damage — CoD only hurts you past a real drop.
      const L = CAMERA.land;
      if (speed > L.damageSpeed) {
        this.applyDamage((speed - L.damageSpeed) * L.damagePerSpeed, null);
      }
      if (mag > 0.35) this.movement._footHold = FOOTSTEP.landHold;
    }

    if (m.stepEvent) {
      const step = m.stepEvent;
      m.stepEvent = null;
      this.rig.onFootstep(step.running, m.stance);
      this.ctx.events.emit('player:footstep', { ...step, stance: m.stance });
    }

    if (m.jumped) {
      m.jumped = false;
      this.rig.addKick(-0.35 * DEG, 0, 0, 0.004);
      this.ctx.events.emit('player:jump', { position: m.position });
    }

    if (m.slideStarted) {
      m.slideStarted = false;
      this.rig.onSlideStart(m._slideSide);
    }

    if (m.mantleEvent) {
      const mantle = m.mantleEvent;
      m.mantleEvent = null;
      this.rig.addTrauma(mantle.kind === 'vault' ? 0.08 : 0.14);
      this.ctx.events.emit('player:mantle', mantle);
    }
  }

  _publishState(): void {
    const m = this.movement;
    const s = this._statePayload;
    const leaning = Math.abs(m.leanAmount) > 0.35;
    const state = leaning && (m.state === 'stand' || m.state === 'crouch') ? 'lean' : m.state;
    const ads = m.adsAmount > 0.5;
    const { mantling } = this;
    if (
      s.state === state &&
      s.stance === m.stance &&
      s.sprinting === m.sprinting &&
      s.sliding === m.sliding &&
      s.grounded === m.grounded &&
      s.ads === ads &&
      s.mantling === mantling
    )
      return;
    s.state = state;
    s.stance = m.stance;
    s.sprinting = m.sprinting;
    s.sliding = m.sliding;
    s.grounded = m.grounded;
    s.ads = ads;
    s.mantling = mantling;
    this.ctx.events.emit('player:state', s);
  }

  _onDamageDealt(e: EngineEventMap['damage:dealt']): void {
    if (e.target !== this) return;
    // Direction indicators need the *shooter*, not the impact point: `ai` sets
    // `point` to where the round landed (which is the player), and `from` to the
    // muzzle. Using `point` pinned every arc to dead ahead.
    const from = e.from ?? e.point ?? null;
    this.applyDamage(e.amount, from);
  }

  _onExplosion(e: EngineEventMap['explosion']): void {
    const eye = this.ctx.camera.position;
    const r = e.radius;
    const d = this._tmp.copy(e.position).distanceTo(eye);
    if (e.kind === 'bomb') this.rig.addBlast(d);
    if (d > r * 1.6) return;
    const falloff = Math.pow(clamp01(1 - d / r), 1.6);
    this.rig.addTrauma(clamp01(falloff * 1.4));
    this.health.addSuppression(HEALTH.suppression.perExplosion * falloff);
    if (falloff <= 0.02) return;
    const exposure = this.physics.explosionExposure(e.position, this.feetPosition, eye);
    if (exposure > 0) this.applyDamage(e.damage * falloff * exposure, e.position);
  }

  _onBulletSegment(e: EngineEventMap['bullet:segment']): void {
    if (this.health.dead || e.shooter === this) return;
    if (e.shot && this._nearMissShots.includes(e.shot)) return;
    const eye = this.ctx.camera.position;
    if (e.from.distanceToSquared(e.to) < 1e-9) return;
    const nearest = _path.set(e.from, e.to).closestPointToPoint(eye, true, this._tmp);
    const distance = nearest.distanceTo(eye);
    const radius = HEALTH.suppression.radius;
    if (distance >= radius) return;
    if (e.shot) this._nearMissShots[this._nearMissCursor++ % this._nearMissShots.length] = e.shot;
    this.health.addSuppression(HEALTH.suppression.perNearMiss * (1 - distance / radius));
  }

  /** Write the player's part of the HUD state. Polled by `ui` every lateUpdate. */
  fillHud(h: PlayerHudState): void {
    const hp = this.health;
    h.health = hp.value;
    h.maxHealth = hp.max;
    h.armour = hp.armour;
    h.hurt = hp.effect;
    h.pulse = hp.pulse;
    this.healCtrl.fillHud(h);
  }

  get position(): THREE.Vector3 {
    return this.movement.renderPosition;
  }
  get feetPosition(): THREE.Vector3 {
    return this.movement.position;
  }
  get eyePosition(): THREE.Vector3 {
    return this.rig.eyePosition;
  }
  get velocity(): THREE.Vector3 {
    return this.movement.velocity;
  }
  get forward(): THREE.Vector3 {
    return this.rig.forward;
  }
  get yaw(): number {
    return this.movement.yaw;
  }
  get pitch(): number {
    return this.movement.pitch;
  }
  get horizontalSpeed(): number {
    return this.movement.horizontalSpeed;
  }
  get state(): PlayerState {
    return this._statePayload.state;
  }
  get stance(): 'stand' | 'crouch' | 'prone' {
    return this.movement.stance;
  }
  get sprinting(): boolean {
    return this.movement.sprinting;
  }
  get sliding(): boolean {
    return this.movement.sliding;
  }
  get grounded(): boolean {
    return this.movement.grounded;
  }
  get airborne(): boolean {
    return !this.movement.grounded;
  }
  get mantling(): boolean {
    return this.movement.mantleMotion.active || this.movement.climbMotion.active;
  }
  get height(): number {
    return STANCE[this.movement.stance].height;
  }
  get dead(): boolean {
    return this.health.dead;
  }

  /** `weapons` owns the ADS curve; hand it over and everything else follows. */
  setAdsProgress(v: number): void {
    this.movement.adsAmount = clamp01(v);
  }

  addPunch(punch: number): void {
    this.rig.addKick(0, 0, 0, punch);
  }
  addTrauma(a: number): void {
    this.rig.addTrauma(a);
  }
  addFireVibe(amplitude: number): void {
    this.rig.addFireVibe(amplitude);
  }
  applyFireVibe(anchor: THREE.Object3D): void {
    if (!this.controlEnabled) return;
    this.rig.applyFireVibe(this.ctx.camera, this.ctx.viewCamera, anchor, this.movement.adsAmount);
  }
  clearFireVibe(): void {
    this.rig.clearFireVibe();
  }

  applyDamage(amount: number, from: THREE.Vector3 | null): number {
    const dealt = this.health.damage(amount, from, this.movement.yaw);
    if (dealt > 0) this.healCtrl.cancel('damage');
    return dealt;
  }
  addBandages(n: number): number {
    return this.healCtrl.add(n);
  }
  cancelHeal(reason: string): void {
    this.healCtrl.cancel(reason);
  }
  get bandages(): number {
    return this.healCtrl.bandages;
  }

  setControlEnabled(on: boolean): void {
    this.controlEnabled = on;
    this.movement.controlEnabled = this.controlEnabled;
    if (!on) {
      this.healCtrl.cancel('interrupt');
      this.movement.latchInput(-2); // flush held keys
      this.movement.velocity.set(0, 0, 0);
      this.movement.sprinting = false;
      this.movement.sliding = false;
      this.movement.cancelMantle();
      this.movement.cancelClimb();
      this.movement.adsAmount = 0;
      this.rig.clearFireVibe();
    } else {
      this.movement._cmdFrame = -1;
    }
  }

  /**
   * Move the player. `eyeOrPos` is the EYE position (that is what the shot
   * harness hands us — it passes the camera transform); `rot` may be a
   * THREE.Euler or a yaw in radians.
   */
  teleport(eyeOrPos: THREE.Vector3Like, rot: THREE.Euler | number): void {
    const eyeH = STANCE.stand.eye;
    const feetY = eyeOrPos.y - eyeH;
    if (typeof rot === 'number') {
      this.movement.yaw = rot;
      this.movement.pitch = 0;
    } else {
      this.movement.yaw = rot.y;
      this.movement.pitch = clamp(rot.x, -CAMERA.pitchLimit, CAMERA.pitchLimit);
    }
    this.movement.teleport(eyeOrPos.x, feetY, eyeOrPos.z);
    this.rig.reset(eyeH);
    this.rig.eyePosition.set(eyeOrPos.x, eyeOrPos.y, eyeOrPos.z);
    this.rig.fov = this.ctx.config.fov;
    this._lookFrame = this.ctx.time.frame;
    this._syncHitbox();
  }

  respawn(): void {
    const { feet, yaw } = this._resolveSpawn();
    this.health.reset();
    this.health.addArmour(HEALTH.plateSize);
    this.healCtrl.reset();
    this.movement.yaw = yaw;
    this.movement.pitch = 0;
    this.movement.teleport(feet.x, feet.y, feet.z);
    this.rig.reset(STANCE.stand.eye);
    // Restart observers and AI placement run before the next player update.
    this._syncHitbox();
    this._endDeath();
  }

  dispose(): void {
    for (const off of this._offEvents) off();
    this._offEvents.length = 0;
    if (this.hitbox) this.physics.removeCollider(this.hitbox);
  }
}
