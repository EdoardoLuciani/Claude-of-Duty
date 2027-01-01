/** Camera presentation layers stance, cadence-locked bob, land/slide/mantle, sway and transients.
 * Weapon recoil stays on the weapon rig; returning kick and fire vibration here are cosmetic.
 * Build position offsets in yaw space so looking up cannot turn vertical bob into forward motion.
 */

import * as THREE from 'three';

import type { EngineContext } from '../core/context.ts';
import { clamp, clamp01, DEG, lerp, SPEED_OF_SOUND, Spring } from '../core/math.ts';
import type { Health } from './health.ts';
import type { Movement } from './movement.ts';
import { approach, hashNoise, RecoilAxis } from './springs.ts';
import { CAMERA, MOVE } from './tuning.ts';

export class CameraRig {
  ctx: EngineContext;
  dip: Spring;
  step: Spring;
  /** Eye height still to catch up after the feet snapped over a step. */
  stepLag: Spring;
  _groundRise: number = 0;
  punch: Spring;
  fov: number;
  // ---- smoothed stance -------------------------------------------------
  eye: number = 1.66;
  // ---- bob -------------------------------------------------------------
  bobWeight: number = 0;
  bobRoll: number = 0;
  bobPitch: number = 0;
  /** Second, independent channel: `weapons` pushes into this one. */
  kickPitch: RecoilAxis = new RecoilAxis(11, 0.58, 0.22, 0.28);
  kickYaw: RecoilAxis = new RecoilAxis(11.5, 0.6, 0.22, 0.28);
  kickRoll: RecoilAxis = new RecoilAxis(9, 0.62, 0.22, 0.22);
  // ---- rolls -----------------------------------------------------------
  strafeRoll: number = 0;
  turnRoll: number = 0;
  slideRoll: number = 0;
  airRoll: number = 0;
  // ---- shake -----------------------------------------------------------
  trauma: number = 0;
  shakeTime: number = 0;
  /** Heavy-ordnance rumble envelope, 0..1. */
  blast: number = 0;
  /** Strength and seconds to arrival of a ground shock still on its way. */
  _blastNext: number = 0;
  _blastDelay: number = 0;
  // Cosmetic; sampled in applyFireVibe, never composed into this.rotation.
  fireVibe: number = 0;
  fireVibeTime: number = 0;
  fireVibeAmp: number = 1;
  // ---- breathing -------------------------------------------------------
  breathPhase: number = 0;
  fovMove: number = 1;
  fovAds: number = 1;
  /** The held weapon's own ADS zoom, if it has one. Published by `weapons`. */
  adsFovScale: number | undefined;
  // ---- slide -----------------------------------------------------------
  slideBlend: number = 0;
  slideSide: number = 1;
  // ---- outputs ---------------------------------------------------------
  bobOffset: THREE.Vector3 = new THREE.Vector3();
  offset: THREE.Vector3 = new THREE.Vector3();
  eyePosition: THREE.Vector3 = new THREE.Vector3();
  rotation: THREE.Euler = new THREE.Euler(0, 0, 0, 'YXZ');
  forward: THREE.Vector3 = new THREE.Vector3(0, 0, -1);
  // scratch
  _fwd: THREE.Vector3 = new THREE.Vector3();
  _right: THREE.Vector3 = new THREE.Vector3();

  constructor(ctx: EngineContext) {
    this.ctx = ctx;
    const C = CAMERA;

    // ---- springs ---------------------------------------------------------
    this.dip = new Spring(C.land.freq, C.land.damping, 0); // landing
    this.step = new Spring(C.step.freq, C.step.damping, 0); // footfall
    this.stepLag = new Spring(C.stepLag.freq, 1, 0); // critical: eases in, never bounces
    // Weapon recoil lives on the viewmodel rig; only transient punch lives here.
    this.punch = new Spring(C.recoil.punchFreq, C.recoil.punchDamping, 0);

    // ---- fov -------------------------------------------------------------
    this.fov = ctx.config.fov;
  }

