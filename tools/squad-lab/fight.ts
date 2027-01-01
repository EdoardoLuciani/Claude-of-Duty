/**
 * A simplified firefight on the game's own map: up to six soldiers against one player. Soldiers
 * believe, weigh and decide with the game's code (src/ai/squad-*.ts) and shoot by its numbers
 * (src/ai/tuning.ts); the player's health, armour and aim follow recorded games. Nobody knows more
 * than they have seen or heard.
 */
import { Belief, Outlook, TRACK } from '../../src/ai/squad-belief.ts';
import type { SquadMap, Stance } from '../../src/ai/squad-map.ts';
import {
  BLAST,
  BURST,
  CONTINUE,
  type Fighter,
  GRENADE,
  HOLD,
  type Mate,
  MOVES,
  type Options,
  type Order,
  QUIET,
  RUN,
  SPRAY,
  STAY,
  STRIKE,
  type Team,
  WAYS,
} from '../../src/ai/squad-options.ts';
import { COMBAT, FIRE_STYLES, WAVE_SPAWN } from '../../src/ai/tuning.ts';
import { GRENADE_DAMAGE, GRENADE_FUSE, GRENADE_RADIUS } from '../../src/core/grenades.ts';
import type { Rng } from '../../src/core/rng.ts';

/** Seconds in a tick. */
export const DT = 0.25;
/** The two sides, each with its own network. */
export const SQUAD = 0;
export const PLAYER = 1;
/** Numbers only the outcome estimate used in training may read. */
export const TRUTH = 14;
/** Ways the squad's first 30 seconds can look, by `Fight.approach`. */
export const APPROACHES = 24;
const TIME_LIMIT = 120;
/** Most soldiers in one fight. */
export const CROWD = 6;
const TAU = Math.PI * 2;
/** Metres per second of a soldier at a run, which the map's travel times assume. */
const RUNNING = 4.4;
/** Seconds before a grenade leaves a soldier's hand. */
const WINDUP = 0.5;
/** The player cooks grenades: this much fuse is left when one lands. */
const COOKED = [0.5, 2] as const;
/** Seconds of flight, radius and damage at the centre of the player's missile (src/radio). */
const MISSILE = { flight: 3, radius: 20, damage: 500 };
/** Footsteps carry this far, metres. */
const HEAR_STEPS = 24;
/** Seconds before a soldier who comes under fire thinks again. */
const REACTION = 0.2;
const RELOAD = 2.6;

interface Gun {
  /** Seconds between shots. */
  wait: number;
  pellets: number;
  /** What one hit does, headshots included. */
  damage: number;
  /** Share of shots on target up close. */
  steady: number;
  /** Aim error, radians. */
  spread: number;
}
const gun = (
  wait: number,
  pellets: number,
  damage: number,
  steady: number,
  spread: number
): Gun => ({ wait, pellets, damage, steady, spread });
const RIFLE = gun(
  2 / (COMBAT.fireRate + COMBAT.fireRateIrregular),
  1,
  COMBAT.damage,
  1,
  COMBAT.spread
);
/** The player's guns. Pace and damage are as recorded in games; `steady` and `spread` give each
 *  the recorded damage per second at each distance, next to the others. */
const GUNS = [
  gun(0.36, 1, 48, 0.8, 0.011), // pistol
  gun(0.64, 8, 16, 0.85, 0.021), // shotgun
  gun(0.09, 1, 33, 0.47, 0.011), // submachine gun
  gun(0.2, 1, 75, 0.6, 0.009), // rifle
  gun(0.09, 1, 42, 0.5, 0.01), // carbine
  gun(0.1, 1, 90, 0.27, 0.011), // machine gun
  gun(1.9, 1, 138, 0.95, 0.004), // sniper rifle
] as const;

function turn(from: number, to: number): number {
  const d = (to - from + Math.PI) % TAU;
  return (d < 0 ? d + TAU : d) - Math.PI;
}
/** Chance that a normal error of width `s` stays within `half`. */
function within(half: number, s: number): number {
  const x = half / (s * Math.SQRT2),
    t = 1 / (1 + 0.47047 * x);
  return 1 - t * (0.34802 + t * (-0.09588 + t * 0.74786)) * Math.exp(-x * x);
}

/** The map, and where fights on it start. */
export class Arena {
  /** Places at street level. */
  readonly ground: number[] = [];
  /** Floors and roofs the player may hold. */
  readonly floors: { name: string; places: number[] }[] = [];
  /** Whether a missile can reach each place. */
  readonly sky: Uint8Array;

