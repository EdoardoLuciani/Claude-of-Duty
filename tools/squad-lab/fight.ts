/**
 * A simplified firefight on the game's own map: up to six soldiers against one player. Soldiers
 * believe, weigh and decide with the game's code (src/ai/squad-*.ts) and shoot by its numbers
 * (src/ai/tuning.ts); the player's health, armour and aim follow recorded games. Nobody knows more
 * than they have seen or heard.
 */
import {
  type Contact,
  CONTACT_AGE,
  DOUBT,
  EVIDENCE,
  type EvidenceKind,
  replaces,
} from '../../src/ai/evidence.ts';
import { THROW_RELEASE, THROW_TIME } from '../../src/ai/poses.ts';
import {
  BLAST_LOUDNESS,
  inView,
  listen,
  seeing,
  STEP_LOUDNESS,
  watch,
  type Watcher,
} from '../../src/ai/sight.ts';
import { Belief, type Eye, Outlook, TRACK } from '../../src/ai/squad-belief.ts';
import { RUN_SPEED, type SquadMap, type Stance } from '../../src/ai/squad-map.ts';
import { Mind, pace, stride, THINK, turnRate } from '../../src/ai/squad-mind.ts';
import {
  BLAST,
  BURST,
  CONTINUE,
  type Fighter,
  GRENADE,
  HOLD,
  LONG_FIGHT,
  type Mate,
  MOVES,
  type Options,
  type Order,
  QUIET,
  STAY,
  STRIKE,
  type Team,
  WAYS,
} from '../../src/ai/squad-options.ts';
import { Trigger } from '../../src/ai/trigger.ts';
import { COMBAT, SNEAK_PACE, WAVE_SPAWN } from '../../src/ai/tuning.ts';
import { GRENADE_DAMAGE, GRENADE_FUSE, GRENADE_RADIUS } from '../../src/core/grenades.ts';
import { TAU } from '../../src/core/math.ts';
import type { Rng } from '../../src/core/rng.ts';
import { BASE_ATTACHMENTS, buildDef } from '../../src/weapons/attachment-rules.ts';
import type { WeaponId } from '../../src/weapons/defs.ts';

/** Seconds in a tick. */
export const DT = 0.25;
/** The two sides, each with its own network. */
export const SQUAD = 0;
export const PLAYER = 1;
/** Numbers only the outcome estimate used in training may read. */
export const TRUTH = 14;
/** Ways the squad's first 30 seconds can look, by `Fight.approach`. */
export const APPROACHES = 24;
/** Most soldiers in one fight. */
export const CROWD = 6;
/** The player cooks grenades: this much fuse is left when one lands. */
const COOKED = [0.5, 2] as const;
/** Seconds of flight, radius and damage at the centre of the player's missile (src/radio). */
const MISSILE = { flight: 3, radius: 20, damage: 500 };
/** Chance that someone moving is heard in one tick, running and sneaking. */
const STEP = { run: 0.7, sneak: 0.4 };
/** How far the player hears running soldiers, metres. */
const HEAR_STEPS = 24;
/** Share of fights that start with a shot from the player; waves otherwise know nothing. */
const NOISE = 0.35;
/** A soldier's trigger is worked this often, seconds: no faster than a round leaves the gun. */
const BEAT = 0.05;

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
  /** Metres its shots are heard from. */
  report: number;
}
const gun = (
  wait: number,
  pellets: number,
  damage: number,
  steady: number,
  spread: number,
  id: WeaponId
): Gun => ({
  wait,
  pellets,
  damage,
  steady,
  spread,
  report: buildDef(id, BASE_ATTACHMENTS).reportRange,
});
/** The player's guns. Pace and damage are as recorded in games; `steady` and `spread` give each
 *  the recorded damage per second at each distance, next to the others. */
