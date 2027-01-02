/**
 * A simplified firefight on the game's own map: up to six soldiers against one player. Soldiers
 * see, hear, choose and shoot by the game's own code (src/ai); only what physics and animation do
 * there is approximated here. The player's armour and aim follow recorded games. Nobody knows more
 * than they have seen or heard.
 */
import { THROW_RELEASE, THROW_TIME } from '../../src/ai/poses.ts';
import { inView, watch, type Watcher } from '../../src/ai/sight.ts';
import { Belief, type Eye, Outlook } from '../../src/ai/squad-belief.ts';
import { RUN_SPEED, type SquadMap, TRACK } from '../../src/ai/squad-map.ts';
import { Mind, pace, THINK, TURN } from '../../src/ai/squad-mind.ts';
import {
  CONTINUE,
  COVERED,
  DIRECT,
  type Fighter,
  GRENADE,
  LONG_FIGHT,
  type Mate,
  type Options,
  STAY,
  STRIKE,
  type Team,
  THROW_RANGE,
  WAYS,
} from '../../src/ai/squad-options.ts';
import { Trigger } from '../../src/ai/trigger.ts';
import { RIFLE, STEP_LOUDNESS, WAVE_SPAWN } from '../../src/ai/tuning.ts';
import { GRENADE_DAMAGE, GRENADE_FUSE, GRENADE_RADIUS } from '../../src/core/grenades.ts';
import { clamp, wrapAngle } from '../../src/core/math.ts';
import type { Rng } from '../../src/core/rng.ts';
import { HEALING, HEALTH } from '../../src/player/tuning.ts';
import { STRIKE as MISSILE } from '../../src/radio/index.ts';
import { BASE_ATTACHMENTS, buildDef } from '../../src/weapons/attachment-rules.ts';
import type { WeaponId } from '../../src/weapons/defs.ts';

