/** Fixed-step player locomotion; the character controller owns collision, this class owns velocity.
 * Grounded lean is additive to stance. Transitions are interruptible; rooted motion may also
 * be cancelled by damage or disabled control. State tuning lives in tuning.ts.
 */

import * as THREE from 'three';

import type { EngineContext } from '../core/context.ts';
import type { EngineEventMap } from '../core/events.ts';
import { clamp, clamp01, DEG, lerp } from '../core/math.ts';
import type { CharacterController } from '../physics/character.ts';
import type { PhysicsSystem } from '../physics/index.ts';
import type { SurfaceName } from '../physics/surfaces.ts';
import { LEDGE_NONE, LEDGE_VAULT, LedgeProbe, MantleMotion } from './mantle.ts';
import { approach } from './springs.ts';
import { FOOTSTEP, GRAVITY, JUMP_SPEED, MOVE, STANCE } from './tuning.ts';
import type { PlayerStance } from './tuning.ts';

/** Locomotion state is distinct from physical stance. */
export type PlayerMoveState =
  PlayerStance | 'sprint' | 'slide' | 'jump' | 'fall' | 'mantle' | 'vault' | 'climb';

interface MovementInput {
  /** Move vector: right, forward; within the unit disc. */
  x: number;
  y: number;
  jump: boolean;
  jumpHeld: boolean;
  crouchPressed: boolean;
  pronePressed: boolean;
  sprintHeld: boolean;
  leanL: boolean;
  leanR: boolean;
  ads: boolean;
}
interface HeldInput {
  jump: boolean;
  crouch: boolean;
  prone: boolean;
}
interface ClimbMotion {
  active: boolean;
  x: number;
  y: number;
  z: number;
  y0: number;
  y1: number;
  nx: number;
  nz: number;
}

export class Movement {
  declare ctx: EngineContext;
  declare physics: PhysicsSystem;
  declare character: CharacterController;
  declare probe: LedgeProbe;
  mantleMotion: MantleMotion = new MantleMotion();
  climbMotion: ClimbMotion = { active: false, x: 0, y: 0, z: 0, y0: 0, y1: 0, nx: 1, nz: 0 };
  // ---- authored state ------------------------------------------------
  state: PlayerMoveState = 'stand';
  stance: PlayerStance = 'stand'; // physical stance: stand | crouch | prone
  stanceWant: PlayerStance = 'stand';
  sprinting: boolean = false;
  sliding: boolean = false;
  grounded: boolean = true;
  wasGrounded: boolean = true;
  airTime: number = 0;
  horizontalSpeed: number = 0;
  // ---- yaw/pitch are owned here so movement and camera never disagree --
  yaw: number = 0;
  pitch: number = 0;
  yawRate: number = 0;
  // ---- externally driven ---------------------------------------------
  /** 0..1 aim-down-sight blend. `weapons` may drive this via setAdsProgress. */
  adsAmount: number = 0;
  controlEnabled: boolean = true;
  // ---- lean ----------------------------------------------------------
  leanAmount: number = 0;
  leanAllowed: number = 0;
  leanOffsetX: number = 0;
  leanOffsetZ: number = 0;
  _leanProbeTimer: number = 0;
  // ---- timers --------------------------------------------------------
  _coyote: number = 0;
  _jumpBuffer: number = 0;
  _jumpCooldown: number = 0;
  _sprintHoldTime: number = 0;
  _slideTime: number = 0;
  _slideCooldown: number = 0;
  _slideSide: number = 1;
  _mantleCooldown: number = 0;
  /** Crouched on a ledge under a lintel. */
  _perched: boolean = false;
  _climbCooldown: number = 0;
  _ledgeProbeTimer: number = 0;
  _stepDistance: number = 0;
  _bobPhase: number = 0;
  _footLeft: boolean = false;
  _footHold: number = 0;
  /** One-shot flags consumed (and cleared) by PlayerSystem each frame. */
  jumped: boolean = false;
  slideStarted: boolean = false;
  // ---- input snapshot (latched once per rendered frame) ---------------
  cmd: MovementInput = {
    x: 0,
    y: 0,
    jump: false,
    jumpHeld: false,
    crouchPressed: false,
    pronePressed: false,
    sprintHeld: false,
    leanL: false,
    leanR: false,
    ads: false,
  };
  _cmdFrame: number = -1;
  _prevHeld: HeldInput = {
    jump: false,
    crouch: false,
    prone: false,
  };
  // ---- interpolation for the camera ----------------------------------
  prevPosition: THREE.Vector3 = new THREE.Vector3();
  position: THREE.Vector3 = new THREE.Vector3();
  velocity: THREE.Vector3 = new THREE.Vector3();
  renderPosition: THREE.Vector3 = new THREE.Vector3();
  /** Height gained walking over ground since the last teleport; the camera eases it in. */
  groundRise: number = 0;
  prevGroundRise: number = 0;
  // ---- events / outputs ----------------------------------------------
  /** Set on the step they happen; consumed by PlayerSystem. */
  landEvent: { speed: number; surface: SurfaceName } | null = null;
  stepEvent: { position: THREE.Vector3; surface: SurfaceName; running: boolean } | null = null;
  mantleEvent: EngineEventMap['player:mantle'] | null = null;
  // scratch
  _fwd: THREE.Vector3 = new THREE.Vector3();
  _right: THREE.Vector3 = new THREE.Vector3();
  _wish: THREE.Vector3 = new THREE.Vector3();
  _p0: THREE.Vector3 = new THREE.Vector3();
  _p1: THREE.Vector3 = new THREE.Vector3();
  _prevVy: number = 0;

