/** Health, plates, suppression and directional damage feedback.
 * No passive regeneration: only completed bandages restore health. UI owns indicator lifetime.
 * Suppression is independent of health and drives sway/shake without taking control.
 */

import * as THREE from 'three';

import type { EngineContext } from '../core/context.ts';
import type { DamageCause, EngineEventMap } from '../core/events.ts';
import { clamp01, DEG, lerp } from '../core/math.ts';
import type { CameraRig } from './camera.ts';
import { approach } from './springs.ts';
import { HEALTH } from './tuning.ts';

/** One heart sound `t` seconds after it starts: a sharp squeeze, then a slow release. */
const thump = (t: number, release: number): number =>
  t <= 0 ? 0 : 1.25 * (1 - Math.exp(-t / 0.018)) * Math.exp(-t / release);

const _hit = new THREE.Vector2();

export class Health {
  declare ctx: EngineContext;
  declare rig: CameraRig | null;

  max: number = HEALTH.max;
  value: number = HEALTH.max;
  /** Consumable buffer, bought at the market. Absorbs before health; no regen. */
  armour: number = 0;
  maxArmour: number = HEALTH.maxArmour;
  dead: boolean = false;
  lastDamageTime: number = -100;
  suppression: number = 0;
  hitFlash: number = 0;
  /** Screen directions (y down) of recent wounds, each 0..1 long. Two, so that crossfire
   * marks both sides instead of cancelling out. */
  readonly splashes = [new THREE.Vector2(), new THREE.Vector2()] as const;
  // Beat phase controls cadence; age tracks the recording's two visual thumps.
  beatPhase: number = 0;
  beatAge: number = 1; // silence until the first recorded beat
  pulse: number = 0;
  effect: number = 0; // 0..1 overall low-health treatment weight
  _payload: EngineEventMap['damage:taken'] = {
    amount: 0,
    from: new THREE.Vector3(),
    health: 0,
    direction: 0,
    armourAbsorbed: 0,
    armour: 0,
    plateBreak: false,
  };

  constructor(ctx: EngineContext, rig: CameraRig | null) {
    this.ctx = ctx;
    this.rig = rig;
  }

  get fraction(): number {
    return clamp01(this.value / this.max);
  }

  get low(): boolean {
    return this.fraction < HEALTH.lowThreshold;
  }

  reset(): void {
    this.value = this.max;
    this.armour = 0; // plates do not regen; spawn/restart issue one plate
    this.dead = false;
    this.suppression = 0;
    this.hitFlash = 0;
    for (const splash of this.splashes) splash.set(0, 0);
    this.effect = 0;
    this.beatAge = 1;
    this.pulse = 0;
    this.lastDamageTime = -100;
    // Publish resets too: living-player respawns have no death-camera event.
    this._emitState();
  }

  /** Diagnostic override without damage feedback; publish explicitly, never poll. */
  setDebugValue(value: number): void {
    this.value = value;
    this._emitState();
  }

  /**
   * @param from world position of the attacker/blast
   * @param yaw  view yaw, for the direction of `from`
   * @param cause who and what did it; nobody for a fall
   */
  damage(
    amount: number,
    from: THREE.Vector3 | null,
    yaw = 0,
    { source = null, weapon = null, shot = 0 }: DamageCause = {}
  ): number {
    if (this.dead || amount <= 0) return 0;
    // Plates cut incoming, leftover soaks. Armour is a buffer, not a free hit.
    const incoming = this.armour > 0 ? amount * (1 - HEALTH.armourReduction) : amount;
    const absorbed = Math.min(this.armour, incoming);
    this.armour -= absorbed;
    const before = this.value;
    this.value = Math.max(0, this.value - (incoming - absorbed));
    const dealt = before - this.value;
    if (dealt > 0) this.lastDamageTime = this.ctx.time.elapsed;

    // ---- direction in view space ---------------------------------------
    let angle = 0;
    if (from) {
      const dx = from.x - this.ctx.camera.position.x;
      const dz = from.z - this.ctx.camera.position.z;
      // Forward at yaw is (-sin, -cos); right is (cos, -sin).
      const f = -Math.sin(yaw) * dx - Math.cos(yaw) * dz;
      const r = Math.cos(yaw) * dx - Math.sin(yaw) * dz;
      angle = Math.atan2(r, f);
    }

    // ---- felt response --------------------------------------------------
    const severity = clamp01(dealt / 45);
    if (dealt > 0) {
      this.hitFlash = clamp01(this.hitFlash + HEALTH.effect.hitFlash * (0.4 + severity));
      if (from) this._addSplash(angle, 0.45 + severity * 0.55);
    }
    this.addSuppression(HEALTH.suppression.perHit * (0.5 + severity));
    if (this.rig) {
      // Damage feedback returns instead of permanently moving the sightline.
      const s = 0.6 + severity * 1.9;
      this.rig.addKick(
        (1.1 + severity) * DEG * s * 0.7,
        -Math.sin(angle) * (1.4 * DEG) * s,
        -Math.sin(angle) * (2.2 * DEG) * s,
        0.008 * s
      );
      this.rig.addTrauma(0.22 * s);
    }

    const p = this._payload;
    p.amount = dealt;
    p.health = this.value;
    p.direction = angle;
    p.armourAbsorbed = absorbed;
    p.armour = this.armour;
    p.plateBreak =
      absorbed > 0 &&
      Math.ceil((this.armour + absorbed) / HEALTH.plateSize) >
        Math.ceil(this.armour / HEALTH.plateSize);
    p.from.copy(from ?? this.ctx.camera.position);
    p.source = source;
    p.weapon = weapon;
    p.shot = shot;
    this.ctx.events.emit('damage:taken', p);

    if (this.value <= 0) {
      this.dead = true;
      // Copy the transient vectors: listeners may retain these for a death
      // camera/corpse, and both the camera and incoming event payloads continue
      // to move after this synchronous dispatch.
      this.ctx.events.emit('player:death', {
        position: this.ctx.camera.position.clone(),
        from: from?.clone() ?? null,
        amount: dealt,
        source,
        weapon,
        shot,
      });
      // (death allocations are fine — this happens once)
    }
    this._emitState();
    return dealt;
  }