/** Seconds in a tick; everyone decides on each. */
export const DT = THINK;
/** The two sides, each with its own network. */
export const SQUAD = 0;
export const PLAYER = 1;
/** Numbers only the outcome estimate used in training may read. */
export const TRUTH = 13;
/** Ways the squad's first 30 seconds can look, by `Fight.approach`. */
export const APPROACHES = 24;
/** Most soldiers in one fight. */
export const CROWD = 6;
/** The player cooks grenades: this much fuse is left when one lands. */
const COOKED = [0.5, 2] as const;
/** Metres a soldier's rifle carries to the player. */
const RIFLE_LOUDNESS = 150;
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
/** The player's pace, against a soldier's, and how much worse they aim on the move. */
const PLAYER_PACE = 1.2;
const PLAYER_MOVING = 2.5;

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
export class Unit extends Mind implements Mate {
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
  /** What it sees of each enemy. */
  readonly views: readonly Watcher[] = Array.from({ length: CROWD }, () => ({
    inView: false,
    looked: 0,
    hasTarget: false,
  }));
  readonly trigger = new Trigger();
  /** Seconds since being hit. */
  hurtAge = Infinity;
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
    /** Its number within its side. */
    readonly index: number,
    at: number,
    public yaw: number,
    readonly full: number
  ) {
    super();
    this.from = this.to = at;
    this.hp = full;
    this.look = yaw;
  }

  get alive(): boolean {
    return this.hp > 0;
  }
  get seeing(): boolean {
    return this.views.some((v): boolean => v.hasTarget);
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
  /** Metres a second under way. */
  get pace(): number {
    return pace(this.stance) * (this.side === PLAYER && !this.stance ? PLAYER_PACE : 1);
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
    const { map, ground } = arena,
      anyway = (): number => rng.range(-Math.PI, Math.PI);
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
      this.units.push(new Unit(SQUAD, i, at, anyway(), 100));
    }
    this.soldiers = this.units.slice();
    const armed = rng.pick(GUNS);
    this.gun = { ...armed, spread: armed.spread * handicap };
    // Plates take a share off a hit and then absorb the rest.
    const plates = rng.int(0, HEALTH.maxArmour / HEALTH.plateSize) * HEALTH.plateSize;
    this.player = new Unit(
      PLAYER,
      0,
      home,
      anyway(),
      HEALTH.max + plates / (1 - HEALTH.armourReduction)
    );
    this.player.grenades = rng.int(1, 3);
    this.player.strikes = rng.int(0, 2);
    this.player.bandages = HEALING.startCount;
    this.units.push(this.player);
    this.sides = [
      new Side(this.soldiers, [this.player], this.grenades, map),
      new Side([this.player], this.soldiers, this.grenades, map),
    ];
    if (start || rng.float() < NOISE) {
      this.noise(this.player, armed.report);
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
    this.look();
    this.shoot();
    this.explode();
    for (const u of units) {
      u.hurtAge += DT;
      u.throwing -= DT;
      if (u.bandages && u.alive && u.hp < 60 && u.hurtAge > 3 && !u.seeing) {
        u.healing += DT;
        if (u.healing < HEALING.duration) continue;
        u.bandages--;
        u.hp = Math.min(HEALTH.max, u.hp + HEALING.amount);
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
    for (const s of soldiers) s.reward += (dead ? 1 : late ? -0.8 : 0) - 0.006 * DT;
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
    const { units } = this,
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
          u.to = next;
          u.left = u.total = map.time[edge] / (ladder ? 1 : u.pace / RUN_SPEED);
          u.climbing = ladder;
        }
        const used = Math.min(budget, u.left);
        u.left -= used;
        budget -= used;
      }
      if (u.moving) this.noise(u, u.stance ? STEP_LOUDNESS.walk : STEP_LOUDNESS.run);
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
    const { map } = this.arena,
      { pos } = map;
    for (const u of this.units) {
      const { place } = u,
        { enemies, beliefs } = this.sides[u.side],
        foe = this.closest(u),
        rate = (u.side === SQUAD ? TURN : Infinity) * DT,
        want = foe ? map.bearing(place, foe.place) : u.look;
      u.yaw += clamp(wrapAngle(want - u.yaw), -rate, rate);
      for (const [k, e] of enemies.entries()) {
        const at = e.place * 3,
          visible =
            u.alive &&
            e.alive &&
            !u.climbing &&
            map.seen(u.stance, e.stance, place, e.place) > 0 &&
            inView(
              u.yaw,
              pos[at] - pos[place * 3],
              pos[at + 1] - pos[place * 3 + 1],
              pos[at + 2] - pos[place * 3 + 2]
            );
        watch(u.views[k], visible ? map.distance(place, e.place) : null, DT);
        if (u.views[k].hasTarget) beliefs[k].sight(e.place);
      }
    }
  }
  /** The closest enemy in view. */
  private closest(u: Unit): Unit | null {
    const { enemies } = this.sides[u.side];
    let best: Unit | null = null,
      least = Infinity;
    for (let k = 0; k < enemies.length; k++) {
      if (!u.views[k].hasTarget) continue;
      const d = this.arena.map.distance(u.place, enemies[k].place);
      if (d < least) {
        least = d;
        best = enemies[k];
      }
    }
    return best;
  }

  private shoot(): void {
    const { map } = this.arena,
      { units, rng, gun } = this;
    hits.length = 0;
    for (const u of units) {
      const foe = this.closest(u),
        may = !!foe && foe.alive && u.shoot && this.mayFire(u, foe.place);
      spreads.length = 0;
      if (u.side === SQUAD) this.pull(u, may);
      else if (may) {
        const wide = gun.spread * (u.moving ? PLAYER_MOVING : 1);
        for (; u.cool < DT; u.cool += gun.wait)
          for (let k = 0; k < gun.pellets; k++) spreads.push(wide);
      }
      u.cool = Math.max(0, u.cool - DT);
      if (!foe || !spreads.length) continue;
      u.shots += spreads.length;
      const away = Math.max(1, map.distance(u.place, foe.place)),
        shown = map.seen(u.stance, foe.stance, u.place, foe.place),
        tall = (foe.stance ? 0.5 : 0.85) * shown,
        reach = (foe.moving ? 1.35 : 1) * away,
        steady = u.side === SQUAD ? 1 : gun.steady;
      let landed = 0;
      for (const spread of spreads)
        if (rng.float() < steady * within(0.23, spread * reach) * within(tall, spread * reach))
          landed++;
      hits.push({ u, foe, damage: landed * (u.side === SQUAD ? RIFLE.damage : gun.damage) });
    }
    for (const { u, foe, damage } of hits) {
      this.noise(u, u.side === SQUAD ? RIFLE_LOUDNESS : gun.report);
      if (damage) this.giveAway(u, 1);
      this.wound(foe, damage);
    }
  }
  /** One tick on a soldier's trigger: adds the spread each round is fired with. */
  private pull(u: Unit, may: boolean): void {
    const { trigger } = u,
      speed = u.moving ? u.pace : 0;
    for (let t = 0; t < DT - 1e-6; t += BEAT) {
      trigger.pass(BEAT, speed);
      u.reload -= BEAT;
      if (!may || u.reload > 0 || u.throwing > 0 || trigger.cooldown > 0) continue;
      const reload = trigger.reload();
      if (reload) {
        u.reload = reload;
        continue;
      }
      spreads.push(trigger.spread);
      trigger.fired(BEAT);
    }
  }
  /** Whether the gun points at a place, and no teammate is in the way. */
  private mayFire(u: Unit, there: number): boolean {
    const { map } = this.arena,
      { pos } = map;
    if (Math.cos(map.bearing(u.place, there) - u.yaw) < RIFLE.aligned) return false;
    const a = u.place * 3,
      b = there * 3,
      away = Math.max(1, map.distance(u.place, there)),
      x = (pos[b] - pos[a]) / away,
      y = (pos[b + 1] - pos[a + 1]) / away,
      z = (pos[b + 2] - pos[a + 2]) / away;
    for (const o of this.sides[u.side].units) {
      if (o === u || !o.alive) continue;
      const p = o.place * 3,
        dx = pos[p] - pos[a],
        dy = pos[p + 1] - pos[a + 1],
        dz = pos[p + 2] - pos[a + 2],
        along = dx * x + dy * y + dz * z;
      if (along <= 0.3 || along >= away) continue;
      if ((dx - x * along) ** 2 + (dy - y * along) ** 2 + (dz - z * along) ** 2 < 0.3 ** 2)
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
    u.hurtAge = 0;
    // They win and lose together: every hit and every loss counts for all of them.
    if (u === player) {
      for (const s of soldiers) s.reward += 0.5 * share;
      player.reward -= 0.3 * share;
      return;
    }
    player.reward += (0.45 * share) / soldiers.length;
    for (const s of soldiers) s.reward -= 0.05 * share;
    if (u.alive) return;
    for (const v of u.views) watch(v, null, 0);
    this.sides[SQUAD].deaths.push({ place: u.place, t: this.t });
    for (const s of soldiers) s.reward -= 0.15;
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
      const open = map.seen(1, u.stance, at, place) > 0 ? 1 : map.travel(at, place) < 1 ? 0.65 : 0;
      if (left > 0) this.wound(u, damage * left ** (u.side === PLAYER ? 1.6 : 2) * open);
    }
  }

  /** `u` makes a noise that carries `loudness` metres; whichever enemy is closest hears it best. */
  private noise(u: Unit, loudness: number): void {
    let away = loudness;
    for (const e of this.sides[u.side].enemies)
      if (e.alive) away = Math.min(away, this.arena.map.distance(e.place, u.place));
    if (away < loudness) this.giveAway(u, away / loudness);
  }
  private giveAway(u: Unit, faint: number): void {
    const { pos } = this.arena.map,
      at = u.place * 3,
      belief = this.sides[1 - u.side].beliefs[u.index];
    belief.hear(pos[at], pos[at + 1], pos[at + 2], faint, this.rng);
  }

  /** Move the beliefs on. */
  private track(): void {
    for (const { beliefs, units, enemies, outlook } of this.sides) {
      const eyes: Eye[] = [];
      for (const u of units)
        if (u.alive && !u.climbing) eyes.push({ place: u.place, yaw: u.yaw, posture: u.stance });
      outlook.contactAge += TRACK;
      for (const [k, { alive }] of enemies.entries())
        if (alive && beliefs[k].update(eyes)) outlook.contactAge = 0;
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
    for (const v of u.views) seeing += +v.hasTarget;
    const player = u.side === PLAYER;
    const me: Fighter = {
      place: u.to,
      order: u.order,
      stance: u.stance,
      yaw: u.yaw,
      path: u.path,
      health: u.hp / u.full,
      grenades: u.grenades,
      canThrow: u.grenades > 0 && u.throwing <= 0 && u.reload <= 0,
      bandages: u.bandages,
      moving: u.moving,
      seeing,
      sway: u.trigger.sway,
      hurtAge: u.hurtAge,
      ammo: u.trigger.ammo / RIFLE.magazine,
      reloading: u.reload > 0,
      strikes: u.strikes,
      aim: player ? 0.01 / this.gun.spread : 0,
    };
    if (player) this.gatherPlayer(me, side);
    else options.gather(me, side.outlook, rng);
    options.describe(me, side);
    this.tell(u, side);
  }
  /** The player always shoots, and may have to stay on one floor. */
  private gatherPlayer(me: Fighter, { outlook: { now, contactAge } }: Side): void {
    const { options, rng, floor, arena, player } = this,
      { map, sky } = arena,
      { place, yaw } = me,
      glance = (): number => options.glance(me, now, rng);
    options.count = 0;
    for (const stance of [0, 1]) {
      options.add(STAY, place, stance, 1, yaw);
      for (let i = 0; i < 2; i++) options.add(STAY, place, stance, 1, glance());
    }
    if (me.path.length)
      for (const stance of [0, 1]) options.add(CONTINUE, me.path[0], stance, 1, glance());
    for (let i = 0; i < WAYS; i++) {
      const dest = floor ? rng.pick(floor)! : options.somewhere(i, place, now, rng);
      if (dest !== place && map.within(place, dest))
        options.add(rng.int(0, 1) ? DIRECT : COVERED, dest, rng.int(0, 1), 1, glance());
    }
    // The player also throws at footsteps: round a corner or down the stairs.
    for (let i = 0; i < 3 && me.canThrow && contactAge < 12; i++) {
      const dest = now.pick(rng);
      if (map.distance(place, dest) < THROW_RANGE && this.reaches(place, dest))
        options.add(GRENADE, dest, me.stance, 1, yaw);
    }
    for (let i = 0; i < 4 && player.strikes && !this.missile; i++) {
      const at = now.pick(rng),
        dest = rng.int(0, 1) ? map.beside(at, rng) : at;
      if (sky[dest] && map.seen(0, 0, place, dest) > 0)
        options.add(STRIKE, dest, me.stance, 1, yaw);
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
      truth[2] = map.seen(u.stance, closest.stance, place, closest.place);
      truth[3] = map.seen(closest.stance, u.stance, closest.place, place);
      truth[4] = (map.pos[closest.place * 3 + 1] - map.pos[here * 3 + 1]) / 5;
      truth[5] = +closest.seeing;
    }
    truth[6] = foes / side.enemies.length;
    truth[7] = mates / 3;
    truth[8] = +!!this.floor;
    // Luck of the draw that no soldier may know: how well armed and armoured the player is.
    const { pellets, damage, steady, wait, spread } = this.gun;
    truth[9] = (pellets * damage * steady) / wait / 250;
    truth[10] = 0.01 / spread;
    truth[11] = player.strikes / 2;
    truth[12] = player.full / 250;
  }

  /** Carry out option `i` of the last `think`. */
  act(u: Unit, i: number): void {
    const { options, rng } = this,
      place = options.dest[i],
      soldier = u.side === SQUAD;
    u.obey(options, u.to, i);
    if (options.order[i] === STRIKE) {
      this.missile = { place, left: MISSILE.flight };
      u.strikes--;
    }
    if (options.order[i] !== GRENADE) return;
    const left = THROW_RELEASE + (soldier ? GRENADE_FUSE : rng.range(...COOKED));
    this.grenades.push({ place, left });
    u.grenades--;
    u.throwing = THROW_TIME;
    this.grenaded ||= soldier && this.t <= 30;
  }
}
const spreads: number[] = [];
const hits: { u: Unit; foe: Unit; damage: number }[] = [];