  constructor(ctx: EngineContext) {
    this.ctx = ctx;
  }

  init(physics: PhysicsSystem, spawn: { x: number; y: number; z: number }): void {
    this.physics = physics;
    this.probe = new LedgeProbe(physics);
    const character = physics.createCharacter({
      radius: 0.32,
      height: STANCE.stand.height,
      stepHeight: STANCE.stand.stepHeight,
      slopeLimit: 48 * DEG,
      snapDistance: 0.34,
    });
    this.character = character;
    character.teleport(spawn.x, spawn.y, spawn.z);
    this.position.set(character.position.x, character.position.y, character.position.z);
    this.prevPosition.copy(this.position);
    this.renderPosition.copy(this.position);
  }

  get stanceDef(): (typeof STANCE)[PlayerStance] {
    return STANCE[this.stance];
  }

  /** Eye height for the *current* stance, before camera smoothing. */
  get eyeHeight(): number {
    return STANCE[this.stance].eye;
  }

  /**
   * Latch the input snapshot for this rendered frame. Called from the first
   * fixed step of the frame (and from update() if the frame had none), so edge
   * detection is exact regardless of how many substeps run.
   */
  latchInput(frame: number): void {
    if (frame === this._cmdFrame) return;
    this._cmdFrame = frame;
    const cmd = this.cmd;
    const input = this.ctx.input;
    const prev = this._prevHeld;

    if (!this.controlEnabled || !input.enabled) {
      cmd.x = 0;
      cmd.y = 0;
      cmd.jump = false;
      cmd.jumpHeld = false;
      cmd.crouchPressed = false;
      cmd.pronePressed = false;
      cmd.sprintHeld = false;
      cmd.leanL = false;
      cmd.leanR = false;
      cmd.ads = false;
      prev.jump = prev.crouch = prev.prone = false;
      this._jumpBuffer = 0;
      return;
    }

    input.moveVector(cmd);

    const jump = input.action('jump');
    const crouch = input.action('crouch');
    const prone = input.action('prone');
    const sprint = input.action('sprint') || Math.abs(this.ctx.input.stick.moveY) > 0.92;

    const jumpPressed = input.actionStarted('jump') || (jump && !prev.jump);
    // Keep discrete requests through zero-step frames until physics consumes them.
    cmd.jump ||= jumpPressed;
    cmd.jumpHeld = jump;
    cmd.crouchPressed ||= input.actionStarted('crouch') || (crouch && !prev.crouch);
    cmd.pronePressed ||= input.actionStarted('prone') || (prone && !prev.prone);
    cmd.sprintHeld = sprint;
    cmd.leanL = input.action('leanLeft');
    cmd.leanR = input.action('leanRight');
    cmd.ads = input.ads;

    prev.jump = jump;
    prev.crouch = crouch;
    prev.prone = prone;

    if (jumpPressed) this._jumpBuffer = MOVE.jumpBuffer;
  }

  step(h: number): void {
    this._step(h);
    // Consume once per physics step, including rooted/climbing early returns.
    // Held inputs remain available to every substep.
    const cmd = this.cmd;
    cmd.jump = false;
    cmd.crouchPressed = false;
    cmd.pronePressed = false;
  }