  constructor(
    readonly map: SquadMap,
    buildings: readonly string[]
  ) {
    const { n, pos, first, to, building } = map;
    this.sky = new Uint8Array(n).fill(1);
    for (let p = 0; p < n; p++) {
      if (pos[p * 3 + 1] < 1) this.ground.push(p);
      for (let q = 0; q < n && this.sky[p]; q++)
        if (
          pos[q * 3 + 1] > pos[p * 3 + 1] + 2 &&
          (pos[q * 3] - pos[p * 3]) ** 2 + (pos[q * 3 + 2] - pos[p * 3 + 2]) ** 2 < 1.3 ** 2
        )
          this.sky[p] = 0;
    }
    const grouped = new Uint8Array(n);
    for (let start = 0; start < n; start++) {
      const height = pos[start * 3 + 1];
      if (grouped[start] || !building[start] || height < 2.8) continue;
      const places = [start];
      grouped[start] = 1;
      for (const p of places)
        for (let e = first[p]; e < first[p + 1]; e++) {
          const q = to[e];
          if (grouped[q] || building[q] !== building[start]) continue;
          if (Math.abs(pos[q * 3 + 1] - height) >= 0.8) continue;
          grouped[q] = 1;
          places.push(q);
        }
      if (places.length >= 12)
        this.floors.push({
          name: `${buildings[building[start] - 1]}@${height.toFixed(0)}m`,
          places,
        });
    }
  }

  bearing(p: number, q: number): number {
    const { pos } = this.map;
    return Math.atan2(pos[q * 3] - pos[p * 3], pos[q * 3 + 2] - pos[p * 3 + 2]);
  }
}

/** One body in the fight. */
export class Unit implements Mate {
  /** Walking between places: seconds left and in all. */
  from: number;
  to: number;
  left = 0;
  total = 0;
  climbing = false;
  /** Places still ahead, the next one last. */
  path: number[] = [];
  order: Order = STAY;
  stance: Stance = 0;
  hp: number;
  grenades = 1;
  strikes = 0;
  bandages = 0;
  healing = 0;
  /** Per enemy: how far recognition has got, and whether it is in view now. */
  readonly aware = new Float64Array(CROWD);
  readonly sees = new Uint8Array(CROWD);
  seeing = false;
  /** Where the enemy was last in view, and how long ago. */
  lastPlace: number;
  lastAge = 99;
  suppressed = 0;
  /** 1 when running, falling to 0 as a stopped body settles. */
  unsteady = 0;
  hurtAge = 99;
  hurtFrom: number;
  /** Seconds between decisions. */
  thinkEvery = 1;
  /** Share of a soldier's pace. */
  speed = 1;
  fire = BURST;
  ammo: number = COMBAT.magSize;
  /** Rounds left in this burst; seconds until the next round, burst and full magazine. */
  burst = 0;
  cool = 0;
  reload = 0;
  /** Recoil built up by recent rounds. */
  kick = 0;
  shots = 0;
  climbs = 0;
  /** Seconds spent waiting for someone to clear the way. */
  blocked = 0;
  /** What the last tick was worth to it. */
  reward = 0;

  constructor(
    readonly side: typeof SQUAD | typeof PLAYER,
    at: number,
    public yaw: number,
    readonly full: number,
    readonly gun: Gun,
    public gap: number,
    public decideAt: number,
    /** A soldier's temperament. It changes what they are rewarded for, so different soldiers want
     *  different things and learn to fight differently. */
    readonly care: number,
    readonly haste: number
  ) {
    this.from = this.to = this.lastPlace = this.hurtFrom = at;
    this.hp = full;
  }

  get alive(): boolean {
    return this.hp > 0;
  }
  get moving(): boolean {
    return this.left > 0;
  }
  /** The place this body counts as being at. */
  get place(): number {
    return this.left > this.total * 0.5 ? this.from : this.to;
  }
  get dest(): number {
    return this.path.length ? this.path[0] : this.to;
  }
  get posture(): Stance {
    if (this.climbing) return 0;
    return this.moving ? (this.order === QUIET ? 1 : 0) : this.stance;
  }
  /** Pouring fire on the place where the player was just seen. */
  get covering(): boolean {
    return this.side === SQUAD && this.fire === SPRAY && this.lastAge < COMBAT.suppressFireAge;
  }
  get firing(): boolean {
    return this.fire !== HOLD && this.reload <= 0 && (this.seeing || this.covering);
  }