const GUNS = [
  gun(0.36, 1, 48, 0.8, 0.011, 'pistol'),
  gun(0.64, 8, 16, 0.85, 0.021, 'shotgun'),
  gun(0.09, 1, 33, 0.47, 0.011, 'smg'),
  gun(0.2, 1, 75, 0.6, 0.009, 'rifle'),
  gun(0.09, 1, 42, 0.5, 0.01, 'mcx'),
  gun(0.1, 1, 90, 0.27, 0.011, 'lmg'),
  gun(1.9, 1, 138, 0.95, 0.004, 'sniper'),
] as const;
/** The player's pace, against a soldier's at a run. */
const PLAYER_PACE = 1.2;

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
}

/** One body in the fight. */
export class Unit extends Mind implements Mate, Watcher, Contact {
  /** Walking between places: seconds left and in all. */
  from: number;
  to: number;
  left = 0;
  total = 0;
  climbing = false;
  hp: number;
  grenades = 1;
  strikes = 0;
  bandages = 0;
  healing = 0;
  /** What a soldier makes of the player. */
  awareness = 0;
  alertness = 0;
  hasTarget = false;
  targetVisible = false;
  visualAge = Infinity;
  unseen = Infinity;
  lastKnownKind: EvidenceKind | null = null;
  lastKnownAge = Infinity;
  /** How far the player's recognition of each soldier has got. */
  readonly aware = new Float64Array(CROWD);
  /** Which enemies are in view and recognised. */
  readonly sees = new Uint8Array(CROWD);
  seeing = false;
  /** Where the latest contact points, or for the player where they were last hit from. */
  contact: number;
  suppressed = 0;
  /** 1 when the player runs, falling to 0 as they settle. */
  unsteady = 0;
  /** Seconds until the player's next shot. */
  cool = 0;
  /** Seconds until the magazine is changed, and the grenade arm is back. */
  reload = 0;
  throwing = 0;
  shots = 0;
  /** Seconds spent waiting for someone to clear the way. */
  blocked = 0;
  /** What the last tick was worth to it. */
  reward = 0;