  _step(h: number): void {
    const c = this.character;
    const cmd = this.cmd;

    this.prevPosition.copy(this.position);
    this.prevGroundRise = this.groundRise;
    this._tickTimers(h);

    // Basis for this step.
    const sy = Math.sin(this.yaw),
      cy = Math.cos(this.yaw);
    this._fwd.set(-sy, 0, -cy);
    this._right.set(cy, 0, -sy);

    if (this.climbMotion.active) {
      this._stepClimb(h, cmd);
      this._publish();
      return;
    }
    if (this.mantleMotion.active) {
      this._stepMantle(h);
      this._publish();
      return;
    }

    // ---- wish direction, with directional speed weighting ---------------
    const mx = cmd.x;
    const my = cmd.y;
    const rawInput = Math.hypot(mx, my);
    const sx = mx * MOVE.strafeScale;
    const sz = my >= 0 ? my : my * MOVE.backScale;
    let wishLen = Math.hypot(sx, sz);
    const wish = this._wish;
    if (wishLen > 1e-5) {
      wish.set(this._fwd.x * sz + this._right.x * sx, 0, this._fwd.z * sz + this._right.z * sx);
      const l = Math.hypot(wish.x, wish.z);
      wish.x /= l;
      wish.z /= l;
      if (wishLen > 1) wishLen = 1;
    } else {
      wish.set(0, 0, 0);
      wishLen = 0;
    }
    const forwardIntent = rawInput > 1e-4 ? my / rawInput : 0;

    if (this._tryClimb(my)) {
      this._publish();
      return;
    }

    // ---- discrete decisions, in priority order --------------------------
    this._updateStance(cmd, rawInput);
    this._updateSprint(cmd, rawInput, forwardIntent);
    this._updateSlide(cmd, h);
    const jumped = this._updateJump();

    // ---- integrate velocity ---------------------------------------------
    const v = this.velocity;
    if (this.sliding) {
      this._accelerateSlide(h, wish, wishLen);
    } else if (c.grounded && !jumped) {
      this._accelerateGround(h, wish, wishLen, rawInput);
    } else {
      this._accelerateAir(h, wish, wishLen);
    }

    if (c.grounded && !jumped && v.y < 0) v.y = 0;
    v.y += GRAVITY * h;
    if (v.y < -MOVE.terminalSpeed) v.y = -MOVE.terminalSpeed;

    // ---- ledge detection (before the move, so we never fight the wall) ---
    if (this._tryLedge(wish, wishLen, cmd, forwardIntent)) {
      this._publish();
      return;
    }

    // ---- resolve ---------------------------------------------------------
    this._prevVy = v.y;
    c.velocity.x = v.x;
    c.velocity.y = v.y;
    c.velocity.z = v.z;
    // The tick after takeoff still probes as grounded, so a rising body is never walking.
    const walking = c.grounded && v.y <= 0;
    c.move(v.x * h, v.y * h, v.z * h);
    if (walking) this.groundRise += c.position.y - this.position.y;
    v.x = c.velocity.x;
    v.y = c.velocity.y;
    v.z = c.velocity.z;

    this.wasGrounded = this.grounded;
    this.grounded = c.grounded;
    this.position.set(c.position.x, c.position.y, c.position.z);

    if (c.touchingCeiling && v.y > 0) v.y = 0;

    // ---- post-move bookkeeping ------------------------------------------
    this._postMove();
    this._updateLean(h, cmd);
    this._resolveState();
  }

  _tickTimers(h: number): void {
    this._jumpBuffer = Math.max(0, this._jumpBuffer - h);
    this._jumpCooldown = Math.max(0, this._jumpCooldown - h);
    this._slideCooldown = Math.max(0, this._slideCooldown - h);
    this._mantleCooldown = Math.max(0, this._mantleCooldown - h);
    this._climbCooldown = Math.max(0, this._climbCooldown - h);
    this._footHold = Math.max(0, this._footHold - h);
    this._ledgeProbeTimer = Math.max(0, this._ledgeProbeTimer - h);
    this._leanProbeTimer = Math.max(0, this._leanProbeTimer - h);
    if (this.grounded) {
      this._coyote = MOVE.coyoteTime;
      this.airTime = 0;
    } else {
      this._coyote = Math.max(0, this._coyote - h);
      this.airTime += h;
    }
  }

  _updateStance(cmd: MovementInput, rawInput: number): void {
    if (this._perched && !this.character.grounded) {
      this._perched = false;
      this.stanceWant = 'stand';
    }
    if (this.sliding) {
      this.stanceWant = 'crouch';
    } else {
      if (cmd.crouchPressed) {
        this.stanceWant = this.stanceWant === 'crouch' ? 'stand' : 'crouch';
      }
      if (cmd.pronePressed) {
        this.stanceWant = this.stanceWant === 'prone' ? 'crouch' : 'prone';
      }
      // Sprinting always stands you up — CoD does not let you sprint crouched.
      if (cmd.sprintHeld && rawInput > 0.5 && this.stanceWant !== 'stand' && cmd.y > 0.5) {
        this.stanceWant = 'stand';
      }
      if (cmd.jump && this.stanceWant !== 'stand') this.stanceWant = 'stand';
    }

    if (this.stanceWant === this.stance) return;
    const { height } = STANCE[this.stanceWant];
    // Shrinking always succeeds.
    if (height <= this.stanceDef.height || this.character.canFit(height)) {
      this._setStance(this.stanceWant);
    }
    // else: blocked by a ceiling — keep asking every step until it clears.
  }

