/**
 * What a soldier weighs when deciding: a random handful of options, never a named tactic, each
 * described by the numbers the trained network reads. Training (tools/squad-lab) decides with this
 * same code. The order and scale of the numbers are the network's contract: retrain after any
 * change to them.
 */
import { GRENADE_FUSE, GRENADE_RADIUS } from '../core/grenades.ts';
import { wrapAngle } from '../core/math.ts';
import type { Rng } from '../core/rng.ts';
import type { Likely, Outlook } from './squad-belief.ts';
import { type SquadMap, SquadRoutes, type Stance } from './squad-map.ts';
import { CONTEXT, MAX_OPTIONS, OPTION } from './squad-policy.ts';
import { FIRE_STYLES, SNEAK_PACE } from './tuning.ts';

export const STAY = 0,
  CONTINUE = 1,
  /** The shortest way at a run. */
  RUN = 2,
  /** Out of sight where possible, at a run. */
  COVERED = 3,
  /** Out of sight, crouched and silent. */
  QUIET = 4,
  GRENADE = 5;
export type Order = 0 | 1 | 2 | 3 | 4 | 5;
/** The player's missile on a marked spot; only in training. */
export const STRIKE = 6;
/** Ways to move, and how many of them are weighed at a time. */
export const MOVES = [RUN, COVERED, QUIET] as const;
export const WAYS = 15;

/** Indices into FIRE_STYLES. */
export const BURST = 2,
  SPRAY = 3;
const HOLD = 0,
  AIMED = 1;

/** Fights are trained up to this long, seconds; the squad's sense of time stops there. */
export const LONG_FIGHT = 120;
/** Places on the longest route anyone takes. */
const LONGEST = 70;
/** A grenade this close is a danger, metres. */
export const BLAST = 7;
export const THROW_RANGE = 27;
/** No grenade lands closer to another soldier than this, metres: they may run into the blast. */
export const BLAST_CLEAR = GRENADE_RADIUS + GRENADE_FUSE * 4.6;
/** Metres around a target that a grenade and a missile are thrown to hit. */
const REACH = 4.5;
const STRIKE_REACH = 10;

/** Whoever is deciding. */
export interface Fighter {
  /** Place they decide from. */
  place: number;
  order: Order;
  stance: Stance;
  fire: number;
  /** Places still ahead, the next one last. */
  path: readonly number[];
  /** Share of full health. */
  health: number;
  grenades: number;
  /** Hands free to throw one. */
  canThrow: boolean;
  bandages: number;
  crouched: boolean;
  moving: boolean;
  climbing: boolean;
  /** Enemies in view. */
  seeing: number;
  suppression: number;
  /** Seconds since being hit or shot at. */
  hurtAge: number;
  /** Share of a full magazine. */
  ammo: number;
  reloading: boolean;
  /** Temperament, -1 to 1: how much losses matter, and how much time does. */
  care: number;
  haste: number;
}
export interface Mate {
  place: number;
  /** Where they are headed. */
  dest: number;
  stance: Stance;
  seeing: boolean;
}
/** What a side shares. */
export interface Team {
  outlook: Outlook;
  /** The living, without whoever is deciding. */
  mates: Mate[];
  /** How many there were at the start. */
  size: number;
  /** Living enemies. */
  foes: number;
  /** Live grenades and the seconds they have left. */
  grenades: readonly { place: number; left: number }[];
  /** Where members died, and when. */
  deaths: readonly { place: number; t: number }[];
  /** Time now, and as a share of LONG_FIGHT. */
  clock: number;
  elapsed: number;
}

const turn = (from: number, to: number): number => Math.abs(wrapAngle(to - from));

/** Whether a live grenade at one place is a danger to someone at another. */
export const endangers = (map: SquadMap, grenade: number, place: number): boolean =>
  map.distance(grenade, place) < BLAST && map.seen(1, 0, grenade, place) > 0;