  reset(eye: number): void {
    this.eye = eye;
    this.bobWeight = 0;
    this.dip.reset(0);
    this.step.reset(0);
    this.stepLag.reset(0);
    this._groundRise = 0; // the teleport before every reset zeroes movement's too
    this.kickPitch.reset();
    this.kickYaw.reset();
    this.kickRoll.reset();
    this.punch.reset(0);
    this.trauma = 0;
    this.blast = this._blastNext = this._blastDelay = 0;
    this.fireVibe = 0;
    this.fireVibeTime = 0;
    this.strafeRoll = 0;
    this.turnRoll = 0;
    this.slideRoll = 0;
    this.slideBlend = 0;
    this.fovMove = 1;
    this.fovAds = 1;
  }

  /** Returning rotation and positional punch for weapon/environment feedback. */
  addKick(pitch: number, yaw: number, roll: number, punch = 0): void {
    this.kickPitch.kick(pitch);
    this.kickYaw.kick(yaw);
    this.kickRoll.kick(roll);
    if (punch) this.punch.impulse(-punch * 14);
  }

  addTrauma(a: number): void {
    this.trauma = clamp01(this.trauma + a);
  }

  /** Ground shock from heavy ordnance `distance` metres away, arriving with its sound. */
  addBlast(distance: number): void {
    const B = CAMERA.blast;
    const strength = Math.pow(clamp01(1 - distance / B.range), B.exponent);
    if (strength <= 0) return;
    this._blastNext = strength;
    this._blastDelay = distance / SPEED_OF_SOUND;
  }

  /** Refresh envelope to 1. Overlapping shots do not stack; phase keeps running. */
  addFireVibe(amplitude: number): void {
    if (!(amplitude > 0)) return;
    this.fireVibeAmp = amplitude;
    this.fireVibe = 1;
  }

  clearFireVibe(): void {
    this.fireVibe = 0;
  }

  onLand(speed: number): number {
    const L = CAMERA.land;
    const t = clamp01((speed - L.minSpeed) / (L.fullSpeed - L.minSpeed));
    if (t <= 0) return 0;
    // Perceptual curve: a 3 m/s landing should still be felt a little.
    const mag = Math.pow(t, 0.72);
    this.dip.impulse(-L.dipImpulse * mag);
    this.addKick(L.pitch * mag, 0, L.roll * mag * this.slideSide);
    this.addTrauma(L.trauma * mag * mag);
    return mag;
  }

  onFootstep(running: boolean, stance: Movement['stance']): void {
    const S = CAMERA.step;
    let amp = S.impulse * (running ? S.sprintScale : 1);
    if (stance === 'crouch') amp *= 0.55;
    else if (stance === 'prone') amp *= 0.3;
    this.step.impulse(-amp);
  }

  onSlideStart(side: number): void {
    this.slideSide = side;
    this.dip.impulse(-0.9);
    this.addTrauma(0.12);
  }