  /** Resize the capsule at once; callers check headroom. */
  _setStance(stance: PlayerStance): void {
    const c = this.character;
    c.height = STANCE[stance].height;
    c.stepHeight = STANCE[stance].stepHeight;
    this.stance = this.stanceWant = stance;
  }

  _updateSprint(cmd: MovementInput, rawInput: number, forwardIntent: number): void {
    const c = this.character;
    const wantSprint =
      cmd.sprintHeld &&
      rawInput > 0.45 &&
      forwardIntent > MOVE.sprintForwardDot &&
      this.stance === 'stand' &&
      !this.sliding &&
      this.adsAmount < 0.3 &&
      (c.grounded || this.sprinting);

    if (wantSprint) {
      this._sprintHoldTime += this.ctx.time.fixed;
      if (this._sprintHoldTime >= MOVE.sprintStartDelay) this.sprinting = true;
    } else {
      this._sprintHoldTime = 0;
      this.sprinting = false;
    }
  }

  _updateSlide(cmd: MovementInput, h: number): void {
    const c = this.character;
    const v = this.velocity;

    if (!this.sliding) {
      const fast = Math.hypot(v.x, v.z);
      const canStart =
        cmd.crouchPressed &&
        c.grounded &&
        fast >= MOVE.slide.minSpeedToStart &&
        this._slideCooldown <= 0 &&
        this._mantleCooldown <= 0;
      if (canStart) this._beginSlide();
      return;
    }

    this._slideTime += h;

    // Slide-cancel: a jump out of a slide is the signature CoD movement tech.
    if (this._jumpBuffer > 0 && c.grounded && this._jumpCooldown <= 0) {
      this._endSlide(true);
      return;
    }
    // Standing up mid-slide, or losing the floor, or bleeding out of speed.
    const sp = Math.hypot(v.x, v.z);
    if (
      cmd.crouchPressed ||
      this._slideTime > MOVE.slide.duration ||
      sp < MOVE.slide.exitSpeed ||
      (!c.grounded && this.airTime > 0.14)
    ) {
      this._endSlide(false);
    }
  }

  /** Carries the current velocity into the slide; friction alone slows it. */
  _beginSlide(): void {
    this._slideSide = this.cmd.x >= 0 ? 1 : -1;
    this._slideTime = 0;
    this.sliding = true;
    this.sprinting = false;
    // Force the capsule down immediately; a slide is a commitment.
    this._setStance('crouch');
    this.state = 'slide';
    this.slideStarted = true;
  }

  _endSlide(intoJump: boolean): void {
    this.sliding = false;
    this._slideCooldown = MOVE.slide.cooldown;
    this._slideTime = 0;
    if (intoJump) {
      // Preserve the momentum but never let it compound into a speed exploit.
      const v = this.velocity;
      const sp = Math.hypot(v.x, v.z);
      const cap = MOVE.sprintSpeed * 1.06;
      if (sp > cap) {
        const s = cap / sp;
        v.x *= s;
        v.z *= s;
      }
      this.stanceWant = 'stand';
      if (this.character.canFit(STANCE.stand.height)) this._setStance('stand');
      this._doJump();
    } else {
      this.stanceWant = 'crouch';
    }
  }

  _accelerateSlide(h: number, wish: THREE.Vector3, wishLen: number): void {
    const v = this.velocity;
    const s = MOVE.slide;
    let sp = Math.hypot(v.x, v.z);
    if (sp < 1e-5) return;
    let dx = v.x / sp,
      dz = v.z / sp;

    // Steering: lateral authority only, so the slide curves but never pivots.
    if (wishLen > 0.05) {
      const lat = wish.x * -dz + wish.z * dx; // wish · right(dir)
      const steer = lat * s.steer * h;
      const nx = dx - dz * steer; // dir + right(dir) * steer
      const nz = dz + dx * steer;
      const l = Math.hypot(nx, nz) || 1;
      dx = nx / l;
      dz = nz / l;
    }

    // Downhill keeps a slide alive; uphill kills it fast.
    const gn = this.character.groundNormal;
    const slope = -(gn.x * dx + gn.z * dz);
    sp += (slope * s.slopeAssist - s.brake) * h;

    // Surface friction as a *rate*, not a per-step multiplier: sand eats a
    // slide, sheet metal barely touches it.
    sp -= sp * clamp(this.character.groundFriction - 0.55, 0, 0.8) * 0.62 * h;
    if (sp < 0) sp = 0;

    v.x = dx * sp;
    v.z = dz * sp;
  }