export class Options {
  count = 0;
  readonly order = new Uint8Array(MAX_OPTIONS);
  readonly dest = new Uint16Array(MAX_OPTIONS);
  readonly stance = new Uint8Array(MAX_OPTIONS);
  readonly fire = new Uint8Array(MAX_OPTIONS);
  /** What the network reads, once `describe` has filled them. */
  readonly inputs = new Float32Array(MAX_OPTIONS * OPTION);
  readonly context = new Float32Array(CONTEXT);
  private readonly routes: SquadRoutes;
  private readonly goals = new Int32Array(MAX_OPTIONS);
  private readonly path: number[] = [];
  private readonly bearings = new Float64Array(MAX_OPTIONS);

  constructor(private readonly map: SquadMap) {
    this.routes = new SquadRoutes(map);
  }

  add(order: Order | typeof STRIKE, dest: number, stance: number, fire: number): void {
    const i = this.count++;
    this.order[i] = order;
    this.dest[i] = dest;
    this.stance[i] = stance;
    this.fire[i] = fire;
  }

  /** Gather what this soldier could do. */
  gather(me: Fighter, { outlook, mates }: Team, rng: Pick<Rng, 'int'>): void {
    const { map } = this,
      { place } = me,
      likely = outlook.now;
    this.count = 0;
    // How to shoot is part of every option.
    const anyFire = (): number => rng.int(0, FIRE_STYLES.length - 1);
    for (let stance = 0; stance < 2; stance++)
      for (let fire = 0; fire < FIRE_STYLES.length; fire++) this.add(STAY, place, stance, fire);
    if (me.path.length) {
      this.add(CONTINUE, me.path[0], me.stance, me.fire);
      this.add(CONTINUE, me.path[0], me.stance, anyFire());
    }
    for (let i = 0; i < WAYS; i++) {
      const dest = this.somewhere(i, place, likely, rng),
        order = MOVES[rng.int(0, MOVES.length - 1)],
        stance = rng.int(0, 1);
      if (dest !== place && map.within(place, dest)) this.add(order, dest, stance, anyFire());
    }
    // Nobody throws at a guess.
    if (me.canThrow && outlook.contactAge < 3)
      for (let i = 0; i < 3; i++) {
        const dest = likely.pick(rng),
          away = map.distance(place, dest);
        if (away <= GRENADE_RADIUS || away >= THROW_RANGE || !map.overlooks(place, dest)) continue;
        if (!mates.some((m): boolean => map.distance(m.place, dest) < BLAST_CLEAR))
          this.add(GRENADE, dest, 0, me.fire);
      }
  }

  /** Somewhere to go, by turns: a few steps away, further off, or where the enemy may be. */
  somewhere(turn: number, place: number, likely: Likely, rng: Pick<Rng, 'int'>): number {
    const { map } = this;
    if (turn % 5 < 2) return map.beside(place, rng);
    if (turn % 5 === 4) {
      const p = likely.pick(rng);
      return turn % 2 ? map.beside(p, rng) : p;
    }
    for (let tries = 0; tries < 60; tries++) {
      const p = rng.int(0, map.n - 1);
      if (map.travel(place, p) < 12) return p;
    }
    return place;
  }

