/** One soldier's orders and what follows from them: when to think again, how to move, whether to
 * fire and where to look. The game and training (tools/squad-lab) share these rules. */
import { seeing, type Watcher } from './sight.ts';
import type { Outlook } from './squad-belief.ts';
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

  constructor(
    public decideAt: number,
    /** Temperament, -1 to 1: how much losses matter, and how much time does. */
    readonly care: number,
    readonly haste: number
  ) {}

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

  /** Where to look without the player in view: at the latest contact while covering it or under
   * fire, along a direct route, or where the player is likeliest to come into view. */
  gaze(
    w: Readonly<Watcher>,
    outlook: Outlook,
    at: number,
    eye: Stance,
    yaw: number,
    contact: number | null,
    heading: number | null
  ): number {
    if (contact !== null && (this.covers(w) || this.underFire)) return contact;
    if (heading !== null && this.order === RUN) return heading;
    return outlook.face(at, eye, yaw);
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