  get slideProgress(): number {
    return this.sliding ? clamp01(this._slideTime / MOVE.slide.duration) : 0;
  }

  _updateJump(): boolean {
    if (this.sliding) return false;
    if (this._jumpBuffer <= 0) return false;
    if (this._jumpCooldown > 0) return false;
    const c = this.character;
    if (!c.grounded && this._coyote <= 0) return false;

    // You stand up before you jump; if a ceiling forbids it, you do not jump.
    if (this.stance !== 'stand') {
      if (!c.canFit(STANCE.stand.height)) return false;
      this._setStance('stand');
    }
    this._doJump();
    return true;
  }

  _doJump(): void {
    const v = this.velocity;
    v.y = JUMP_SPEED;
    this._jumpBuffer = 0;
    this._jumpCooldown = MOVE.jumpCooldown;
    this._coyote = 0;
    this.grounded = false;
    this.character.grounded = false;
    this.jumped = true;
    this.state = 'jump';
  }

  targetSpeed(): number {
    let base;
    if (this.sprinting) {
      base = MOVE.sprintSpeed;
    } else {
      base = STANCE[this.stance].speed;
      base *= lerp(1, MOVE.adsScale, clamp01(this.adsAmount));
    }
    base *= lerp(1, 0.6, clamp01(Math.abs(this.leanAmount)));
    return base;
  }

  _accelerateGround(h: number, wish: THREE.Vector3, wishLen: number, rawInput: number): void {
    const v = this.velocity;
    const speed = this.targetSpeed() * wishLen;

    let tx = wish.x * speed;
    let tz = wish.z * speed;

    // Walk along the ground plane rather than into it, so slopes do not steal
    // speed and ramps do not launch you.
    const gn = this.character.groundNormal;
    if (gn.y > 0.1 && gn.y < 0.999 && (tx !== 0 || tz !== 0)) {
      const d = tx * gn.x + tz * gn.z;
      const px = tx - gn.x * d;
      const pz = tz - gn.z * d;
      const l = Math.hypot(px, pz);
      if (l > 1e-5) {
        const want = Math.hypot(tx, tz);
        tx = (px / l) * want;
        tz = (pz / l) * want;
      }
    }

    const dx = tx - v.x;
    const dz = tz - v.z;
    const dl = Math.hypot(dx, dz);
    if (dl < 1e-6) return;

    const cur = Math.hypot(v.x, v.z);
    let rate;
    if (rawInput < 0.02) rate = MOVE.stopDecel;
    else if (
      // Dropping from a sprint to a walk in the same direction keeps some momentum.
      !this.sprinting &&
      this.stance === 'stand' &&
      !this.cmd.ads &&
      cur > STANCE.stand.speed &&
      wish.x * v.x + wish.z * v.z > 0.9 * cur
    )
      rate = MOVE.sprintCoastDecel;
    else if (speed < cur * 0.92) rate = MOVE.groundDecel;
    else rate = MOVE.groundAccel;
    // Rough ground (sand, dirt) responds a little more sluggishly.
    rate *= clamp(this.character.groundFriction + 0.08, 0.75, 1.05);

    const step = rate * h;
    if (dl <= step) {
      v.x = tx;
      v.z = tz;
    } else {
      const s = step / dl;
      v.x += dx * s;
      v.z += dz * s;
    }
  }

  /**
   * Air control: a quarter of ground authority, and it may only add speed along
   * the wish direction up to `airSpeedCap`. Existing momentum (a slide-cancel
   * launch, say) is preserved — you can steer it but not amplify it.
   */
  _accelerateAir(h: number, wish: THREE.Vector3, wishLen: number): void {
    if (wishLen < 1e-4) return;
    const v = this.velocity;
    const cap = MOVE.airSpeedCap * wishLen;
    const along = v.x * wish.x + v.z * wish.z;
    const add = cap - along;
    if (add <= 0) return;
    const accel = MOVE.groundAccel * MOVE.airAccelScale * wishLen * h;
    const gain = accel < add ? accel : add;
    v.x += wish.x * gain;
    v.z += wish.z * gain;
  }

  _tryClimb(moveY: number): boolean {
    if (this.sliding || this.stance === 'prone') return false;
    if (this._climbCooldown > 0) return false;
    if (Math.abs(moveY) < 0.35) return false;
    const p = this.position;
    const ladder = this.ctx.get('world').ladderAt(p.x, p.y, p.z);
    if (!ladder) return false;
    const m = this.climbMotion;
    m.active = true;
    m.x = ladder.x;
    m.z = ladder.z;
    m.y0 = ladder.y0;
    m.y1 = ladder.y1;
    m.nx = ladder.nx;
    m.nz = ladder.nz;
    m.y = p.y < ladder.y0 ? ladder.y0 : p.y > ladder.y1 ? ladder.y1 : p.y;
    this.velocity.set(0, 0, 0);
    this.sprinting = false;
    this.sliding = false;
    this._jumpBuffer = 0;
    this._setStance('stand');
    this.character.setPosition(m.x, m.y, m.z);
    this.grounded = false;
    this.state = 'climb';
    return true;
  }