  /** Hit (age 0) or narrowly missed (age 1): a soldier who was not under fire thinks again. */
  alarm(from: number, age: number, now: number): void {
    if (this.side === SQUAD && this.hurtAge > 1.5) this.hurry(now + REACTION);
    this.hurtFrom = from;
    this.hurtAge = Math.min(this.hurtAge, age);
  }
  hurry(at: number): void {
    this.decideAt = Math.min(this.decideAt, at);
  }
  rest(dt: number): void {
    this.cool -= dt;
    this.gap -= dt;
    this.reload -= dt;
    this.kick *= Math.exp(-dt / COMBAT.kickTime);
  }
  /** One tick on a soldier's trigger: adds the recoil each round is fired with. */
  shoot(rng: Rng, kicks: number[]): void {
    const style = FIRE_STYLES[this.fire];
    for (let left = DT; style && left > 1e-4;) {
      const wait = Math.max(this.reload, this.cool, this.burst === 0 ? this.gap : 0);
      if (wait > 1e-4) {
        this.rest(Math.min(wait, left));
        left -= wait;
      } else if (this.ammo === 0) {
        this.ammo = COMBAT.magSize;
        this.reload = RELOAD;
      } else {
        if (this.burst === 0) {
          this.burst = rng.int(style.burstMin, style.burstMax);
          this.gap =
            rng.range(style.burstGapMin, style.burstGapMax) +
            COMBAT.burstGapSuppress * this.suppressed;
        }
        kicks.push(this.kick);
        this.kick++;
        this.burst--;
        this.ammo--;
        this.cool = this.gun.wait;
      }
    }
  }
}

/** What one side believes and shares. */
export class Side implements Team {
  readonly outlook: Outlook;
  /** Where each enemy may be. */
  readonly beliefs: Belief[];
  readonly mates: Unit[] = [];
  readonly deaths: { place: number; t: number }[] = [];
  clock = 0;
  elapsed = 0;

  constructor(
    readonly units: readonly Unit[],
    readonly enemies: readonly Unit[],
    readonly grenades: Blast[],
    map: SquadMap
  ) {
    this.outlook = new Outlook(map);
    this.beliefs = enemies.map((): Belief => new Belief(map));
  }
  get size(): number {
    return this.units.length;
  }
  get foes(): number {
    let living = 0;
    for (const e of this.enemies) if (e.alive) living++;
    return living;
  }
}

interface Blast {
  place: number;
  left: number;
}

/** Where the player and the squad begin. */
export interface Start {
  player: number;
  squad: number;
}
export interface Setup {
  soldiers: number;
  /** Keep the player on one of `Arena.floors`. */
  floor?: number | undefined;
  /** Without it each soldier starts alone and out of sight, as waves do. */
  start?: Start;
  /** Aim error relative to the recorded player's: above 1 is a worse shot. */
  handicap: number;
}

export class Fight {
  readonly units: Unit[] = [];
  readonly player: Unit;
  readonly soldiers: readonly Unit[];
  readonly sides: readonly [Side, Side];
  readonly grenades: Blast[] = [];
  /** Seconds left of the player's missile, and its target; nobody sees it coming. */
  missile: Blast | null = null;
  /** Where something went off in the last tick. */
  readonly blasts: number[] = [];
  t = 0;
  over = false;
  /** For the outcome estimate, filled by `think`. */
  readonly truth = new Float32Array(TRUTH);
  private ticks = 0;
  private readonly floor: readonly number[] | null;
  private readonly sum: Float64Array;
  private readonly inside = new Uint8Array(CROWD);
  private readonly above = new Uint8Array(CROWD);
  private around = false;
  private grenaded = false;

  constructor(
    readonly arena: Arena,
    readonly options: Options,
    readonly rng: Rng,
    { soldiers, floor, start, handicap }: Setup
  ) {
    const { map, ground } = arena;
    this.sum = new Float64Array(map.n);
    this.floor = floor === undefined ? null : arena.floors[floor].places;
    const home = start?.player ?? (this.floor ? rng.pick(this.floor)! : rng.int(0, map.n - 1));
    const hidden = ground.filter((p): boolean => {
      const d = map.distance(p, home);
      return map.seen(0, 0, home, p) === 0 && d >= WAVE_SPAWN.near && d < WAVE_SPAWN.far;
    });
    const spawns = hidden.length ? hidden : ground;
    for (let i = 0; i < soldiers; i++) {
      const at = start ? map.beside(start.squad, rng) : rng.pick(spawns)!;
      this.units.push(
        new Unit(
          SQUAD,
          at,
          arena.bearing(at, home),
          100,
          RIFLE,
          rng.range(COMBAT.firstBurstMin, COMBAT.firstBurstMax),
          rng.float(),
          rng.range(-1, 1),
          rng.range(-1, 1)
        )
      );
    }
    this.soldiers = this.units.slice();
    // Nothing the soldiers can tell, such as their number, gives the player's gun away. Plates
    // take a quarter off a hit and then absorb 50 each.
    const armed = rng.pick(GUNS);
    this.player = new Unit(
      PLAYER,
      home,
      rng.range(-Math.PI, Math.PI),
      100 + (rng.int(0, 3) * 50) / 0.75,
      { ...armed, spread: armed.spread * handicap },
      0,
      0,
      0,
      0
    );
    this.player.grenades = rng.int(1, 3);
    this.player.strikes = rng.int(0, 2);
    this.player.bandages = 2;
    this.player.thinkEvery = 0.5;
    this.player.speed = 1.2;
    this.units.push(this.player);
    this.sides = [
      new Side(this.soldiers, [this.player], this.grenades, map),
      new Side([this.player], this.soldiers, this.grenades, map),
    ];
    // A gunshot started this: both sides know roughly where the other is.
    this.hear(this.player, 6);
    for (const s of this.soldiers) this.hear(s, 9);
    this.refresh();
  }