  update(dt: number, m: Movement, health: Health): void {
    const C = CAMERA;
    const cfg = this.ctx.config;
    const ads = clamp01(m.adsAmount);

    // ---- stance / eye height --------------------------------------------
    const targetEye = m.eyeHeight + (m.sliding ? -0.1 : 0);
    const growing = targetEye > this.eye;
    const tau =
      m.stance === 'prone' || this.eye < 0.75
        ? MOVE.stanceTau.prone
        : growing
          ? MOVE.stanceTau.crouchStand
          : MOVE.stanceTau.standCrouch;
    this.eye = approach(this.eye, targetEye, tau, dt);

    // ---- slide envelope --------------------------------------------------
    const slideTarget = m.sliding ? 1 - 0.45 * m.slideProgress : 0;
    this.slideBlend = approach(this.slideBlend, slideTarget, m.sliding ? 0.045 : 0.09, dt);

    // ---- yaw basis -------------------------------------------------------
    const sy = Math.sin(m.yaw),
      cy = Math.cos(m.yaw);
    this._fwd.set(-sy, 0, -cy);
    this._right.set(cy, 0, -sy);

    // ---- bob -------------------------------------------------------------
    this._updateBob(dt, m, ads);

    // ---- springs ---------------------------------------------------------
    this.dip.step(dt);
    this.step.step(dt);
    // Sampled like the feet, so the two cancel exactly within a physics step.
    const rise = lerp(m.prevGroundRise, m.groundRise, clamp01(this.ctx.time.alpha));
    this.stepLag.value -= rise - this._groundRise;
    this._groundRise = rise;
    this.stepLag.step(dt);
    this.punch.step(dt);
    this.kickPitch.step(dt);
    this.kickYaw.step(dt);
    this.kickRoll.step(dt);

    // ---- rolls -----------------------------------------------------------
    const R = C.roll;
    const strafeTarget = -m.cmd.x * R.strafe * (m.grounded ? 1 : 0.45) * (1 - 0.6 * ads);
    this.strafeRoll = approach(this.strafeRoll, strafeTarget, R.tau, dt);
    const turnTarget = clamp(m.yawRate * R.yawRate, -R.yawRateMax, R.yawRateMax) * (1 - 0.5 * ads);
    this.turnRoll = approach(this.turnRoll, turnTarget, R.tau * 1.4, dt);
    const slideRollTarget = m.sliding ? -this.slideSide * R.slide : 0;
    this.slideRoll = approach(this.slideRoll, slideRollTarget, 0.1, dt);
    const airTarget = m.grounded ? 0 : clamp(-m.velocity.y * 0.02, -1, 1) * R.air;
    this.airRoll = approach(this.airRoll, airTarget, 0.22, dt);

    // ---- blast shock ------------------------------------------------------
    const X = C.blast;
    if (this._blastNext > 0 && (this._blastDelay -= dt) <= 0) {
      const strength = this._blastNext;
      this._blastNext = 0;
      this.blast = Math.max(this.blast, strength);
      const side = hashNoise(this.shakeTime, 71) < 0 ? -1 : 1;
      this.addKick(X.jolt * strength, 0, X.jolt * 0.6 * strength * side, X.punch * strength);
    }
    this.blast = this.blast > 0.002 ? approach(this.blast, 0, X.tau, dt) : 0;

    // ---- trauma shake ----------------------------------------------------
    const S = C.shake;
    this.trauma = Math.max(0, this.trauma - S.decay * dt);
    const shake = this.trauma * this.trauma;
    this.shakeTime += dt * S.freq;
    // Decay here so pause (dt = 0) freezes; not composed into this.rotation.
    if (this.fireVibe > 0 && dt > 0) {
      this.fireVibe = Math.max(0, this.fireVibe - dt / C.fireVibe.duration);
    }
    this.fireVibeTime += dt * C.fireVibe.freq;
    let shakePitch = 0,
      shakeYaw = 0,
      shakeRoll = 0,
      shakeX = 0,
      shakeY = 0;
    if (shake > 1e-4) {
      shakePitch = hashNoise(this.shakeTime, 11) * shake * S.rot * DEG;
      shakeYaw = hashNoise(this.shakeTime + 31.7, 23) * shake * S.rot * DEG;
      shakeRoll = hashNoise(this.shakeTime + 57.1, 37) * shake * S.rot * 0.7 * DEG;
      shakeX = hashNoise(this.shakeTime * 0.8 + 13.3, 41) * shake * S.pos;
      shakeY = hashNoise(this.shakeTime * 0.8 + 71.9, 53) * shake * S.pos;
    }

    if (this.blast > 0) {
      const t = this.shakeTime * (X.freq / S.freq);
      shakePitch += hashNoise(t + 5.3, 61) * this.blast * X.rot;
      shakeYaw += hashNoise(t + 41.9, 67) * this.blast * X.rot * 0.7;
      shakeRoll += hashNoise(t + 77.7, 73) * this.blast * X.rot * 0.8;
      shakeX += hashNoise(t + 23.1, 79) * this.blast * X.pos;
      shakeY += hashNoise(t + 91.3, 83) * this.blast * X.pos;
    }

    // ---- breathing sway --------------------------------------------------
    const B = C.breath;
    const moveFactor = clamp01(m.horizontalSpeed / 2.2);
    let amp = B.amp;
    amp *= lerp(1, B.adsScale, ads);
    amp *= lerp(1, B.lowHealthScale, 1 - clamp01(health.fraction));
    amp *= lerp(1, B.suppressionScale, clamp01(health.suppression));
    amp *= 1 - B.moveDamp * moveFactor;
    this.breathPhase += dt;
    const bA = Math.sin(this.breathPhase * Math.PI * 2 * B.freqA);
    const bB = Math.sin(this.breathPhase * Math.PI * 2 * B.freqB + 1.7);
    const breathPitch = (bA * 0.7 + bB * 0.3) * amp;
    const breathYaw = (bB * 0.75 - bA * 0.25) * amp * 1.15;
    const breathPos = (bA * 0.6 + bB * 0.4) * B.posAmp * (1 - 0.8 * moveFactor);

    // ---- mantle ----------------------------------------------------------
    const mm = m.mantleMotion;
    const mantleY = mm.active ? mm.camY : 0;
    const mantleFwd = mm.active ? mm.camForward : 0;
    const mantlePitch = mm.active ? mm.camPitch : 0;
    const mantleRoll = mm.active ? mm.camRoll : 0;

    // ---- assemble position ----------------------------------------------
    const base = m.sampleRender(this.ctx.time.alpha);
    const bobX = this.bobOffset.x;
    const bobY = this.bobOffset.y;
    const bobZ = this.bobOffset.z;

    // Lean is applied in world space further down (it comes from the validated
    // capsule probe, not from the bob basis).
    const lateral = bobX + shakeX;
    const vertical =
      bobY +
      this.dip.value +
      this.step.value +
      this.stepLag.value +
      shakeY +
      mantleY +
      breathPos -
      this.slideBlend * 0.1;
    const forward = bobZ + this.punch.value + mantleFwd + this.slideBlend * 0.045;

    this.offset.set(0, 0, 0);
    this.offset.addScaledVector(this._right, lateral);
    this.offset.addScaledVector(this._fwd, forward);
    this.offset.y += vertical;

    this.eyePosition.set(
      base.x + m.leanOffsetX + this.offset.x,
      base.y + this.eye + this.offset.y - Math.abs(m.leanAmount) * MOVE.lean.drop,
      base.z + m.leanOffsetZ + this.offset.z
    );

    // ---- assemble rotation ----------------------------------------------
    const pitch = clamp(
      m.pitch + this.kickPitch.value + breathPitch + this.bobPitch + shakePitch + mantlePitch,
      -CAMERA.pitchLimit,
      CAMERA.pitchLimit
    );
    const yaw = m.yaw + this.kickYaw.value + breathYaw + shakeYaw;
    const roll =
      this.strafeRoll +
      this.turnRoll +
      this.slideRoll +
      this.airRoll +
      this.bobRoll +
      this.kickRoll.value +
      shakeRoll +
      mantleRoll -
      m.leanAmount * MOVE.lean.roll;

    this.rotation.set(pitch, yaw, roll);

    // ---- FOV -------------------------------------------------------------
    const F = C.fov;
    let moveTarget = 1;
    if (m.sliding) moveTarget = F.slide;
    else if (m.sprinting) moveTarget = F.sprint;
    else if (!m.grounded && m.velocity.y < -6) moveTarget = F.air;
    this.fovMove = approach(this.fovMove, moveTarget, F.moveTau, dt);
    const adsFov = this.adsFovScale ?? cfg.adsFovScale;
    this.fovAds = approach(this.fovAds, lerp(1, adsFov, ads), F.adsTau, dt);
    this.fov = cfg.fov * this.fovMove * this.fovAds;
  }