  /** Fill `context` and `inputs`, leaving out the options that cannot be reached. */
  describe(me: Fighter, team: Team): void {
    const { map, context, inputs } = this,
      { place } = me,
      { outlook, mates } = team,
      { now, soon, risk, center } = outlook,
      here = map.pos[place * 3 + 1];
    this.watch(team);
    let mass = 0;
    for (let k = 0; k < now.count; k++) mass += now.weight[k];
    mass = 1 / Math.max(1, mass);

    let goals = 0;
    for (let i = 0; i < this.count; i++)
      if (this.order[i] === COVERED || this.order[i] === QUIET) this.goals[goals++] = this.dest[i];
    if (goals) this.routes.solve(place, risk[0], this.goals, goals);

    let kept = 0;
    for (let i = 0; i < this.count; i++) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only `add` writes them
      const order = this.order[i] as Order | typeof STRIKE,
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        stance = this.stance[i] as Stance,
        dest = this.dest[i],
        fire = this.fire[i];
      let seconds = 0,
        danger = 0,
        climbs = 0,
        past = 0;
      if (order !== STAY && order !== GRENADE && order !== STRIKE) {
        const path = order === CONTINUE ? me.path : this.path;
        if (order !== CONTINUE && !this.way(place, order, dest, this.path)) continue;
        if (path.length === 0 || path.length > LONGEST) continue;
        const quiet = order === QUIET || (order === CONTINUE && me.order === QUIET),
          dangers = risk[quiet ? 1 : 0];
        for (let k = path.length - 1, at = place; k >= 0; at = path[k--]) {
          const p = path[k],
            edge = map.edge(at, p),
            ladder = map.ladder[edge],
            time = map.time[edge] / (quiet && !ladder ? SNEAK_PACE : 1);
          seconds += time;
          danger += time * dangers[p];
          climbs += ladder;
          past = Math.max(past, this.heat(team, p));
        }
      }
      this.order[kept] = order;
      this.dest[kept] = dest;
      this.stance[kept] = stance;
      this.fire[kept] = fire;

      const thrown = order >= GRENADE,
        reach = order === STRIKE ? STRIKE_REACH : REACH;
      let view = 0,
        fresh = 0,
        check = 0,
        distance = 0,
        later = 0;
      for (let k = 0; k < now.count; k++) {
        const p = now.place[k],
          weight = now.weight[k],
          threat = weight * map.threat(stance, 0, dest, p),
          away = map.travel(dest, p);
        view += threat;
        if (!now.watched[k]) fresh += threat;
        distance += weight * Math.min(20, away);
        if (thrown ? map.distance(p, dest) < reach && map.seen(1, 0, dest, p) > 0 : away < 0.9)
          check += weight;
      }
      for (let k = 0; k < soon.count; k++)
        if (!soon.watched[k]) later += soon.weight[k] * map.threat(stance, 0, dest, soon.place[k]);

      let close = 9,
        angle = Math.PI,
        crowd = 0,
        friendly = 0;
      const bearing = this.bearing(outlook, dest);
      for (let m = 0; m < mates.length; m++) {
        const mate = mates[m],
          apart = turn(this.bearings[m], bearing);
        close = Math.min(close, map.travel(mate.dest, dest));
        angle = Math.min(angle, apart);
        if (apart < Math.PI / 4) crowd++;
        if (map.distance(mate.place, dest) < 8) friendly++;
      }

      const at = kept++ * OPTION,
        y = map.pos[dest * 3 + 1];
      inputs[at] = +(order === STAY);
      inputs[at + 1] = +(order === CONTINUE);
      inputs[at + 2] = +(order === RUN);
      inputs[at + 3] = +(order === COVERED);
      inputs[at + 4] = +(order === QUIET);
      inputs[at + 5] = +thrown;
      inputs[at + 6] = stance;
      inputs[at + 7] = seconds / 10;
      inputs[at + 8] = Math.min(3, danger / 2);
      inputs[at + 9] = climbs;
      inputs[at + 10] = past;
      inputs[at + 11] = Math.min(2, risk[0][dest]) * 2;
      inputs[at + 12] = Math.min(2, risk[stance][dest]) * 2;
      inputs[at + 13] = view * 2;
      inputs[at + 14] = view * mass * 2;
      inputs[at + 15] = fresh * mass * 2;
      inputs[at + 16] = later * mass * 2;
      inputs[at + 17] = check * mass;
      inputs[at + 18] = (distance * mass) / 10;
      inputs[at + 19] = (y - here) / 5;
      inputs[at + 20] = (y - center.y) / 5;
      inputs[at + 21] = outlook.fromCenter(dest) / 25;
      inputs[at + 22] = close / 9;
      inputs[at + 23] = angle / Math.PI;
      inputs[at + 24] = friendly / 3;
      inputs[at + 25] = this.heat(team, dest);
      inputs[at + 26] = this.blast(team, dest);
      inputs[at + 27] = map.open[dest] * 4;
      inputs[at + 28] = +(map.building[dest] > 0);
      inputs[at + 29] = crowd / 3;
      inputs[at + 30] = +(fire === HOLD);
      inputs[at + 31] = +(fire === AIMED);
      inputs[at + 32] = +(fire === SPRAY);
    }
    this.count = kept;