  constructor(
    readonly side: typeof SQUAD | typeof PLAYER,
    at: number,
    public yaw: number,
    readonly full: number,
    readonly trigger: Trigger,
    decideAt: number,
    /** A soldier's temperament. It changes what they are rewarded for, so different soldiers want
     *  different things and learn to fight differently. */
    care: number,
    haste: number
  ) {
    super(decideAt, care, haste);
    this.from = this.to = this.contact = at;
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
  get stand(): Stance {
    return this.climbing ? 0 : this.posture(this.moving);
  }
  /** A soldier's metres per second under way. */
  get pace(): number {
    const crouched = this.order === QUIET;
    return pace(stride(this.firing, crouched), crouched, this.suppressed);
  }
  get speed(): number {
    return this.moving ? this.pace : 0;
  }
  get firing(): boolean {
    return this.fires(this) && this.reload <= 0;
  }

  /** One tick on a soldier's trigger: adds the spread each round is fired with. */
  shoot(may: boolean, rng: Rng, spreads: number[]): void {
    const { trigger, speed, style } = this;
    if (style) trigger.style = style;
    for (let t = 0; t < DT - 1e-6; t += BEAT) {
      trigger.pass(BEAT, speed);
      const busy = this.reload > 0 || this.throwing > 0;
      this.reload -= BEAT;
      this.throwing -= BEAT;
      if (busy || !may) continue;
      if (trigger.ammo <= 0) {
        this.reload = trigger.reloadTime;
        trigger.ammo = COMBAT.magSize;
      } else if (trigger.due(this.suppressed, rng)) {
        const { settled, recoil, suppression, movement } = trigger.spread(this.suppressed);
        spreads.push(settled + recoil + suppression + movement);
        trigger.fired(BEAT);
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
  /** What the player carries. */
  readonly gun: Gun;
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
          map.bearing(at, home),
          100,
          new Trigger(i % 3 === 1, rng),
          rng.float() * THINK,
          rng.range(-1, 1),
          rng.range(-1, 1)
        )
      );
    }
    this.soldiers = this.units.slice();
    // Nothing the soldiers can tell, such as their number, gives the player's gun away. Plates
    // take a quarter off a hit and then absorb 50 each.
    const armed = rng.pick(GUNS);
    this.gun = { ...armed, spread: armed.spread * handicap };
    this.player = new Unit(
      PLAYER,
      home,
      rng.range(-Math.PI, Math.PI),
      100 + (rng.int(0, 3) * 50) / 0.75,
      new Trigger(false, rng),
      0,
      0,
      0
    );
    this.player.grenades = rng.int(1, 3);
    this.player.strikes = rng.int(0, 2);
    this.player.bandages = 2;
    this.units.push(this.player);
    this.sides = [
      new Side(this.soldiers, [this.player], this.grenades, map),
      new Side([this.player], this.soldiers, this.grenades, map),
    ];
    // The player expects company; soldiers only know more when a shot gave the player away.
    for (const [k, s] of this.soldiers.entries()) {
      this.giveAway(s, 9);
      this.sides[PLAYER].beliefs[k].update([]);
    }
    if (start || rng.float() < NOISE) {
      this.alert(home, EVIDENCE.GUNFIRE, armed.report);
      this.sides[SQUAD].beliefs[0].update([]);
    }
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
    this.blasts.length = 0;
    this.travel();
    const sneaking = player.order === QUIET ? SNEAK_PACE : 1;
    player.unsteady = Math.max(
      player.unsteady - DT / COMBAT.settleTime,
      player.moving ? sneaking : 0
    );
    this.look();
    this.shoot();
    this.explode();
    for (const u of units) {
      u.hurtAge += DT;
      u.lastKnownAge += DT;
      u.suppressed = Math.max(0, u.suppressed - COMBAT.suppressDecay * DT);
      if (u.bandages && u.alive && u.hp < 60 && u.hurtAge > 3 && !u.seeing) {
        u.healing += DT;
        if (u.healing < 4) continue;
        u.bandages--;
        u.hp = Math.min(100, u.hp + 60);
      }
      u.healing = 0;
    }
    if (this.t % TRACK === 0) {
      this.track();
      this.refresh();
    }
    if (this.t <= 30) this.noteApproach();
    const dead = !player.alive,
      late = this.t >= LONG_FIGHT;
    // Waiting forever loses: they have to finish the job.
    for (const s of soldiers) s.reward += (dead ? 1 : late ? -0.8 : 0) - 0.006 * (1 + s.haste) * DT;
    player.reward -= dead ? 1 : late ? 0.3 : 0;
    this.over = dead || late || this.living === 0;
  }