  _updateBob(dt: number, m: Movement, ads: number): void {
    const B = CAMERA.bob;
    const speed = m.horizontalSpeed;

    // Phase comes from the movement machine's gait accumulator (pi per footfall)
    // rather than being integrated here, so the bob can never drift out of sync
    // with the footstep events after a jump or a stance change. The +pi/2 offset
    // puts the horizontal extreme exactly on the footfall.
    const th = m.stepPhase + Math.PI * 0.5;

    // Weight: speed-scaled (sprint bobs more than a walk, but not linearly),
    // faded out in the air and while sliding or aiming.
    let w = Math.min(B.speedCap, Math.pow(speed / 4.57, B.speedExp));
    if (!m.grounded || m.sliding) w = 0;
    w *= lerp(1, B.adsScale, ads);
    if (m.stance === 'prone') w *= 0.35;
    this.bobWeight = approach(this.bobWeight, w, B.airFade, dt);

    const wt = this.bobWeight;
    this.bobOffset.set(
      Math.sin(th) * B.ampX * wt,
      Math.sin(th * 2) * B.ampY * wt,
      Math.cos(th * 2) * B.ampZ * wt
    );
    this.bobRoll = -Math.sin(th) * B.roll * wt;
    this.bobPitch = Math.cos(th * 2) * B.pitch * wt;
  }