  _stepClimb(h: number, cmd: MovementInput): void {
    const m = this.climbMotion;
    const c = this.character;
    this.leanAmount = approach(this.leanAmount, 0, MOVE.lean.rate, h);
    this.leanOffsetX = this.leanOffsetZ = 0;
    if (cmd.jump) {
      const d = MOVE.climb.jumpOff;
      const v = MOVE.climb.jumpOffSpeed;
      this._leaveClimb(
        m.x + m.nx * d,
        m.y,
        m.z + m.nz * d,
        m.nx * v,
        MOVE.climb.jumpOffRise,
        m.nz * v
      );
      return;
    }
    m.y += cmd.y * MOVE.climb.speed * h;
    if (m.y >= m.y1 && cmd.y > 0) {
      const d = MOVE.climb.dismount;
      this._leaveClimb(m.x + m.nx * d, m.y1, m.z + m.nz * d, 0, 0, 0);
      return;
    }
    if (m.y <= m.y0 && cmd.y < 0) {
      const d = MOVE.climb.footStep;
      this._leaveClimb(m.x + m.nx * d, m.y0, m.z + m.nz * d, 0, 0, 0);
      return;
    }
    if (m.y < m.y0) m.y = m.y0;
    if (m.y > m.y1) m.y = m.y1;
    c.setPosition(m.x, m.y, m.z);
    this.velocity.set(0, 0, 0);
    this.wasGrounded = this.grounded;
    this.grounded = false;
    this.state = 'climb';
  }

  _leaveClimb(x: number, y: number, z: number, vx: number, vy: number, vz: number): void {
    const m = this.climbMotion;
    m.active = false;
    const c = this.character;
    c.setPosition(x, y, z);
    c.depenetrate(4);
    c.probeGround();
    this.position.set(c.position.x, c.position.y, c.position.z);
    this.velocity.set(vx, vy, vz);
    this.grounded = c.grounded;
    this.wasGrounded = true;
    this._jumpBuffer = 0;
    this._jumpCooldown = 0.2;
    this._climbCooldown = MOVE.climb.cooldown;
    this._resolveState();
  }

  cancelClimb(): void {
    if (!this.climbMotion.active) return;
    const m = this.climbMotion;
    this._leaveClimb(m.x, m.y, m.z, 0, 0, 0);
  }

  _tryLedge(
    wish: THREE.Vector3,
    wishLen: number,
    cmd: MovementInput,
    forwardIntent: number
  ): boolean {
    const c = this.character;
    if (this._mantleCooldown > 0 || this.sliding) return false;
    if (wishLen < 0.35 || forwardIntent < 0.4) return false;
    if (this.stance === 'prone') return false;
    if (this._ledgeProbeTimer > 0) return false;

    const v = this.velocity;
    const sp = Math.hypot(v.x, v.z);

    // Cheap gate: only probe when something is actually in the way, when we are
    // descending onto a lip, or when the player asked for it with jump.
    const pressing = cmd.jumpHeld || cmd.jump;
    const blockedNow = c.lastMoveBlocked && sp > 0.3;
    const descending = !c.grounded && v.y < 1.0;
    /**
     * Closing on something at speed. This case matters more than it looks: the
     * character controller's step offset happily *lifts* the capsule onto a
     * knee-high box without ever reporting a blocked move, so waiting to be
     * blocked means you float up low walls instead of vaulting them.
     */
    const closing = c.grounded && sp >= MOVE.mantle.autoSpeed;
    if (!(blockedNow || descending || closing || (pressing && c.grounded))) return false;
    // Probe rate scales with speed. At 7 m/s a fixed 20 Hz probe travels 0.35 m
    // between samples and skips clean over the narrow window in which a vault is
    // still possible — the window closes the instant the step offset starts
    // lifting the capsule.
    this._ledgeProbeTimer = clamp(0.1 / Math.max(1.5, sp), 0.008, 0.05);
    // Low obstacles are cleared automatically at speed; anything taller is an explicit action, so
    // you never get yanked up a wall by accident. An unasked probe only finds the low ones.
    if (!pressing && sp < MOVE.mantle.autoSpeed) return false;

    const probe = this.probe;
    const kind = probe.probe(c, wish.x, wish.z, pressing);
    if (kind === LEDGE_NONE) return false;

    const r = probe.result;

    // A proactive vault (nothing blocked us, no jump pressed) has to be certain,
    // or a staircase turns into a series of animations. Two conditions do it:
    // the face must be right in front of us, and the lip must be higher than the
    // step offset can absorb. On stairs the next riser is too low and the one
    // after it is too far, so neither ever qualifies.
    if (closing && !blockedNow && !pressing) {
      // Speed-scaled lookahead: at a sprint the vault has to commit ~60 ms out
      // or the capsule is already riding up the face.
      const reach = MOVE.mantle.proactiveDistance + sp * MOVE.mantle.proactiveLookahead;
      if (r.distance > reach) return false;
      if (r.obstacleHeight < c.stepHeight + 0.07) return false;
    }

    const side = cmd.x >= 0 ? 1 : -1;
    this.mantleMotion.begin(r, c, side, sp);
    if (r.low) {
      const want = this.stanceWant;
      this._setStance('crouch');
      // A vault stands up where it lands. On a sill the player stays down until off it: there can
      // be room to stand in the middle of a window and none to leave it.
      if (kind === LEDGE_VAULT) this.stanceWant = want;
      else this._perched = true;
    }
    this.velocity.set(0, 0, 0);
    c.velocity.x = c.velocity.y = c.velocity.z = 0;
    this._jumpBuffer = 0;
    this.sprinting = false;
    const state = kind === LEDGE_VAULT ? 'vault' : 'mantle';
    this.mantleEvent = { kind: state };
    this.state = state;
    return true;
  }

