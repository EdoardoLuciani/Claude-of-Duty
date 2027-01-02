/**
 * The hand-written squad the network replaced, approximated: an opponent to learn against and a
 * yardstick. Cover and peeking while the player is visible, one high position held while contact
 * lasts, a grenade and one flanker against a player who stays put, and everyone searching from
 * the last known position once contact is lost.
 */
import { NOWHERE } from '../../src/ai/squad-map.ts';
import { BURST, CONTINUE, COVERED, GRENADE, RUN, STAY } from '../../src/ai/squad-options.ts';
import { DT, type Fight, SQUAD, type Unit } from './fight.ts';

export class Script {
  /** Where the player was last seen, and the seconds they have kept near there. */
  private known = NOWHERE;
  private planted = 0;
  /** Who holds the high position, and where it is. */
  private high: Unit | null = null;
  private perch = NOWHERE;
  private flanker: Unit | null = null;
  /** Those looking around the last known position. */
  private readonly searching = new Set<Unit>();

  constructor(private readonly fight: Fight) {}

  /** Every tick, before decisions. */
  watch(): void {
    const { soldiers, player, sides, arena } = this.fight,
      { contactAge, now } = sides[SQUAD].outlook;
    if (soldiers.some((u): boolean => u.seeing)) {
      const { place } = player,
        same = this.known !== NOWHERE && arena.map.distance(this.known, place) < 8;
      this.planted = same ? this.planted + DT : 0;
      this.known = place;
    } else if (contactAge > 3) {
      this.high = null;
      if (contactAge > 6) {
        this.planted = 0;
        this.flanker = null;
      }
    }
    // The opening gunshot is the first known position.
    if (this.known === NOWHERE) this.known = now.best;
  }

  decide(u: Unit): void {
    const { fight, known } = this,
      { rng, arena, sides } = fight,
      { map } = arena,
      { contactAge, now } = sides[SQUAD].outlook,
      here = u.to;
    if (u.climbing) return this.keep(u);
    if (!this.high?.alive) this.high = null;
    if (this.high === u) return here === this.perch ? this.peek(u) : this.go(u, this.perch, 1);
    if (contactAge < 3) {
      const away = map.distance(here, known);
      if (this.planted > 3 && u.grenades && u.seeing && away > 7 && away < 26 && rng.float() < 0.3)
        return fight.order(u, GRENADE, known, 0);
      if (!this.high && fight.living > 1 && !u.seeing && rng.float() < 0.3) {
        this.perch = this.lookout(here);
        if (this.perch !== NOWHERE) {
          this.high = u;
          return this.go(u, this.perch, 1);
        }
      }
      if (this.planted > 8 && !this.flanker?.alive && !u.seeing) this.flanker = u;
      if (u.moving && !u.seeing) return this.keep(u);
      // The best cover near by: hidden when crouched, a shot when standing.
      const flank = this.flanker === u;
      let best = here,
        most = this.score(here, here);
      for (let i = 0; i < 40; i++) {
        const p = flank ? rng.int(0, map.n - 1) : map.beside(here, rng);
        if (map.travel(here, p) >= (flank ? 8 : 3)) continue;
        const score = this.score(here, p);
        if (score > most) [best, most] = [p, score];
      }
      return best === here ? this.peek(u) : this.go(u, best, 1);
    }
    // Contact lost: to the last known position, then look around it.
    this.flanker = null;
    if (!this.searching.has(u) && map.travel(here, known) > 1) return this.go(u, known, 0);
    this.searching.add(u);
    if (u.moving) return this.keep(u);
    this.go(u, map.beside(known, rng), 0);
    this.searching.delete(u);
    // The search moves on with new evidence: steps, shots.
    if (rng.float() < 0.2) this.known = now.best;
  }

  private keep(u: Unit): void {
    this.fight.order(u, CONTINUE, u.to, u.stance);
  }
  /** Half the time up and shooting, half behind cover. */
  private peek(u: Unit): void {
    const up = u.suppressed < 1.15 && this.fight.rng.float() < 0.55;
    this.fight.order(u, STAY, u.to, up ? 0 : 1);
  }
  /** Run into a firefight or across the map; take care when searching close by. */
  private go(u: Unit, dest: number, stance: number): void {
    const { options, arena, sides } = this.fight,
      away = arena.map.travel(u.to, dest),
      run = (stance === 1 || away > 9) && arena.map.within(u.to, dest);
    if (!run) options.plan(u.to, dest, sides[SQUAD].outlook);
    this.fight.order(u, run ? RUN : COVERED, dest, stance, BURST);
  }
  /** The closest high position with the player in view that takes no ladder, or NOWHERE. */
  private lookout(from: number): number {
    const { arena, rng } = this.fight,
      { map } = arena,
      { known } = this;
    let best = NOWHERE,
      least = 16;
    for (let i = 0; i < 200; i++) {
      const p = rng.int(0, map.n - 1),
        away = map.distance(p, known);
      if (map.pos[p * 3 + 1] <= 2.4 || away <= 6 || away >= 40) continue;
      if (map.travel(from, p) >= least || map.seen(0, 0, p, known) === 0) continue;
      if (this.climbs(from, p)) continue;
      best = p;
      least = map.travel(from, p);
    }
    return best;
  }
  private climbs(from: number, to: number): boolean {
    const { map } = this.fight.arena;
    for (let p = from; p !== to;) {
      const e = map.step(p, to);
      if (map.ladder[e]) return true;
      p = map.to[e];
    }
    return false;
  }
  private score(from: number, p: number): number {
    const { arena, soldiers } = this.fight,
      { map } = arena,
      { known } = this,
      away = map.distance(p, known);
    let crowd = 0;
    for (const m of soldiers) if (m.alive && m.to !== from && map.distance(m.dest, p) < 3) crowd++;
    return (
      2 * map.seen(0, 0, p, known) -
      2 * map.seen(0, 1, known, p) -
      0.2 * map.travel(from, p) -
      0.05 * Math.max(0, 7 - away) -
      0.03 * Math.max(0, away - 30) -
      crowd
    );
  }
}
