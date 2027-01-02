/**
 * What a soldier weighs when deciding: a random handful of options, never a named tactic, each
 * described by the numbers the trained network reads. Training (tools/squad-lab) decides with this
 * same code. The order and scale of the numbers are the network's contract: retrain after any
 * change to them.
 */
import { GRENADE_RADIUS } from '../core/grenades.ts';
import { wrapAngle } from '../core/math.ts';
import type { Rng } from '../core/rng.ts';
import { type Likely, type Outlook, SUPPORT } from './squad-belief.ts';
import { RUN_SPEED, type SquadMap, SquadRoutes, type Stance } from './squad-map.ts';
import { CONTEXT, MAX_OPTIONS, OPTION } from './squad-policy.ts';
import { RIFLE, SENSES, SNEAK_PACE } from './tuning.ts';

export const STAY = 0,
  CONTINUE = 1,
  /** The shortest way. */
  DIRECT = 2,
  /** Out of sight where possible. */
  COVERED = 3,
  GRENADE = 4;
export type Order = 0 | 1 | 2 | 3 | 4;
/** The player's missile on a marked spot; only in training. */
export const STRIKE = 5;
/** How many ways to go are weighed at a time. */
export const WAYS = 15;

/** Fights are trained up to this long, seconds; the squad's sense of time stops there. */
export const LONG_FIGHT = 120;
/** Places on the longest route anyone takes. */
const LONGEST = 70;
export const THROW_RANGE = 27;
/** Metres around a target that a grenade and a missile are thrown to hit. */
const REACH = 4.5;
const STRIKE_REACH = 10;

/** Whoever is deciding. */
export interface Fighter {
  /** Place they decide from. */
  place: number;
  order: Order;
  stance: Stance;
  /** The way they face. */
  yaw: number;
  /** Places still ahead, the next one last. */
  path: readonly number[];
  /** Share of full health. */
  health: number;
  grenades: number;
  /** Hands free to throw one. */
  canThrow: boolean;
  bandages: number;
  moving: boolean;
  /** Enemies in view. */
  seeing: number;
  /** How far recent shots and moving throw the aim off, radians. */
  sway: number;
  /** Seconds since being hit. */
  hurtAge: number;
  /** Share of a full magazine. */
  ammo: number;
  reloading: boolean;
  /** The player's own: missiles left, and how well the gun shoots. */
  strikes: number;
  aim: number;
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

export class Options {
  count = 0;
  readonly order = new Uint8Array(MAX_OPTIONS);
  readonly dest = new Uint16Array(MAX_OPTIONS);
  readonly stance = new Uint8Array(MAX_OPTIONS);
  readonly shoot = new Uint8Array(MAX_OPTIONS);
  /** Which way to look. */
  readonly look = new Float64Array(MAX_OPTIONS);
  /** What the network reads, once `describe` has filled them. */
  readonly inputs = new Float32Array(MAX_OPTIONS * OPTION);
  readonly context = new Float32Array(CONTEXT);
  private readonly routes: SquadRoutes;
  private readonly goals = new Int32Array(MAX_OPTIONS);
  private readonly path: number[] = [];
  private readonly bearings = new Float64Array(MAX_OPTIONS);
  /** Directions to each likely place, straight and along the way there: two x and z pairs. */
  private readonly toward = new Float64Array(SUPPORT * 4);

  constructor(private readonly map: SquadMap) {
    this.routes = new SquadRoutes(map);
  }

  add(
    order: Order | typeof STRIKE,
    dest: number,
    stance: number,
    shoot: number,
    look: number
  ): void {
    const i = this.count++;
    this.order[i] = order;
    this.dest[i] = dest;
    this.stance[i] = stance;
    this.shoot[i] = shoot;
    this.look[i] = look;
  }

  /** Gather what this soldier could do. */
  gather(me: Fighter, { now }: Outlook, rng: Pick<Rng, 'int'>): void {
    const { map } = this,
      { place, stance, yaw } = me;
    const glance = (): number => this.glance(me, now, rng);
    this.count = 0;
    for (const posture of [0, 1])
      for (const shoot of [0, 1]) {
        this.add(STAY, place, posture, shoot, yaw);
        this.add(STAY, place, posture, shoot, glance());
      }
    if (me.path.length) {
      this.add(CONTINUE, me.path[0], stance, 1, yaw);
      for (let i = 0; i < 2; i++)
        this.add(CONTINUE, me.path[0], rng.int(0, 1), rng.int(0, 1), glance());
    }
    for (let i = 0; i < WAYS; i++) {
      const dest = this.somewhere(i, place, now, rng);
      if (dest !== place && map.within(place, dest))
        this.add(rng.int(0, 1) ? DIRECT : COVERED, dest, rng.int(0, 1), rng.int(0, 1), glance());
    }
    for (let i = 0; i < 3 && me.canThrow; i++) {
      const dest = now.pick(rng);
      if (map.distance(place, dest) < THROW_RANGE && map.overlooks(place, dest))
        this.add(GRENADE, dest, stance, 0, yaw);
    }
  }

