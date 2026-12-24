import * as THREE from 'three';

import type { EngineContext, EngineSystems, SystemId } from '../core/context.ts';
import { DEG } from '../core/math.ts';
import { MASK } from '../physics/surfaces.ts';

/**
 * RADIO — laser-marked missile strike.
 *
 * The radio item (equip, laser, charges) lives in WeaponSystem._updateRadio.
 * Damage uses the canonical `explosion` event, same as a grenade.
 *
 *   radio.callStrike(target, caller)   launch at a fixed mark; false if refused
 *   radio.clearStrike()                remove the missile (restart/capture cleanup)
 *   radio.airborne                     a missile is in flight
 *
 * Events: radio:strike { position }
 */

const STRIKE = {
  flight: 3, // s from the call to impact
  speed: 200, // m/s, straight down the approach line
  radius: 20, // m blast radius (the grenade is 10)
  damage: 500, // kills an unarmoured target within about 11 m in the open
  clearance: 80, // m of open air the approach needs above the mark
};
/** Approach candidates, best first: shallow and over the caller's shoulder, then steeper. */
const ELEVATIONS = [45, 60, 75].map((a): number => a * DEG);
const TURNS = [0, 30, -30, 60, -60, 100, -100, 140, -140, 180].map((a): number => a * DEG);

type RadioContext = Pick<EngineContext, 'scene' | 'get' | 'peek' | 'events'>;

export class RadioSystem {
  static readonly id = 'radio';
  static readonly deps: SystemId[] = ['weapons', 'physics'];
  declare ctx: RadioContext;
  /** One retained missile: only one flies at a time. */
  readonly missile: THREE.Group = new THREE.Group();
  declare _physics: EngineSystems['physics'];
  /** Nose to nozzle, m. */
  _length = 0;
  /** Seconds to impact; 0 while idle. */
  _remaining = 0;
  readonly _target: THREE.Vector3 = new THREE.Vector3();
  /** Unit vector from the target back up the flight path. */
  readonly _approach: THREE.Vector3 = new THREE.Vector3();
  readonly _nozzle: THREE.Vector3 = new THREE.Vector3();
  _voice: ReturnType<EngineSystems['audio']['startMissile']> = null;
  _off: (() => void)[] = [];

  async init(ctx: RadioContext): Promise<void> {
    this.ctx = ctx;
    this._physics = ctx.get('physics');
    const mesh = ctx.get('weapons').createMissile();
    this._length = -new THREE.Box3().setFromObject(mesh).min.z;
    this.missile.add(mesh);
    this.missile.visible = false;
    ctx.scene.add(this.missile);
    this._off.push(ctx.events.on('game:restart', (): void => this.clearStrike()));
  }

  get airborne(): boolean {
    return this._remaining > 0;
  }

  /** Launch at `target`, a point just clear of the marked surface. Refused while a missile is
   * airborne or when cover blocks every approach. */
  callStrike(target: THREE.Vector3, caller: THREE.Vector3): boolean {
    if (this.airborne || !this._findApproach(target, caller)) return false;
    this._target.copy(target);
    this._remaining = STRIKE.flight;
    this._place();
    // lookAt() leads an object's +Z, the nose, towards the mark.
    this.missile.lookAt(this._target);
    this.missile.visible = true;
    this.ctx.events.emit('radio:strike', { position: this._target });
    return true;
  }

  private _findApproach(target: THREE.Vector3, caller: THREE.Vector3): boolean {
    const behind = Math.atan2(caller.x - target.x, caller.z - target.z);
    for (const elevation of ELEVATIONS) {
      const flat = Math.cos(elevation);
      for (const turn of TURNS) {
        this._approach.set(
          Math.sin(behind + turn) * flat,
          Math.sin(elevation),
          Math.cos(behind + turn) * flat
        );
        if (!this._physics.raycastAny(target, this._approach, STRIKE.clearance, MASK.WORLD))
          return true;
      }
    }
    return false;
  }

  private _place(): void {
    this.missile.position
      .copy(this._target)
      .addScaledVector(this._approach, this._remaining * STRIKE.speed);
  }

  update(dt: number): void {
    if (!this.airborne) return;
    const step = Math.min(dt, this._remaining);
    this._remaining -= step;
    this._place();
    if (this._remaining <= 0) {
      this._detonate();
      return;
    }
    const { position } = this.missile;
    // Audio may still be loading, or suspended, when the strike is called.
    if (!this._voice || this._voice.ended)
      this._voice = this.ctx.peek('audio')?.startMissile(position) ?? null;
    this._voice?.move(position, dt <= 0);
    if (step > 0) {
      this._nozzle.copy(position).addScaledVector(this._approach, this._length);
      this.ctx.peek('fx')?.missileExhaust(this._nozzle, this._approach, STRIKE.speed, step);
    }
  }

  private _detonate(): void {
    this.clearStrike();
    this.ctx.events.emit('explosion', {
      kind: 'bomb',
      position: this._target.clone(),
      radius: STRIKE.radius,
      damage: STRIKE.damage,
      source: this.ctx.peek('player'),
    });
  }

  clearStrike(): void {
    this._remaining = 0;
    this.missile.visible = false;
    this._voice?.stop();
    this._voice = null;
  }

  dispose(): void {
    for (const off of this._off) off();
    this._off.length = 0;
    // Weapons owns the missile's geometry and finish.
    this.clearStrike();
    this.missile.removeFromParent();
  }
}