  _stepMantle(h: number): void {
    const m = this.mantleMotion;
    const c = this.character;
    // You cannot peek round a corner with both hands on a ledge.
    this.leanAmount = approach(this.leanAmount, 0, MOVE.lean.rate, h);
    this.leanOffsetX = this._right.x * this.leanAmount * MOVE.lean.offset;
    this.leanOffsetZ = this._right.z * this.leanAmount * MOVE.lean.offset;
    const alive = m.step(h);
    c.setPosition(m.px, m.py, m.pz);
    this.wasGrounded = this.grounded;
    this.grounded = false;
    if (!alive) {
      m.end();
      c.setPosition(m.landX, m.landY, m.landZ);
      c.depenetrate(4);
      c.probeGround();
      this.grounded = c.grounded;
      this.wasGrounded = true; // suppress a bogus landing event
      const v = this.velocity;
      v.x = m.fx * m.exitSpeed;
      v.z = m.fz * m.exitSpeed;
      v.y = 0;
      this._mantleCooldown = MOVE.mantle.cooldown;
      this._stepDistance = 0;
      this._footHold = FOOTSTEP.landHold;
      this._resolveState();
    }
  }

  cancelMantle(): void {
    if (!this.mantleMotion.active) return;
    const m = this.mantleMotion;
    m.end();
    this.character.setPosition(m.landX, m.landY, m.landZ);
    this.position.set(m.landX, m.landY, m.landZ);
    this.character.depenetrate(4);
    this.character.probeGround();
    this._mantleCooldown = MOVE.mantle.cooldown;
    this._resolveState();
  }

  _updateLean(h: number, cmd: MovementInput): void {
    let want = (cmd.leanR ? 1 : 0) - (cmd.leanL ? 1 : 0);
    if (this.sprinting || this.sliding || !this.grounded || this.stance === 'prone') want = 0;

    // Validate against the world at ~30 Hz — the camera must never poke through
    // a wall, so we shorten the lean until the probe capsule is clear.
    if (this._leanProbeTimer <= 0) {
      this._leanProbeTimer = 1 / 30;
      this.leanAllowed = want === 0 ? 0 : this._probeLean(want);
    }
    const target = want * this.leanAllowed;
    this.leanAmount = approach(this.leanAmount, target, MOVE.lean.rate, h);
    if (Math.abs(this.leanAmount) < 1e-4) this.leanAmount = 0;

    const off = this.leanAmount * MOVE.lean.offset;
    this.leanOffsetX = this._right.x * off;
    this.leanOffsetZ = this._right.z * off;
  }

  _probeLean(side: number): number {
    const phys = this.physics;
    const c = this.character;
    const eye = c.position.y + this.eyeHeight;
    const L = MOVE.lean;
    for (let i = 0; i < 3; i++) {
      const amt = 1 - i * 0.33;
      const dx = this._right.x * side * L.offset * amt;
      const dz = this._right.z * side * L.offset * amt;
      this._p0.set(c.position.x + dx, eye - 0.22, c.position.z + dz);
      this._p1.set(c.position.x + dx, eye + 0.06, c.position.z + dz);
      if (phys.checkCapsule(this._p0, this._p1, L.probeRadius, phys.MASK.WORLD)) return amt;
    }
    return 0;
  }