  get living(): number {
    let living = 0;
    for (const s of this.soldiers) if (s.alive) living++;
    return living;
  }
  /** What the squad's first 30 seconds looked like, for judging variety. */
  get approach(): number {
    let entered = 0,
      high = 0;
    for (let i = 0; i < CROWD; i++) {
      entered += this.inside[i];
      if (this.above[i] * DT >= 3) high = 1;
    }
    return Math.min(2, entered) * 8 + high * 4 + +this.grenaded * 2 + +this.around;
  }

  /** One tick of the world. Decisions are made by the caller between ticks. */
  step(): void {
    const { units, soldiers, player } = this;
    this.t += DT;
    this.ticks++;
    this.blasts.length = 0;
    this.travel();
    for (const u of units) {
      const pace = !u.moving ? 0 : u.order === QUIET ? 0.6 : 1;
      u.unsteady = Math.max(u.unsteady - DT / COMBAT.settleTime, pace);
    }
    this.look();
    this.shoot();
    this.explode();
    for (const u of units) {
      u.hurtAge += DT;
      u.suppressed = Math.max(0, u.suppressed - COMBAT.suppressDecay * DT);
      if (u.bandages && u.alive && u.hp < 60 && u.hurtAge > 3 && !u.seeing) {
        u.healing += DT;
        if (u.healing < 4) continue;
        u.bandages--;
        u.hp = Math.min(100, u.hp + 60);
      }
      u.healing = 0;
    }
    if (this.ticks % (TRACK / DT) === 0) {
      this.track();
      this.refresh();
    }
    if (this.t <= 30) this.noteApproach();
    const dead = !player.alive,
      late = this.t >= TIME_LIMIT;
    // Waiting forever loses: they have to finish the job.
    for (const s of soldiers) s.reward += (dead ? 1 : late ? -0.8 : 0) - 0.006 * (1 + s.haste) * DT;
    player.reward -= dead ? 1 : late ? 0.3 : 0;
    this.over = dead || late || this.living === 0;
  }

  private noteApproach(): void {
    const { soldiers, arena, player } = this,
      { building, pos } = arena.map,
      home = player.place;
    let x = 0,
      z = 0;
    for (const [i, s] of soldiers.entries()) {
      if (!s.alive) continue;
      const p = s.place,
        height = pos[p * 3 + 1];
      if (building[p] !== building[home]) this.above[i] += +(height > 2.8);
      else if (Math.abs(height - pos[home * 3 + 1]) < 1.5) this.inside[i] = 1;
      const b = arena.bearing(home, p);
      x += Math.sin(b);
      z += Math.cos(b);
    }
    const { living } = this;
    this.around ||= living > 1 && Math.hypot(x, z) / living < 0.5;
  }

  private travel(): void {
    const { units, rng } = this,
      { map } = this.arena;
    for (const u of units) {
      if (!u.alive) continue;
      for (let budget = DT; budget > 0;) {
        if (!u.moving) {
          u.from = u.to;
          u.total = 0;
          u.climbing = false;
          if (!u.path.length) break;
          const next = u.path[u.path.length - 1],
            edge = map.edge(u.from, next),
            ladder = map.ladder[edge] === 1;
          if (this.taken(u, next, ladder)) {
            u.blocked += budget;
            break;
          }
          u.blocked = 0;
          u.path.pop();
          const pace = ladder
            ? 1
            : u.order === QUIET
              ? 0.5
              : u.side === SQUAD && u.firing
                ? COMBAT.firingSpeed / RUNNING
                : u.speed;
          u.to = next;
          u.left = u.total = map.time[edge] / pace;
          u.climbing = ladder;
          u.climbs += +ladder;
        }
        const used = Math.min(budget, u.left);
        u.left -= used;
        budget -= used;
      }
      if (u.moving && u.order !== QUIET && rng.float() < 0.4) this.overhear(u, HEAR_STEPS, 1, 0.12);
    }
  }
  /** One body per place and one climber per ladder. Bodies squeeze past after a second. */
  private taken(u: Unit, next: number, ladder: boolean): boolean {
    for (const o of this.units) {
      if (o === u || !o.alive) continue;
      if (!ladder) {
        if (o.to === next && u.blocked < 1) return true;
      } else if (o.climbing && (o.from === next ? o.to === u.from : o.to === next)) return true;
    }
    return false;
  }

