/**
 * What one side believes about where its enemies are, from what it has seen and heard: a chance
 * for every place on the map. Nobody is ever told a real position. Soldiers in the game and both
 * sides in training (tools/squad-lab) reason with these same steps.
 */
import type { Rng } from '../core/rng.ts';
import type { SquadMap, Stance } from './squad-map.ts';

/** Seconds between updates. */
export const TRACK = 0.5;
/** Most places a sample holds. */
const SUPPORT = 32;
/** What `contactAge` starts from, seconds. */
export const NO_CONTACT = 20;
/** Share of the enemy that moves on in one update, now and when looking ahead. */
const MOVES = 0.6;
const MOVES_AHEAD = 0.7;
const AHEAD = 4;
/** Cosine of how far off a soldier's gaze they still notice an empty place, and how surely. */
const NOTICE = 0.62;
const SURE = 0.75;
/** Weight of "somewhere else entirely" against a clue, spread over the map whatever its size. */
const ELSEWHERE = 16;

/** One step of a random walk; `out` is the result. */
function wander(map: SquadMap, belief: Float64Array, out: Float64Array, share: number): void {
  const { n, first, to, time } = map;
  for (let p = 0; p < n; p++) out[p] = belief[p] * (1 - share);
  for (let p = 0; p < n; p++) {
    if (belief[p] <= 1e-6) continue;
    const start = first[p],
      end = first[p + 1],
      each = (belief[p] * share) / (end - start);
    let stay = 0;
    for (let e = start; e < end; e++) {
      const cross = each * Math.min(1, TRACK / time[e]);
      out[to[e]] += cross;
      stay += each - cross;
    }
    out[p] += stay;
  }
}

/** Four sums side by side, as each addition waits for the one before it. */
function total(x: Float64Array): number {
  let a = 0,
    b = 0,
    c = 0,
    d = 0,
    i = 0;
  for (; i + 3 < x.length; i += 4) {
    a += x[i];
    b += x[i + 1];
    c += x[i + 2];
    d += x[i + 3];
  }
  for (; i < x.length; i++) a += x[i];
  return a + b + c + d;
}

/** Where one enemy may be. */
export class Belief {
  chance: Float64Array;
  private spare: Float64Array;

  constructor(private readonly map: SquadMap) {
    this.chance = new Float64Array(map.n);
    this.spare = new Float64Array(map.n);
    this.forget();
  }

  /** They could be anywhere. */
  forget(): void {
    this.chance.fill(1 / this.map.n);
  }
  /** Someone has them in view. */
  spot(place: number): void {
    this.chance.fill(0);
    this.chance[place] = 1;
  }
  /** Half a second passes: they may have walked. */
  move(): void {
    wander(this.map, this.chance, this.spare, MOVES);
    [this.chance, this.spare] = [this.spare, this.chance];
  }
  /** Someone at `place` has them out of view: they are not where that one would see them. */
  rule(place: number, yaw: number, eye: Stance): void {
    const { map, chance } = this,
      { pos, visible, visibleFirst } = map,
      x = pos[place * 3],
      z = pos[place * 3 + 2],
      fx = Math.sin(yaw),
      fz = Math.cos(yaw),
      end = visibleFirst[place + 1];
    for (let i = visibleFirst[place]; i < end; i++) {
      const p = visible[i],
        dx = pos[p * 3] - x,
        dz = pos[p * 3 + 2] - z;
      if (dx * fx + dz * fz >= NOTICE * Math.sqrt(dx * dx + dz * dz))
        chance[p] *= 1 - SURE * map.seen(eye, 0, place, p);
    }
  }
  /** A noise made by someone standing at x, y, z, give or take `doubt` metres. */
  hear(x: number, y: number, z: number, doubt: number): void {
    const { chance } = this,
      { pos, n } = this.map,
      wide = -1 / (2 * doubt ** 2),
      elsewhere = ELSEWHERE / n;
    for (let p = 0; p < n; p++) {
      const dx = pos[p * 3] - x,
        dy = pos[p * 3 + 1] - y,
        dz = pos[p * 3 + 2] - z;
      // Height is easier to hear than distance: a shot from above sounds above.
      chance[p] *= Math.exp((dx * dx + dz * dz + 3 * dy * dy) * wide) + elsewhere;
    }
  }
  /** Chances add up to one again. */
  settle(): void {
    const { chance } = this,
      sum = total(chance);
    if (sum < 1e-9) this.forget();
    else for (let p = 0; p < chance.length; p++) chance[p] /= sum;
  }
}