  _postMove(): void {
    const c = this.character;
    const v = this.velocity;
    this.horizontalSpeed = Math.hypot(v.x, v.z);

    // ---- landing ---------------------------------------------------------
    if (this.grounded && !this.wasGrounded) {
      const speed = Math.max(c.landingSpeed, -Math.min(0, this._prevVy));
      this.landEvent = { speed, surface: c.groundSurfaceName };
      this._footHold = FOOTSTEP.landHold;
      this._stepDistance = 0;
      if (this.sliding) this._endSlide(false);
    }

    // ---- footstep cadence -------------------------------------------------
    const dx = this.position.x - this.prevPosition.x;
    const dz = this.position.z - this.prevPosition.z;
    const moved = Math.hypot(dx, dz);
    if (this.grounded && !this.sliding) {
      this._stepDistance += moved;
      const stride = STANCE[this.stance].strideLength * (this.sprinting ? 1.28 : 1);
      // One footfall = pi of bob phase, so the camera's horizontal extreme and
      // the footstep event are the same event by construction.
      this._bobPhase += (moved / stride) * Math.PI;
      if (this._bobPhase > Math.PI * 4) this._bobPhase -= Math.PI * 4;
      if (this._stepDistance >= stride && this.horizontalSpeed > 0.55 && this._footHold <= 0) {
        this._stepDistance -= stride;
        this._footLeft = !this._footLeft;
        this._emitFootstep();
      }
    } else if (!this.grounded) {
      this._stepDistance = STANCE[this.stance].strideLength * 0.55;
    }
  }

  _emitFootstep(): void {
    const c = this.character;
    const phys = this.physics;
    const lateral = this._footLeft ? -FOOTSTEP.lateral : FOOTSTEP.lateral;
    const fx = c.position.x + this._right.x * lateral;
    const fz = c.position.z + this._right.z * lateral;

    // Query the surface *under the foot*, not under the capsule centre — a step
    // that lands half on a kerb should sound like the kerb.
    let y = c.position.y;
    let surface = c.groundSurfaceName;
    const from = c.position.y + 0.35;
    const hit = phys.raycastCoords(fx, from, fz, 0, -1, 0, FOOTSTEP.probe, phys.MASK.WORLD);
    if (hit.hit) {
      y = hit.point.y;
      surface = hit.surface;
    }
    this.stepEvent = {
      position: new THREE.Vector3(fx, y, fz),
      surface,
      running: this.horizontalSpeed >= FOOTSTEP.runSpeed,
    };
  }

  _resolveState(): void {
    if (this.mantleMotion.active || this.climbMotion.active) return;
    let next: PlayerMoveState;
    if (this.sliding) next = 'slide';
    else if (!this.grounded) next = this.velocity.y > 0.35 ? 'jump' : 'fall';
    else if (this.stance === 'prone') next = 'prone';
    else if (this.stance === 'crouch') next = 'crouch';
    else if (this.sprinting) next = 'sprint';
    else next = 'stand';
    this.state = next;
  }

  _publish(): void {
    const c = this.character;
    this.position.set(c.position.x, c.position.y, c.position.z);
    const v = this.velocity;
    this.horizontalSpeed = Math.hypot(v.x, v.z);
  }

  /** Interpolated feet position for rendering. */
  sampleRender(alpha: number): THREE.Vector3 {
    this.renderPosition.lerpVectors(this.prevPosition, this.position, clamp01(alpha));
    return this.renderPosition;
  }

  teleport(x: number, y: number, z: number): void {
    this.mantleMotion.end();
    this.climbMotion.active = false;
    this.sliding = false;
    this.sprinting = false;
    this._perched = false;
    this._setStance('stand');
    this.character.teleport(x, y, z);
    this.velocity.set(0, 0, 0);
    this.position.set(
      this.character.position.x,
      this.character.position.y,
      this.character.position.z
    );
    this.prevPosition.copy(this.position);
    this.renderPosition.copy(this.position);
    this.groundRise = this.prevGroundRise = 0;
    this.grounded = this.character.grounded;
    this.wasGrounded = this.grounded;
    this.leanAmount = 0;
    this.leanOffsetX = this.leanOffsetZ = 0;
    this._stepDistance = 0;
    this._bobPhase = 0;
    this._footHold = 0;
    this._jumpBuffer = 0;
    this.landEvent = this.stepEvent = null;
    this.state = 'stand';
  }

  /** Radians of gait phase; pi per footfall. Drives the camera's figure-eight. */
  get stepPhase(): number {
    return this._bobPhase;
  }
}