  private look(): void {
    const { arena, units } = this,
      { map } = arena;
    for (const u of units) {
      u.seeing &&= u.alive;
      if (!u.alive) {
        u.sees.fill(0);
        continue;
      }
      const yaw = this.gaze(u),
        { place, posture } = u,
        cone = u.seeing || u.hurtAge < 3 ? 0.42 : 0.62,
        { enemies } = this.sides[u.side],
        unseen = u.lastAge;
      u.yaw = yaw;
      u.seeing = false;
      u.lastAge += DT;
      for (let k = 0; k < enemies.length; k++) {
        const foe = enemies[k];
        u.sees[k] = 0;
        if (!foe.alive) {
          u.aware[k] = 0;
          continue;
        }
        const at = foe.place,
          shown = map.seen(posture, foe.posture, place, at),
          away = map.distance(place, at);
        if (
          shown > 0 &&
          (away < COMBAT.closeAcquire || Math.cos(turn(yaw, arena.bearing(place, at))) > cone)
        ) {
          const quick =
              (u.side === SQUAD ? 0.44 : 0.16) +
              away * COMBAT.acquirePerM +
              (u.hurtAge < 6 ? 0 : 0.2),
            still = foe.moving ? 1 : 1.5;
          u.aware[k] = Math.min(1, u.aware[k] + (DT * Math.max(shown, 0.34)) / (quick * still));
          if (u.aware[k] < 1) continue;
          u.sees[k] = 1;
          u.seeing = true;
          u.lastPlace = at;
          u.lastAge = 0;
        } else u.aware[k] = Math.max(0, u.aware[k] - DT * COMBAT.acquireDecay);
      }
      // Spotting the player is a reason to think again, and the aim takes a moment to settle.
      if (u.side === SQUAD && u.seeing && unseen > COMBAT.resight) {
        u.unsteady = Math.max(u.unsteady, COMBAT.firstSight);
        u.hurry(this.t + REACTION);
      }
    }
  }
  /** The closest enemy in view. */
  private closest(u: Unit): Unit | null {
    if (!u.seeing) return null;
    const { enemies } = this.sides[u.side];
    let best: Unit | null = null,
      least = Infinity;
    for (let k = 0; k < enemies.length; k++) {
      if (!u.sees[k]) continue;
      const d = this.arena.map.distance(u.place, enemies[k].place);
      if (d < least) {
        least = d;
        best = enemies[k];
      }
    }
    return best;
  }
  /** Where a unit turns its head: a visible enemy, incoming fire, or the likeliest direction. */
  private gaze(u: Unit): number {
    const { arena } = this,
      foe = this.closest(u),
      { place } = u;
    let want: number;
    if (foe) want = arena.bearing(place, foe.place);
    else if (u.covering) want = arena.bearing(place, u.lastPlace);
    else if (u.hurtAge < 1.5) want = arena.bearing(place, u.hurtFrom);
    else if (u.moving && u.order === RUN) want = arena.bearing(u.from, u.to);
    else want = this.likeliest(u);
    return u.yaw + Math.max(-TAU * DT, Math.min(TAU * DT, turn(u.yaw, want)));
  }
  private likeliest(u: Unit): number {
    const { arena } = this,
      { map } = arena,
      { now } = this.sides[u.side].outlook,
      { place, posture } = u;
    if (!now.count) return u.yaw;
    sectors.fill(0);
    let best = 0;
    for (let k = 0; k < now.count; k++) {
      const seen = map.seen(posture, 0, place, now.place[k]);
      if (seen === 0) continue;
      const b = arena.bearing(place, now.place[k]) / TAU,
        s = Math.floor((b < 0 ? b + 1 : b) * sectors.length) % sectors.length;
      sectors[s] += now.weight[k] * seen;
      if (sectors[s] > sectors[best]) best = s;
    }
    if (sectors[best] > 0.01) return ((best + 0.5) / sectors.length) * TAU;
    // Nothing in view: face the way they would come.
    return now.best === place ? u.yaw : arena.bearing(place, map.to[map.step(place, now.best)]);
  }