  /** Overlay onto the gameplay pose. Idempotent; does not touch `this.forward`. */
  applyFireVibe(
    camera: THREE.PerspectiveCamera,
    viewCamera: THREE.Camera,
    anchor: THREE.Object3D,
    ads: number
  ): void {
    const F = CAMERA.fireVibe;
    const intensity = clamp01(this.ctx.config.firingShake);
    const e = this.fireVibe;
    if (e <= 1e-4 || intensity <= 1e-4) return;
    let atten = lerp(1, F.adsScale, ads);
    const fovScale = this.adsFovScale ?? this.ctx.config.adsFovScale;
    if (ads > 0 && fovScale < 0.5) {
      atten *= lerp(1, F.opticScale, ads * clamp01((0.62 - fovScale) / 0.37));
    }
    const gain = e * this.fireVibeAmp * atten * intensity;
    const t = this.fireVibeTime;
    const p = (Math.sin(t * Math.PI * 2) * 0.72 + hashNoise(t, 11) * 0.28) * gain * F.pitch;
    const r =
      (Math.sin(t * Math.PI * 2 * 1.17 + 0.8) * 0.78 + hashNoise(t + 17.3, 41) * 0.22) *
      gain *
      F.roll;
    const y = hashNoise(t + 29.1, 23) * gain * F.yaw;
    if (Math.abs(p) + Math.abs(y) + Math.abs(r) < 1e-8) return;
    camera.rotation.set(this.rotation.x + p, this.rotation.y + y, this.rotation.z + r);
    camera.updateMatrixWorld();
    viewCamera.position.copy(camera.position);
    viewCamera.quaternion.copy(camera.quaternion);
    anchor.position.copy(camera.position);
    anchor.quaternion.copy(camera.quaternion);
    anchor.updateMatrixWorld();
  }

  /** Write the composed transform onto the engine camera. */
  applyTo(camera: THREE.PerspectiveCamera): void {
    camera.position.copy(this.eyePosition);
    camera.rotation.set(this.rotation.x, this.rotation.y, this.rotation.z);
    if (Math.abs(camera.fov - this.fov) > 1e-3) {
      camera.fov = this.fov;
      camera.updateProjectionMatrix();
    }
    camera.updateMatrixWorld();
    this.forward.set(0, 0, -1).applyQuaternion(camera.quaternion);
  }
}