  private noteApproach(): void {
    const { soldiers, arena, player } = this,
      { map } = arena,
      { building, pos } = map,
      home = player.place;
    let x = 0,
      z = 0;
    for (const [i, s] of soldiers.entries()) {
      if (!s.alive) continue;
      const p = s.place,
        height = pos[p * 3 + 1];
      if (building[p] !== building[home]) this.above[i] += +(height > 2.8);
      else if (Math.abs(height - pos[home * 3 + 1]) < 1.5) this.inside[i] = 1;
      const b = map.bearing(home, p);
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
            : u.side === SQUAD
              ? u.pace / RUN_SPEED
              : u.order === QUIET
                ? SNEAK_PACE
                : PLAYER_PACE;
          u.to = next;
          u.left = u.total = map.time[edge] / pace;
          u.climbing = ladder;
        }
        const used = Math.min(budget, u.left);
        u.left -= used;
        budget -= used;
      }
      const quiet = u.order === QUIET;
      if (!u.moving || rng.float() >= (quiet ? STEP.sneak : STEP.run)) continue;
      if (u.side === PLAYER)
        this.alert(u.place, EVIDENCE.SOUND, quiet ? STEP_LOUDNESS.walk : STEP_LOUDNESS.run);
      else if (!quiet) this.overhear(u, HEAR_STEPS, 1, 0.12);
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
    for (const u of this.units) {
      if (!u.alive) {
        u.seeing = false;
        u.sees.fill(0);
        continue;
      }
      const yaw = this.gaze(u),
        rate = (u.side === SQUAD ? turnRate(u.speed) : TAU) * DT;
      u.yaw += Math.max(-rate, Math.min(rate, turn(u.yaw, yaw)));
      if (u.side === SQUAD) this.spy(u);
      else this.scan(u);
    }
  }
  /** What a soldier sees of the player. */
  private spy(u: Unit): void {
    const { player } = this,
      { map } = this.arena,
      { place } = u,
      at = player.place,
      away = map.distance(place, at),
      visible =
        player.alive &&
        !u.climbing &&
        map.seen(u.stand, player.stand, place, at) > 0 &&
        inView(u, away, Math.cos(turn(u.yaw, map.bearing(place, at))));
    if (visible) this.noteContact(u, EVIDENCE.VISUAL, at);
    if (watch(u, visible ? away : null, DT)) {
      u.trigger.startle();
      u.hurry(this.t);
    }
    u.seeing = seeing(u);
    u.sees[0] = +u.seeing;
  }
  /** What the player sees of the soldiers. */
  private scan(u: Unit): void {
    const { map } = this.arena,
      { place, stand, yaw } = u,
      cone = u.seeing || u.hurtAge < 3 ? 0.42 : 0.62;
    u.seeing = false;
    for (const [k, foe] of this.soldiers.entries()) {
      u.sees[k] = 0;
      if (!foe.alive) {
        u.aware[k] = 0;
        continue;
      }
      const at = foe.place,
        shown = map.seen(stand, foe.stand, place, at),
        away = map.distance(place, at);
      if (
        shown > 0 &&
        (away < COMBAT.closeAcquire || Math.cos(turn(yaw, map.bearing(place, at))) > cone)
      ) {
        const quick = 0.16 + away * COMBAT.acquirePerM + (u.hurtAge < 6 ? 0 : 0.2),
          still = foe.moving ? 1 : 1.5;
        u.aware[k] = Math.min(1, u.aware[k] + (DT * Math.max(shown, 0.34)) / (quick * still));
        if (u.aware[k] < 1) continue;
        u.sees[k] = 1;
        u.seeing = true;
      } else u.aware[k] = Math.max(0, u.aware[k] - DT * COMBAT.acquireDecay);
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
  /** Where a unit turns its head. */
  private gaze(u: Unit): number {
    const { map } = this.arena,
      foe = u.targetVisible ? this.player : this.closest(u),
      { place } = u;
    if (foe) return map.bearing(place, foe.place);
    const known = u.side === PLAYER || u.lastKnownAge < CONTACT_AGE;
    return u.gaze(
      u,
      this.sides[u.side].outlook,
      place,
      u.stand,
      u.yaw,
      known && u.contact !== place ? map.bearing(place, u.contact) : null,
      u.moving ? map.bearing(u.from, u.to) : null
    );
  }

  private shoot(): void {
    const { map } = this.arena,
      { units, rng, gun } = this;
    hits.length = 0;
    for (const u of units) {
      const foe = this.closest(u) ?? (u.covers(u) ? this.player : null),
        there = u.seeing ? foe?.place : u.contact,
        may = !!foe && there !== undefined && this.mayFire(u, there);
      spreads.length = 0;
      if (u.side === SQUAD) u.shoot(may, rng, spreads);
      else if (may) {
        const wide = gun.spread * (1 + 0.3 * u.suppressed) * (1 + 1.6 * u.unsteady);
        for (; u.cool < DT; u.cool += gun.wait)
          for (let k = 0; k < gun.pellets; k++) spreads.push(wide);
      }
      u.cool = Math.max(0, u.cool - DT);
      if (!foe || there === undefined || !spreads.length) continue;
      u.shots += spreads.length;
      const away = Math.max(1, map.distance(u.place, there)),
        shown = u.seeing ? map.seen(u.stand, foe.stand, u.place, foe.place) : 0,
        tall = (foe.stand === 0 ? 0.85 : 0.5) * shown,
        reach = (foe.moving ? 1.35 : 1) * away,
        steady = u.side === SQUAD ? 1 : gun.steady;
      let landed = 0;
      for (const spread of shown > 0 ? spreads : []) {
        const wide = spread * reach;
        if (rng.float() < steady * within(0.23, wide) * within(tall, COMBAT.spreadY * wide))
          landed++;
      }
      // Fire on an empty spot bothers nobody.
      const close = map.distance(foe.place, there) < 3;
      hits.push({
        u,
        foe,
        rounds: close ? spreads.length : 0,
        damage: landed * (u.side === SQUAD ? COMBAT.damage : gun.damage),
      });
    }
    for (const { u, foe, rounds, damage } of hits) {
      if (rounds) {
        // A miss does not spoil a soldier's aim, but it does make them think again.
        const rattled = u.side === SQUAD ? 0.05 * rounds : damage ? COMBAT.suppressHit : 0;
        foe.suppressed = Math.min(COMBAT.suppressMax, foe.suppressed + rattled);
        this.alarm(foe, u.place, damage > 0);
      }
      if (u.side === PLAYER) this.alert(u.place, EVIDENCE.GUNFIRE, gun.report);
      else this.overhear(u, Infinity, 1, 0.06);
      this.wound(foe, damage);
    }
  }
  /** Whether a unit may shoot at a place: nobody shoots through a teammate. */
  private mayFire(u: Unit, there: number): boolean {
    const { arena, units } = this,
      { map } = arena,
      { pos } = map;
    if (!u.alive || u.climbing || u.fire === HOLD) return false;
    if (Math.abs(turn(u.yaw, map.bearing(u.place, there))) > 0.5) return false;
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
    this.alert(at, EVIDENCE.BLAST, BLAST_LOUDNESS);
    for (const u of this.units) {
      const { place } = u,
        left = 1 - map.distance(place, at) / radius;
      // A blast reaches round a corner, weaker.
      const open = map.seen(1, u.stand, at, place) > 0 ? 1 : map.travel(at, place) < 1 ? 0.65 : 0;
      if (left <= 0 || open === 0) continue;
      this.alarm(u, at, true);
      u.suppressed = Math.min(
        COMBAT.suppressMax,
        u.suppressed + COMBAT.suppressBlast * left * open
      );
      this.wound(u, damage * left ** (u.side === PLAYER ? 1.6 : 2) * open);
    }
  }

  /** Hit, or only shot at. */
  private alarm(u: Unit, from: number, hit: boolean): void {
    if (u.side === SQUAD) {
      u.alarm(hit, this.t);
      u.alertness = 1;
    } else {
      u.contact = from;
      u.hurtAge = Math.min(u.hurtAge, hit ? 0 : 1);
    }
  }
  /** A soldier notes where the player seems to be; false when they know better. */
  private noteContact(u: Unit, kind: EvidenceKind, place: number): boolean {
    if (!replaces(u, kind, 0)) return false;
    u.lastKnownKind = kind;
    u.lastKnownAge = 0;
    u.contact = place;
    return true;
  }
  /** Soldiers in earshot hear something at `place`. */
  private alert(place: number, kind: EvidenceKind, loudness: number): void {
    const { rng, soldiers } = this,
      { map } = this.arena,
      [belief] = this.sides[SQUAD].beliefs,
      doubt = DOUBT[kind],
      at = place * 3;
    for (const s of soldiers) {
      if (!s.alive) continue;
      const error = listen(s, map.distance(s.place, place), loudness);
      if (error === null || !this.noteContact(s, kind, place)) continue;
      const angle = rng.float() * TAU;
      if (doubt)
        belief.note(
          map.pos[at] + Math.cos(angle) * error,
          map.pos[at + 1],
          map.pos[at + 2] + Math.sin(angle) * error,
          doubt
        );
    }
  }
  /** The player learns roughly where a soldier is, if they can hear them. */
  private overhear(u: Unit, limit: number, doubt: number, perMetre: number): void {
    const close = this.arena.map.distance(this.player.place, u.place);
    if (close < limit) this.giveAway(u, doubt + perMetre * close);
  }
  private giveAway(u: Unit, doubt: number): void {
    const { rng } = this,
      { pos } = this.arena.map,
      at = u.place * 3;
    this.sides[PLAYER].beliefs[this.soldiers.indexOf(u)].note(
      pos[at] + rng.gauss() * doubt * 0.6,
      pos[at + 1] + rng.gauss() * 0.8,
      pos[at + 2] + rng.gauss() * doubt * 0.6,
      doubt
    );
  }

  /** Move the beliefs on. */
  private track(): void {
    for (const { beliefs, units, enemies, outlook } of this.sides) {
      const eyes: Eye[] = [];
      for (const u of units)
        if (u.alive && !u.climbing) eyes.push({ place: u.place, yaw: u.yaw, posture: u.stand });
      outlook.contactAge += TRACK;
      for (const [k, enemy] of enemies.entries()) {
        if (!enemy.alive) continue;
        if (units.some((u): boolean => u.sees[k] === 1)) beliefs[k].sight(enemy.place);
        if (beliefs[k].update(eyes)) outlook.contactAge = 0;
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
    side.elapsed = this.t / LONG_FIGHT;
    side.mates.length = 0;
    for (const m of side.units) if (m !== u && m.alive) side.mates.push(m);
    let seeing = 0;
    for (const s of u.sees) seeing += s;
    const player = u.side === PLAYER;
    const me: Fighter = {
      place: u.to,
      order: u.order,
      stance: u.stance,
      fire: u.fire,
      path: u.path,
      health: u.hp / u.full,
      grenades: u.grenades,
      canThrow: u.grenades > 0 && !u.climbing && u.throwing <= 0 && u.reload <= 0,
      bandages: u.bandages,
      crouched: u.stand === 1,
      moving: u.moving,
      climbing: u.climbing,
      seeing,
      suppression: u.suppressed,
      hurtAge: u.hurtAge,
      ammo: u.trigger.ammo / COMBAT.magSize,
      reloading: u.reload > 0,
      // The player's network gets their missiles and aim where a soldier's gets a temperament.
      care: player ? u.strikes / 2 : u.care,
      haste: player ? 0.01 / this.gun.spread : u.haste,
    };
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
      truth[2] = map.seen(u.stand, closest.stand, place, closest.place);
      truth[3] = map.seen(closest.stand, u.stand, closest.place, place);
      truth[4] = (map.pos[closest.place * 3 + 1] - map.pos[here * 3 + 1]) / 5;
      truth[5] = +closest.seeing;
      truth[6] = closest.suppressed;
    }
    truth[7] = foes / side.enemies.length;
    truth[8] = mates / 3;
    truth[9] = +!!this.floor;
    // Luck of the draw that no soldier may know: how well armed and armoured the player is.
    const { pellets, damage, steady, wait, spread } = this.gun;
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
      { rng, grenades } = this,
      soldier = u.side === SQUAD;
    u.decideAt = this.t + (soldier ? THINK : THINK / 2);
    if (order === STRIKE) {
      this.missile = { place: dest, left: MISSILE.flight };
      u.strikes--;
      return;
    }
    u.obey(this.options, u.to, order, dest, stance, fire);
    if (order !== GRENADE) return;
    grenades.push({
      place: dest,
      left: THROW_RELEASE + (soldier ? GRENADE_FUSE : rng.range(...COOKED)),
    });
    u.grenades--;
    u.throwing = THROW_TIME;
    this.grenaded ||= soldier && this.t <= 30;
    // One landing beside a soldier makes them think again at once.
    for (const s of this.soldiers)
      if (map.distance(s.place, dest) < BLAST && map.seen(1, 0, dest, s.place) > 0)
        s.hurry(this.t + THROW_RELEASE);
  }
}
const spreads: number[] = [];
const hits: { u: Unit; foe: Unit; rounds: number; damage: number }[] = [];