  private shoot(): void {
    const { map } = this.arena,
      { units, rng } = this;
    hits.length = 0;
    for (const u of units) {
      const foe = this.closest(u) ?? (u.covering ? this.player : null),
        there = u.seeing ? foe?.place : u.lastPlace;
      if (!foe || there === undefined || !this.mayFire(u, there)) {
        u.rest(DT);
        continue;
      }
      kicks.length = 0;
      if (u.side === PLAYER) {
        u.cool = Math.max(0, u.cool);
        for (; u.cool < DT; u.cool += u.gun.wait)
          for (let k = 0; k < u.gun.pellets; k++) kicks.push(0);
        u.cool -= DT;
      } else u.shoot(rng, kicks);
      if (!kicks.length) continue;
      u.shots += kicks.length;
      const away = Math.max(1, map.distance(u.place, there)),
        shown = u.seeing ? map.seen(u.posture, foe.posture, u.place, foe.place) : 0,
        tall = (foe.posture === 0 ? 0.85 : 0.5) * shown,
        spread = u.gun.spread * (foe.moving ? 1.35 : 1) * away;
      let landed = 0;
      for (const kick of shown > 0 ? kicks : []) {
        const wide =
          spread *
          (u.side === PLAYER
            ? (1 + 0.3 * u.suppressed) * (1 + 1.6 * u.unsteady)
            : COMBAT.settledSpread +
              COMBAT.kickSpread * kick * kick +
              COMBAT.suppressSpread * u.suppressed +
              COMBAT.moveSpread * u.unsteady);
        if (rng.float() < u.gun.steady * within(0.23, wide) * within(tall, COMBAT.spreadY * wide))
          landed++;
      }
      // Fire on an empty spot bothers nobody.
      const close = map.distance(foe.place, there) < 3;
      hits.push({ u, foe, rounds: close ? kicks.length : 0, damage: landed * u.gun.damage });
    }
    for (const { u, foe, rounds, damage } of hits) {
      if (rounds) {
        // A miss does not spoil a soldier's aim, but it does make them think again.
        const rattled = u.side === SQUAD ? 0.05 * rounds : damage ? 0.35 : 0;
        foe.suppressed = Math.min(COMBAT.suppressMax, foe.suppressed + rattled);
        foe.alarm(u.place, damage ? 0 : 1, this.t);
      }
      this.overhear(u, Infinity, 1, 0.06);
      this.wound(foe, damage);
    }
  }
  /** Whether a unit may shoot at a place: nobody shoots through a teammate. */
  private mayFire(u: Unit, there: number): boolean {
    const { arena, units } = this,
      { map } = arena,
      { pos } = map;
    if (!u.alive || u.climbing || u.fire === HOLD) return false;
    if (Math.abs(turn(u.yaw, arena.bearing(u.place, there))) > 0.5) return false;
    const a = u.place * 3,
      b = there * 3,
      away = Math.max(1, map.distance(u.place, there)),
      x = (pos[b] - pos[a]) / away,
      y = (pos[b + 1] - pos[a + 1]) / away,
      z = (pos[b + 2] - pos[a + 2]) / away;
    for (const o of units) {
      if (o === u || o.side !== u.side || !o.alive) continue;
      const p = o.place * 3,
        dx = pos[p] - pos[a],
        dy = pos[p + 1] - pos[a + 1],
        dz = pos[p + 2] - pos[a + 2],
        along = dx * x + dy * y + dz * z;
      if (along <= 0.3 || along >= away) continue;
      if ((dx - x * along) ** 2 + (dy - y * along) ** 2 + (dz - z * along) ** 2 < 0.5 ** 2)
        return false;
    }
    return true;
  }

  private wound(u: Unit, damage: number): void {
    if (damage <= 0 || !u.alive) return;
    const { player, soldiers } = this,
      dealt = Math.min(damage, u.hp),
      share = dealt / u.full;
    u.hp -= dealt;
    // They win and lose together: every hit and every loss counts for all of them.
    if (u === player) {
      for (const s of soldiers) s.reward += 0.5 * share;
      player.reward -= 0.3 * share;
      return;
    }
    player.reward += (0.45 * share) / soldiers.length;
    for (const s of soldiers) s.reward -= 0.05 * share;
    if (u.alive) return;
    this.sides[SQUAD].deaths.push({ place: u.place, t: this.t });
    for (const s of soldiers) s.reward -= 0.15 * 3 ** s.care;
    player.reward += 0.9 / soldiers.length;
  }