  /** Somewhere to look: the same way, towards where the enemy may be, or where they would come from. */
  glance({ place, yaw }: Fighter, likely: Likely, rng: Pick<Rng, 'int'>): number {
    const { map } = this,
      way = rng.int(0, 2),
      p = likely.pick(rng);
    if (way === 0 || p === place) return yaw;
    return map.bearing(place, way === 1 ? p : map.to[map.step(place, p)]);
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
    for (let k = 0; k < now.count; k++) {
      const p = now.place[k];
      mass += now.weight[k];
      const straight = map.bearing(place, p),
        way = p === place ? me.yaw : map.bearing(place, map.to[map.step(place, p)]);
      this.toward[k * 4] = Math.sin(straight);
      this.toward[k * 4 + 1] = Math.cos(straight);
      this.toward[k * 4 + 2] = Math.sin(way);
      this.toward[k * 4 + 3] = Math.cos(way);
    }
    mass = 1 / Math.max(1, mass);

    let goals = 0;
    for (let i = 0; i < this.count; i++)
      if (this.order[i] === COVERED) this.goals[goals++] = this.dest[i];
    if (goals) this.routes.solve(place, risk[0], this.goals, goals);

    let kept = 0;
    for (let i = 0; i < this.count; i++) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only `add` writes them
      const order = this.order[i] as Order | typeof STRIKE,
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        stance = this.stance[i] as Stance,
        dest = this.dest[i],
        shoot = this.shoot[i],
        look = this.look[i],
        thrown = order >= GRENADE;
      let seconds = thrown ? map.distance(place, dest) / RUN_SPEED : 0,
        danger = 0,
        climbs = 0,
        past = 0;
      if (order !== STAY && order !== GRENADE && order !== STRIKE) {
        const path = order === CONTINUE ? me.path : this.path;
        if (order !== CONTINUE && !this.way(place, order, dest, this.path)) continue;
        if (path.length === 0 || path.length > LONGEST) continue;
        const dangers = risk[stance];
        for (let k = path.length - 1, at = place; k >= 0; at = path[k--]) {
          const p = path[k],
            edge = map.edge(at, p),
            ladder = map.ladder[edge],
            time = map.time[edge] / (stance && !ladder ? SNEAK_PACE : 1);
          seconds += time;
          danger += time * dangers[p];
          climbs += ladder;
          past = Math.max(past, this.heat(team, p));
        }
      }
      this.order[kept] = order;
      this.dest[kept] = dest;
      this.stance[kept] = stance;
      this.shoot[kept] = shoot;
      this.look[kept] = look;

      const { toward } = this,
        reach = order === STRIKE ? STRIKE_REACH : REACH,
        lookX = Math.sin(look),
        lookZ = Math.cos(look);
      let view = 0,
        ahead = 0,
        coming = 0,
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
        if (toward[k * 4] * lookX + toward[k * 4 + 1] * lookZ > SENSES.cone)
          ahead += weight * map.seen(stance, 0, place, p);
        if (toward[k * 4 + 2] * lookX + toward[k * 4 + 3] * lookZ > SENSES.cone) coming += weight;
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
        if (map.distance(mate.place, dest) < GRENADE_RADIUS) friendly++;
      }

      const at = kept++ * OPTION,
        y = map.pos[dest * 3 + 1];
      inputs[at] = +(order === STAY);
      inputs[at + 1] = +(order === CONTINUE);
      inputs[at + 2] = +(order === DIRECT);
      inputs[at + 3] = +(order === COVERED);
      inputs[at + 4] = +thrown;
      inputs[at + 5] = stance;
      inputs[at + 6] = shoot;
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
      inputs[at + 30] = ahead * mass;
      inputs[at + 31] = coming * mass;
      inputs[at + 32] = turn(me.yaw, look) / Math.PI;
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
    context[3] = me.stance;
    context[4] = +me.moving;
    context[5] = +(me.seeing > 0);
    context[6] = me.seeing / 3;
    context[7] = me.sway / RIFLE.moveSway / RUN_SPEED;
    context[8] = Math.exp(-me.hurtAge / 3);
    context[9] = Math.min(2, risk[0][place]) * 2;
    context[10] = Math.min(2, risk[1][place]) * 2;
    context[11] = Math.exp(-outlook.contactAge / 4);
    context[12] = Math.min(1.5, outlook.contactAge / 30);
    context[13] = outlook.spread / 15;
    context[14] = (center.y - here) / 5;
    context[15] = outlook.fromCenter(place) / 30;
    context[16] = here / 7;
    context[17] = +(map.building[place] > 0);
    context[18] = mates.length / 3;
    context[19] = team.size / 4;
    context[20] = seers / 3;
    context[21] = nearest / 12;
    context[22] = (team.size - 1 - mates.length) / 3;
    context[23] = team.foes / 4;
    context[24] = team.elapsed;
    context[25] = this.blast(team, place);
    context[26] = me.ammo;
    context[27] = +me.reloading;
    context[28] = me.strikes / 2;
    context[29] = me.aim;
  }

  /** The way `order` takes from `place`, the next place last; covered ones as of `describe`. */
  way(place: number, order: Order, dest: number, out: number[]): boolean {
    return order === DIRECT ? this.map.route(place, dest, out) : this.routes.path(place, dest, out);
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
    for (const { place, left } of grenades) {
      const close = 1 - map.distance(place, p) / GRENADE_RADIUS;
      if (close > 0 && map.seen(1, 0, place, p) > 0) sum += close * (1 - 0.15 * left);
    }
    return sum;
  }
}