  /** Join the wound that already points this way, or take over the fainter one. */
  _addSplash(angle: number, strength: number): void {
    const [a, b] = this.splashes;
    _hit.set(Math.sin(angle), -Math.cos(angle)).multiplyScalar(strength);
    let into = a.dot(_hit) >= b.dot(_hit) ? a : b;
    if (into.dot(_hit) <= 0) into = (a.length() <= b.length() ? a : b).set(0, 0);
    into.add(_hit).clampLength(0, 1);
  }

  heal(amount: number): number {
    if (this.dead || amount <= 0) return 0;
    const before = this.value;
    this.value = Math.min(this.max, this.value + amount);
    const applied = this.value - before;
    if (applied > 0) this._emitState();
    return applied;
  }

  /** Buy armour at the market: 50 HP per plate, capped at maxArmour. */
  addArmour(amount: number): void {
    this.armour = Math.min(this.maxArmour, this.armour + Math.max(0, amount));
  }

  addSuppression(a: number): void {
    this.suppression = clamp01(this.suppression + a);
  }

  update(dt: number): void {
    const H = HEALTH;

    // ---- pools ----------------------------------------------------------
    this.suppression = Math.max(0, this.suppression - H.suppression.decay * dt);
    this.hitFlash = approach(this.hitFlash, 0, H.effect.hitFlashTau, dt);
    const fade = approach(1, 0, H.effect.splashTau, dt);
    for (const splash of this.splashes) splash.multiplyScalar(fade);

    // ---- low-health treatment weight ------------------------------------
    // Fresh wounds hit harder; settled ones ease off, but less the closer to death.
    // Death holds the full treatment until the next spawn resets it.
    const depth = Math.max(0, 1 - this.fraction / H.lowThreshold);
    const wound = depth > 0 ? lerp(0.12, 1, Math.pow(depth, 0.75)) : 0;
    const since = this.ctx.time.elapsed - this.lastDamageTime;
    const fresh = 1 - clamp01((since - 0.4) / H.effect.woundSettle);
    const eased = (1 - H.effect.persistScale) * (1 - wound * wound) * (1 - fresh);
    const target = wound * (1 - eased);
    const tau = target > this.effect ? 0.25 : H.effect.recoverTau;
    this.effect = approach(this.effect, target, tau, dt);

    // ---- heartbeat ------------------------------------------------------
    if (this.low && !this.dead && this.effect > 0.004) {
      const freq = lerp(H.effect.heartbeatMin, H.effect.heartbeatMax, depth);
      this.beatPhase += dt * freq;
      this.beatAge += dt;
      if (this.beatPhase >= 1) {
        this.beatPhase -= Math.floor(this.beatPhase);
        this.beatAge = 0;
        this.ctx.events.emit('player:heartbeat', { strength: this.effect });
      }
      // Seconds since the recording started, not fractions of the variable-rate cycle.
      const [lub, dub] = H.effect.thumps;
      const t = this.beatAge;
      this.pulse = clamp01(thump(t - lub, 0.1) + 0.6 * thump(t - dub, 0.12)) * this.effect;
    } else {
      // The first beat follows the wound closely.
      this.beatPhase = 0.7;
      this.beatAge = 1;
      this.pulse = 0;
    }

    // ---- suppression feel ------------------------------------------------
    if (this.rig && this.suppression > 0.02) {
      this.rig.addTrauma(this.suppression * H.suppression.shakeScale * dt);
    }
  }

  _emitState(): void {
    this.ctx.events.emit('player:health', { fraction: this.fraction });
  }
}