  private explode(): void {
    const { grenades } = this;
    for (const g of grenades) g.left -= DT;
    for (let i = grenades.length - 1; i >= 0; i--) {
      if (grenades[i].left > 0) continue;
      const [{ place }] = grenades.splice(i, 1);
      this.detonate(place, GRENADE_RADIUS, GRENADE_DAMAGE);
    }
    if (!this.missile || (this.missile.left -= DT) > 0) return;
    this.detonate(this.missile.place, MISSILE.radius, MISSILE.damage);
    this.missile = null;
  }
  private detonate(at: number, radius: number, damage: number): void {
    const { map } = this.arena;
    this.blasts.push(at);
    for (const u of this.units) {
      const { place } = u,
        left = 1 - map.distance(place, at) / radius;
      // A blast reaches round a corner, weaker.
      const open = map.seen(1, u.posture, at, place) > 0 ? 1 : map.travel(at, place) < 1 ? 0.65 : 0;
      if (left <= 0 || open === 0) continue;
      u.alarm(at, 0, this.t);
      u.suppressed = Math.min(COMBAT.suppressMax, u.suppressed + 1.4 * left * open);
      this.wound(u, damage * left ** (u.side === PLAYER ? 1.6 : 2) * open);
    }
  }

  /** The other side learns roughly where `u` is, if anyone there can hear it. */
  private overhear(u: Unit, limit: number, doubt: number, perMetre: number): void {
    const { map } = this.arena;
    let close = Infinity;
    for (const e of this.sides[1 - u.side].units)
      if (e.alive) close = Math.min(close, map.distance(e.place, u.place));
    if (close < limit) this.hear(u, doubt + perMetre * close);
  }
  private hear(u: Unit, doubt: number): void {
    const { rng } = this,
      { pos } = this.arena.map,
      ears = this.sides[1 - u.side],
      belief = ears.beliefs[ears.enemies.indexOf(u)],
      at = u.place * 3;
    belief.hear(
      pos[at] + rng.gauss() * doubt * 0.6,
      pos[at + 1] + rng.gauss() * 0.8,
      pos[at + 2] + rng.gauss() * doubt * 0.6,
      doubt
    );
    belief.settle();
  }

  /** Move the beliefs on. */
  private track(): void {
    for (const { beliefs, units, enemies, outlook } of this.sides) {
      outlook.contactAge += TRACK;
      for (let k = 0; k < enemies.length; k++) {
        if (!enemies[k].alive) continue;
        if (units.some((u): boolean => u.sees[k] === 1)) {
          beliefs[k].spot(enemies[k].place);
          outlook.contactAge = 0;
          continue;
        }
        beliefs[k].move();
        for (const u of units) if (u.alive) beliefs[k].rule(u.place, u.yaw, u.posture);
        beliefs[k].settle();
      }
    }
  }
  private refresh(): void {
    const { sum, rng } = this;
    for (const side of this.sides) {
      sum.fill(0);
      side.beliefs.forEach(({ chance }, k): void => {
        if (side.enemies[k].alive) for (let p = 0; p < sum.length; p++) sum[p] += chance[p];
      });
      side.outlook.refresh(sum, rng, side === this.sides[SQUAD]);
    }
  }

  /** Describe what `u` can do in `options`, and the truth about the fight in `truth`. */
  think(u: Unit): void {
    const { options, rng } = this,
      side = this.sides[u.side];
    side.clock = this.t;
    side.elapsed = this.t / TIME_LIMIT;
    side.mates.length = 0;
    for (const m of side.units) if (m !== u && m.alive) side.mates.push(m);
    let seeing = 0;
    for (const s of u.sees) seeing += s;
    const player = u.side === PLAYER;
    me.place = u.to;
    me.order = u.order;
    me.stance = u.stance;
    me.fire = u.fire;
    me.path = u.path;
    me.health = u.hp / u.full;
    me.grenades = u.grenades;
    me.canThrow = u.grenades > 0 && !u.climbing;
    me.bandages = u.bandages;
    me.crouched = u.posture === 1;
    me.moving = u.moving;
    me.climbing = u.climbing;
    me.seeing = seeing;
    me.suppression = u.suppressed;
    me.hurtAge = u.hurtAge;
    me.ammo = u.ammo / COMBAT.magSize;
    me.reloading = u.reload > 0;
    // The player's network gets their missiles and aim where a soldier's gets a temperament.
    me.care = player ? u.strikes / 2 : u.care;
    me.haste = player ? 0.01 / u.gun.spread : u.haste;
    if (player) this.gatherPlayer(me, side);
    else options.gather(me, side, rng);
    options.describe(me, side);
    this.tell(u, side);
  }
  /** The player just shoots, and may have to stay on one floor. */
  private gatherPlayer(me: Fighter, { outlook }: Side): void {
    const { options, rng, floor, arena, player } = this,
      { map, sky } = arena,
      { place } = me,
      likely = outlook.now;
    options.count = 0;
    options.add(STAY, place, 0, BURST);
    options.add(STAY, place, 1, BURST);
    if (me.path.length) options.add(CONTINUE, me.path[0], me.stance, BURST);
    for (let i = 0; i < WAYS; i++) {
      const dest = floor ? rng.pick(floor)! : options.somewhere(i, place, likely, rng),
        order = rng.pick(MOVES);
      if (dest !== place && map.within(place, dest)) options.add(order, dest, rng.int(0, 1), BURST);
    }
    if (player.climbing) return;
    // The player also throws at footsteps: round a corner or down the stairs.
    for (let i = 0; i < 3 && me.canThrow && outlook.contactAge < 12; i++) {
      const dest = likely.pick(rng),
        away = map.distance(place, dest);
      if (away > 4 && away < 27 && this.reaches(place, dest)) options.add(GRENADE, dest, 0, BURST);
    }
    for (let i = 0; i < 4 && player.strikes && !this.missile; i++) {
      const at = likely.pick(rng),
        dest = rng.int(0, 1) ? map.beside(at, rng) : at;
      if (sky[dest] && map.seen(0, 0, place, dest) > 0) options.add(STRIKE, dest, 1, BURST);
    }
  }
  private reaches(from: number, dest: number): boolean {
    const { map } = this.arena;
    for (let e = map.first[dest]; e < map.first[dest + 1]; e++)
      if (map.overlooks(from, map.to[e])) return true;
    return map.overlooks(from, dest);
  }

