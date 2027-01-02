/** One soldier's orders and what follows from them: when to think again, how to move, whether to
 * fire and where to look. The game and training (tools/squad-lab) share these rules. */
import type { Rng } from '../core/rng.ts';
import { type Contact, CONTACT_AGE } from './evidence.ts';
import { seeing, type Watcher } from './sight.ts';
import { RUN_SPEED, type Stance } from './squad-map.ts';
import {
  BURST,
  CONTINUE,
  GRENADE,
  type Options,
  type Order,
  QUIET,
  RUN,
  SPRAY,
  STAY,
} from './squad-options.ts';
import { COMBAT, FIRE_STYLES, type FireStyle, REACTION, SNEAK_PACE } from './tuning.ts';

/** Seconds between decisions. */
export const THINK = 1;
/** Seconds after being shot at that a soldier counts as under fire. */
const UNDER_FIRE = 1.5;

export class Mind {
  order: Order = STAY;
  stance: Stance = 0;
  fire: number = BURST;
  /** Places still ahead, the next one last. */
  path: number[] = [];
  /** Seconds since being hit; a near miss counts as a hit a second ago. */
  hurtAge: number = 99;

  decideAt: number;
  /** Temperament, -1 to 1: how much losses matter, and how much time does. */
  readonly care: number;
  readonly haste: number;

  constructor(now: number, rng: Pick<Rng, 'float' | 'range'>) {
    this.decideAt = now + rng.float() * THINK;
    this.care = rng.range(-1, 1);
    this.haste = rng.range(-1, 1);
  }

  /** A reason to think again. */
  hurry(now: number): void {
    this.decideAt = Math.min(this.decideAt, now + REACTION);
  }
  /** Hit, or only shot at: a soldier who was not under fire thinks again. */
  alarm(hit: boolean, now: number): void {
    if (!this.underFire) this.hurry(now);
    this.hurtAge = Math.min(this.hurtAge, hit ? 0 : 1);
  }
  private get underFire(): boolean {
    return this.hurtAge <= UNDER_FIRE;
  }

  /** Take up an order; false when it changes nothing about where to go. */
  obey(
    options: Options,
    at: number,
    order: Order,
    dest: number,
    stance: number,
    fire: number
  ): boolean {
    this.fire = fire;
    if (order === CONTINUE || order === GRENADE) return false;
    this.order = order;
    this.stance = stance ? 1 : 0;
    this.path.length = 0;
    if (order !== STAY) options.way(at, order, dest, this.path);
    return true;
  }

  posture(moving: boolean): Stance {
    return moving ? (this.order === QUIET ? 1 : 0) : this.stance;
  }
  get style(): FireStyle | null {
    return FIRE_STYLES[this.fire];
  }
  /** Pouring fire on the place where the player was just seen. */
  covers(w: Readonly<Watcher>): boolean {
    return this.fire === SPRAY && w.hasTarget && w.visualAge < COMBAT.suppressFireAge;
  }
  fires(w: Readonly<Watcher>): boolean {
    return !!this.style && (seeing(w) || this.covers(w));
  }

  /** Where to look from x, z without the player in view: at the latest contact while covering it or
   * under fire, or along a direct route. Otherwise null: wherever the player is likeliest to come
   * into view (`Outlook.face`). */
  gaze(
    w: Readonly<Watcher & Contact>,
    x: number,
    z: number,
    heading: number | null
  ): number | null {
    if (w.lastKnownAge < CONTACT_AGE && (this.covers(w) || this.underFire))
      return Math.atan2(w.lastKnown.x - x, w.lastKnown.z - z);
    return this.order === RUN ? heading : null;
  }
}

/** Metres per second of a soldier under way. */
export const pace = (want: number, crouched: boolean, suppression: number): number =>
  want * (crouched ? SNEAK_PACE : 1) * (1 - suppression * 0.25);
/** What a soldier wants to do on the way, before `pace`. */
export const stride = (firing: boolean, crouched: boolean): number =>
  firing && !crouched ? COMBAT.firingSpeed : RUN_SPEED;
/** Radians a second a body turns. */
export const turnRate = (speed: number): number => (speed > 0.3 ? 6.5 : 3.4);