/** A weighted sample of likely places. */
export class Likely {
  readonly place = new Uint16Array(SUPPORT);
  readonly weight = new Float64Array(SUPPORT);
  /** Whether a teammate will have it in view. */
  readonly watched = new Uint8Array(SUPPORT);
  count = 0;

  /** Evenly spaced draws, equal places merged. */
  draw(belief: Float64Array, rng: Pick<Rng, 'float'>): void {
    const step = total(belief) / SUPPORT;
    let next = rng.float() * step,
      sum = 0;
    this.count = 0;
    for (let p = 0; p < belief.length && this.count < SUPPORT; p++) {
      sum += belief[p];
      if (next >= sum) continue;
      let weight = 0;
      while (next < sum) {
        weight += step;
        next += step;
      }
      this.place[this.count] = p;
      this.weight[this.count++] = weight;
    }
  }
  copy(from: Likely): void {
    this.place.set(from.place);
    this.weight.set(from.weight);
    this.count = from.count;
  }
  pick(rng: Pick<Rng, 'int'>): number {
    return this.place[rng.int(0, this.count - 1)];
  }
  /** The likeliest place; there has to be one. */
  get best(): number {
    let best = 0;
    for (let k = 1; k < this.count; k++) if (this.weight[k] > this.weight[best]) best = k;
    return this.place[best];
  }
}

/** What planning reads: likely places and the danger they cast. */
export class Outlook {
  readonly now = new Likely();
  /** A couple of seconds from now. */
  readonly soon = new Likely();
  /** Danger of every place to a standing and a crouched body. */
  readonly risk: readonly [Float64Array, Float64Array];
  readonly center = { x: 0, y: 0, z: 0 };
  /** Mean distance of the likely places from their center. */
  spread = 0;
  /** Seconds since anyone had an enemy in view. */
  contactAge = NO_CONTACT;
  private ahead: Float64Array;
  private spare: Float64Array;

  constructor(private readonly map: SquadMap) {
    this.risk = [new Float64Array(map.n), new Float64Array(map.n)];
    this.ahead = new Float64Array(map.n);
    this.spare = new Float64Array(map.n);
  }

  refresh(belief: Float64Array, rng: Pick<Rng, 'float'>, lookAhead = true): void {
    const { map, now, risk, center } = this,
      { pos, visible, visibleFirst } = map;
    now.draw(belief, rng);
    if (lookAhead) {
      this.ahead.set(belief);
      for (let i = 0; i < AHEAD; i++) {
        wander(map, this.ahead, this.spare, MOVES_AHEAD);
        [this.ahead, this.spare] = [this.spare, this.ahead];
      }
      this.soon.draw(this.ahead, rng);
    } else this.soon.copy(now);
    for (const body of [0, 1] as const) {
      const out = risk[body].fill(0),
        danger = map.danger[body];
      for (let k = 0; k < now.count; k++) {
        const end = visibleFirst[now.place[k] + 1],
          weight = now.weight[k] / 255;
        for (let i = visibleFirst[now.place[k]]; i < end; i++)
          out[visible[i]] += weight * danger[i];
      }
    }
    let mass = 0;
    center.x = center.y = center.z = 0;
    for (let k = 0; k < now.count; k++) {
      const at = now.place[k] * 3,
        weight = now.weight[k];
      mass += weight;
      center.x += pos[at] * weight;
      center.y += pos[at + 1] * weight;
      center.z += pos[at + 2] * weight;
    }
    mass ||= 1;
    center.x /= mass;
    center.y /= mass;
    center.z /= mass;
    this.spread = 0;
    for (let k = 0; k < now.count; k++)
      this.spread += (this.fromCenter(now.place[k]) * now.weight[k]) / mass;
  }

  /** Metres from the center of the likely places. */
  fromCenter(place: number): number {
    const { pos } = this.map,
      { center } = this,
      x = pos[place * 3] - center.x,
      y = pos[place * 3 + 1] - center.y,
      z = pos[place * 3 + 2] - center.z;
    return Math.sqrt(x * x + y * y + z * z);
  }
}