  /** Only the outcome estimate used in training may read the truth. */
  private tell(u: Unit, side: Side): void {
    const { truth, player, arena } = this,
      { map } = arena,
      { to: here, place } = u;
    let closest: Unit | null = null,
      least = Infinity,
      foes = 0,
      mates = 0;
    for (const e of side.enemies) {
      if (!e.alive) continue;
      foes += e.hp / e.full;
      const away = map.travel(here, e.place);
      if (away >= least) continue;
      least = away;
      closest = e;
    }
    for (const m of side.mates) mates += m.hp / m.full;
    truth.fill(0);
    if (closest) {
      truth[0] = least / 12;
      truth[1] = map.distance(here, closest.place) / 30;
      truth[2] = map.seen(u.posture, closest.posture, place, closest.place);
      truth[3] = map.seen(closest.posture, u.posture, closest.place, place);
      truth[4] = (map.pos[closest.place * 3 + 1] - map.pos[here * 3 + 1]) / 5;
      truth[5] = +closest.seeing;
      truth[6] = closest.suppressed;
    }
    truth[7] = foes / side.enemies.length;
    truth[8] = mates / 3;
    truth[9] = +!!this.floor;
    // Luck of the draw that no soldier may know: how well armed and armoured the player is.
    const { pellets, damage, steady, wait, spread } = player.gun;
    truth[10] = (pellets * damage * steady) / wait / 250;
    truth[11] = 0.01 / spread;
    truth[12] = player.strikes / 2;
    truth[13] = player.full / 250;
  }

  /** Carry out option `i` of the last `think`. */
  act(u: Unit, i: number): void {
    const { options } = this;
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `think` wrote them
    this.order(u, options.order[i] as Order, options.dest[i], options.stance[i], options.fire[i]);
  }
  order(u: Unit, order: Order | typeof STRIKE, dest: number, stance: number, fire = BURST): void {
    const { map } = this.arena,
      { rng, grenades } = this;
    u.fire = fire;
    u.decideAt = this.t + u.thinkEvery;
    if (order === STRIKE) {
      this.missile = { place: dest, left: MISSILE.flight };
      u.strikes--;
      return;
    }
    if (order === CONTINUE) return;
    if (order === GRENADE) {
      const soldier = u.side === SQUAD,
        left = soldier ? WINDUP + GRENADE_FUSE : rng.range(...COOKED) + WINDUP;
      grenades.push({ place: dest, left });
      u.grenades--;
      this.grenaded ||= soldier && this.t <= 30;
      // One landing beside a soldier makes them think again at once.
      for (const s of this.soldiers)
        if (map.distance(s.place, dest) < BLAST && map.seen(1, 0, dest, s.place) > 0)
          s.hurry(this.t + WINDUP + REACTION);
      return;
    }
    u.order = order;
    u.stance = stance ? 1 : 0;
    if (order === STAY) u.path.length = 0;
    else this.options.way(u.to, order, dest, u.path);
  }
}
const sectors = new Float64Array(12);
const kicks: number[] = [];
const hits: { u: Unit; foe: Unit; rounds: number; damage: number }[] = [];
const me: Fighter = {
  place: 0,
  order: STAY,
  stance: 0,
  fire: BURST,
  path: [],
  health: 1,
  grenades: 0,
  canThrow: false,
  bandages: 0,
  crouched: false,
  moving: false,
  climbing: false,
  seeing: 0,
  suppression: 0,
  hurtAge: 0,
  ammo: 1,
  reloading: false,
  care: 0,
  haste: 0,
};