    let seers = 0,
      nearest = 12;
    for (const mate of mates) {
      seers += +mate.seeing;
      nearest = Math.min(nearest, map.travel(mate.place, place));
    }
    context[0] = me.health;
    context[1] = me.grenades / 2;
    context[2] = me.bandages / 2;
    context[3] = +me.crouched;
    context[4] = +me.moving;
    context[5] = +me.climbing;
    context[6] = +(me.seeing > 0);
    context[7] = me.seeing / 3;
    context[8] = me.suppression;
    context[9] = Math.exp(-me.hurtAge / 3);
    context[10] = Math.min(2, risk[0][place]) * 2;
    context[11] = Math.min(2, risk[1][place]) * 2;
    context[12] = Math.exp(-outlook.contactAge / 4);
    context[13] = Math.min(1.5, outlook.contactAge / 30);
    context[14] = outlook.spread / 15;
    context[15] = (center.y - here) / 5;
    context[16] = outlook.fromCenter(place) / 30;
    context[17] = here / 7;
    context[18] = +(map.building[place] > 0);
    context[19] = mates.length / 3;
    context[20] = team.size / 4;
    context[21] = seers / 3;
    context[22] = nearest / 12;
    context[23] = (team.size - 1 - mates.length) / 3;
    context[24] = team.foes / 4;
    context[25] = team.elapsed;
    context[26] = this.blast(team, place);
    context[27] = me.ammo;
    context[28] = +me.reloading;
    context[29] = me.care;
    context[30] = me.haste;
  }

  /** Work out the covered way to one place. */
  plan(place: number, dest: number, { risk }: Outlook): void {
    this.goals[0] = dest;
    this.routes.solve(place, risk[0], this.goals, 1);
  }
  /** The way `order` takes from `place`, the next place last; covered ones as of `describe`. */
  way(place: number, order: Order, dest: number, out: number[]): boolean {
    return order === RUN ? this.map.route(place, dest, out) : this.routes.path(place, dest, out);
  }

  /** Which likely places a teammate already covers, and the bearing each one comes from. */
  private watch({ outlook, mates }: Team): void {
    const { map } = this;
    for (const likely of [outlook.now, outlook.soon])
      for (let k = 0; k < likely.count; k++) {
        likely.watched[k] = 0;
        for (const { stance, dest } of mates)
          if (map.threat(stance, 0, dest, likely.place[k]) > 0.05) {
            likely.watched[k] = 1;
            break;
          }
      }
    for (let m = 0; m < mates.length; m++) this.bearings[m] = this.bearing(outlook, mates[m].dest);
  }
  private bearing({ center }: Outlook, p: number): number {
    const { pos } = this.map;
    return Math.atan2(pos[p * 3] - center.x, pos[p * 3 + 2] - center.z);
  }
  /** How recently teammates died around p. */
  private heat({ deaths, clock }: Team, p: number): number {
    let sum = 0;
    for (const { place, t } of deaths)
      if (this.map.distance(place, p) < 4) sum += Math.exp((t - clock) / 30);
    return sum;
  }
  /** Danger from live grenades at p. */
  private blast({ grenades }: Team, p: number): number {
    const { map } = this;
    let sum = 0;
    for (const { place, left } of grenades) if (endangers(map, place, p)) sum += 1 - 0.15 * left;
    return sum;
  }
}
