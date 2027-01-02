/**
 * What soldiers know about the map: places to stand, travel times between them and how
 * much of a body can be seen from one to another. Written by tools/export-squad-arena.ts,
 * packed by tools/lib/squad-map-format.ts.
 */
import * as THREE from 'three';

import type { Rng } from '../core/rng.ts';
import type { PhysicsSystem } from '../physics/index.ts';

/** Seconds between updates of what soldiers believe. */
export const TRACK = 0.5;

/** A soldier's pace at a run (m/s), which travel times assume. */
export const RUN_SPEED = 4.4;
/** Height a soldier looks from, standing and crouched (m): their rifle's, so they see what it can
 * reach. */
export const EYES = [1.41, 1.02] as const;
/** Visible places that count as fully open. */
const OPEN_PLACES = 1500;
const CELL = 1.5;

/** Travel times are tabled up to here, seconds. */
const TOO_FAR = 25;
/** Closer than this at a run is near, seconds. */
const NEAR = 2.2;

/** How strongly a covered route avoids places the enemy may see. */
const CAUTION = 14;
/** Places mirrored at a time, so both halves of a table stay in the cache. */
const BLOCK = 64;

/** Standing or crouched. */
export type Stance = 0 | 1;
export const NOWHERE = -1;

export class SquadMap {
  readonly n: number;
  readonly pos: Float64Array;
  /** Which building each place is in, counted from 1; 0 outdoors. */
  readonly building: Uint8Array;
  /** Neighbours of place p are `to[first[p]]` up to `to[first[p + 1]]`. */
  readonly first: Uint32Array;
  readonly to: Uint16Array;
  readonly time: Float64Array;
  readonly ladder: Uint8Array;
  /** Chance that someone at p setting off at random crosses each edge within TRACK seconds,
   * or is still at p. */
  readonly leave: Float64Array;
  readonly remain: Float64Array;
  readonly open: Float64Array;
  /** Places in view of p, in any stance, are `visible[visibleFirst[p]]` and so on. */
  readonly visibleFirst: Uint32Array;
  readonly visible: Uint16Array;
  /** `threat` of someone standing at p to a body there, standing and crouched; 255 is all of it. */
  readonly danger: readonly [Uint8Array, Uint8Array];
  private readonly nearFirst: Uint32Array;
  private readonly nearTo: Uint16Array;
  /** Two bits per eye and body stance: visible samples of the body. */
  private readonly exposure: Uint8Array;
  /** Tenths of a second at a run, the same both ways. */
  private readonly travelTimes: Uint8Array;
  /** Danger weight of a visible body at each distance, by whole metre. */
  private readonly fade = Float64Array.from(
    { length: 256 },
    (_, d): number => 1 / (1 + (d / 25) ** 2)
  );
  private readonly cells = new Map<number, number[]>();

  /** Takes over `buffer`. What is worked out here goes in memory like it, so the trainer's threads
   * can share it. */
  constructor(buffer: ArrayBufferLike) {
    const [n, m] = new Uint32Array(buffer, 0, 2);
    let at = 8;
    const take = <T>(
      View: new (b: ArrayBufferLike, o: number, l: number) => T,
      count: number,
      size: number
    ): T => {
      const view = new View(buffer, at, count);
      at += count * size;
      return view;
    };
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- ArrayBuffer or SharedArrayBuffer
    const Memory = buffer.constructor as new (bytes: number) => ArrayBufferLike;
    const pos = take(Float32Array, n * 3, 4);
    const ends = take(Uint32Array, m * 2, 4);
    const times = take(Float32Array, m, 4);
    this.n = n;
    this.pos = new Float64Array(new Memory(n * 24));
    this.pos.set(pos);
    const ladders = take(Uint8Array, m, 1);
    this.building = take(Uint8Array, n, 1);
    this.exposure = take(Uint8Array, n * n, 1);
    this.travelTimes = take(Uint8Array, n * n, 1);
    if (at !== buffer.byteLength)
      throw new Error("[ai] the soldiers' map is stale: rebuild assets");
    unfold(this.travelTimes, n);

    this.first = new Uint32Array(new Memory(n * 4 + 4));
    for (const p of ends) this.first[p + 1]++;
    for (let p = 0; p < n; p++) this.first[p + 1] += this.first[p];
    const next = this.first.slice();
    this.to = new Uint16Array(new Memory(m * 4));
    this.time = new Float64Array(new Memory(m * 16));
    this.ladder = new Uint8Array(new Memory(m * 2));
    for (let e = 0; e < m; e++)
      for (let side = 0; side < 2; side++) {
        const slot = next[ends[e * 2 + side]]++;
        this.to[slot] = ends[e * 2 + 1 - side];
        this.time[slot] = times[e];
        this.ladder[slot] = ladders[e];
      }

    const { exposure, travelTimes, fade } = this;
    this.leave = new Float64Array(new Memory(this.time.length * 8));
    this.remain = new Float64Array(new Memory(n * 8)).fill(1);
    for (let p = 0; p < n; p++)
      for (let e = this.first[p]; e < this.first[p + 1]; e++) {
        this.leave[e] = Math.min(1, TRACK / this.time[e]) / (this.first[p + 1] - this.first[p]);
        this.remain[p] -= this.leave[e];
      }
    this.open = new Float64Array(new Memory(n * 8));
    this.nearFirst = new Uint32Array(new Memory(n * 4 + 4));
    this.visibleFirst = new Uint32Array(new Memory(n * 4 + 4));
    for (let p = 0, near = 0, visible = 0; p < n; p++) {
      let open = 0;
      for (let i = p * n; i < (p + 1) * n; i++) {
        near += +(travelTimes[i] < NEAR * 10);
        visible += +(exposure[i] !== 0);
        open += +((exposure[i] & 3) !== 0);
      }
      this.open[p] = open / OPEN_PLACES;
      this.nearFirst[p + 1] = near - p - 1; // not itself
      this.visibleFirst[p + 1] = visible;
      const key = this.cell(this.pos[p * 3], this.pos[p * 3 + 2]);
      this.cells.getOrInsertComputed(key, (): number[] => []).push(p);
    }
    this.nearTo = new Uint16Array(new Memory(this.nearFirst[n] * 2));
    const views = this.visibleFirst[n];
    this.visible = new Uint16Array(new Memory(views * 2));
    this.danger = [new Uint8Array(new Memory(views)), new Uint8Array(new Memory(views))];
    for (let p = 0, near = 0, visible = 0; p < n; p++)
      for (let q = 0; q < n; q++) {
        if (q !== p && travelTimes[p * n + q] < NEAR * 10) this.nearTo[near++] = q;
        if (exposure[p * n + q] === 0) continue;
        const seen = exposure[p * n + q],
          share = fade[Math.min(255, Math.round(this.distance(p, q)))];
        this.visible[visible] = q;
        this.danger[0][visible] = Math.round(((seen & 3) / 3) * share * 255);
        this.danger[1][visible] = Math.round((((seen >> 2) & 3) / 2) * share * 255);
        visible++;
      }
  }

  private cell(x: number, z: number): number {
    return (Math.floor(x / CELL) + 512) * 1024 + Math.floor(z / CELL) + 512;
  }

  distance(p: number, q: number): number {
    const { pos } = this,
      x = pos[p * 3] - pos[q * 3],
      y = pos[p * 3 + 1] - pos[q * 3 + 1],
      z = pos[p * 3 + 2] - pos[q * 3 + 2];
    return Math.sqrt(x * x + y * y + z * z);
  }
  /** The way to face at p to look at q. */
  bearing(p: number, q: number): number {
    const { pos } = this;
    return Math.atan2(pos[q * 3] - pos[p * 3], pos[q * 3 + 2] - pos[p * 3 + 2]);
  }
  /** Seconds between p and q at a run, 25.5 at most. */
  travel(p: number, q: number): number {
    return this.travelTimes[p * this.n + q] / 10;
  }
  /** Whether p and q are close enough to walk from one to the other in a fight. */
  within(p: number, q: number): boolean {
    return this.travel(p, q) < TOO_FAR;
  }
  /** A random place a few steps from p, or p itself when there is none. */
  beside(p: number, rng: Pick<Rng, 'int'>): number {
    const start = this.nearFirst[p],
      end = this.nearFirst[p + 1];
    return end > start ? this.nearTo[rng.int(start, end - 1)] : p;
  }
  /** The edge between neighbours p and q. */
  edge(p: number, q: number): number {
    let e = this.first[p];
    while (this.to[e] !== q) e++;
    return e;
  }
  /** The edge from p that starts the quickest way to q. */
  step(p: number, q: number): number {
    const { to, time } = this,
      end = this.first[p + 1];
    let best = this.first[p],
      least = Infinity;
    for (let e = best; e < end; e++) {
      const t = time[e] + this.travel(q, to[e]);
      if (t < least) {
        least = t;
        best = e;
      }
    }
    return best;
  }
  /** The quickest way from p to q, the next place last; false when it is too far. */
  route(p: number, q: number, out: number[]): boolean {
    out.length = 0;
    if (!this.within(p, q)) return false;
    while (p !== q) out.push((p = this.to[this.step(p, q)]));
    out.reverse();
    return true;
  }
  /** Share of a body at q visible from p. */
  seen(eye: Stance, body: Stance, p: number, q: number): number {
    return ((this.exposure[p * this.n + q] >> ((eye * 2 + body) * 2)) & 3) / (body ? 2 : 3);
  }
  /** `seen`, weakened by distance: how dangerous a shooter at p is to q. */
  threat(eye: Stance, body: Stance, p: number, q: number): number {
    const seen = this.seen(eye, body, p, q);
    return seen && seen * this.fade[Math.min(255, Math.round(this.distance(p, q)))];
  }

  /** Whether p has q or a place beside it in view. */
  overlooks(p: number, q: number): boolean {
    if (this.seen(0, 0, p, q) > 0) return true;
    for (let e = this.first[q]; e < this.first[q + 1]; e++)
      if (this.seen(0, 0, p, this.to[e]) > 0) return true;
    return false;
  }

  /** The closest place a body at `p` can walk to in a straight line, or NOWHERE. */
  locate(p: THREE.Vector3Like, physics: PhysicsSystem): number {
    const found: [number, number][] = [];
    for (let dx = -2; dx <= 2; dx++)
      for (let dz = -2; dz <= 2; dz++)
        for (const q of this.cells.get(this.cell(p.x + dx * CELL, p.z + dz * CELL)) ?? []) {
          const x = this.pos[q * 3] - p.x,
            y = (this.pos[q * 3 + 1] - p.y) * 2,
            z = this.pos[q * 3 + 2] - p.z;
          const d = Math.hypot(x, y, z);
          if (d < 4) found.push([d, q]);
        }
    found.sort((a, b): number => a[0] - b[0]);
    for (const [, q] of found.slice(0, 4)) {
      from.set(p.x, p.y + 0.9, p.z);
      to.fromArray(this.pos, q * 3).y += 0.9;
      if (physics.lineOfSight(from, to, physics.MASK.SIGHT)) return q;
    }
    return found[0]?.[1] ?? NOWHERE;
  }

  /** The closest place to `p`, however far: for a player where no soldier can walk. */
  nearest(p: THREE.Vector3Like): number {
    const { pos, n } = this;
    let best = 0,
      least = Infinity;
    for (let q = 0; q < n; q++) {
      const d = (pos[q * 3] - p.x) ** 2 + (pos[q * 3 + 1] - p.y) ** 2 + (pos[q * 3 + 2] - p.z) ** 2;
      if (d < least) [best, least] = [q, d];
    }
    return best;
  }
}
const from = new THREE.Vector3(),
  to = new THREE.Vector3();

/** Rebuild a table that is the same both ways from its packed half: each entry below the diagonal
 * is stored as its difference from the one in the row above. */
function unfold(table: Uint8Array, n: number): void {
  for (let p = 1; p < n; p++)
    for (let q = 0; q < p; q++) table[p * n + q] += table[(p - 1) * n + q];
  for (let rows = 0; rows < n; rows += BLOCK)
    for (let columns = 0; columns <= rows; columns += BLOCK)
      for (let p = rows; p < Math.min(rows + BLOCK, n); p++)
        for (let q = columns; q < Math.min(columns + BLOCK, p); q++)
          table[q * n + p] = table[p * n + q];
}

/** Route costs count in whole ticks: JavaScript converts fractions in and out of 32 bits. */
const TICKS = 4096;
/** Places wait for their turn by cost, an eighth of a second together. */
const WAIT = Math.log2(TICKS / 8);
const WAITS = 1 << 14;
/** Steps a danger weight is counted in. */
const WEIGHT = 8;
const UNREACHED = 2 ** 30;

/** Cheapest routes from one place past danger. */
export class SquadRoutes {
  private readonly cost: Int32Array;
  private readonly prev: Int32Array;
  private readonly weight: Int32Array;
  private readonly time: Int32Array;
  /** The places waiting at each cost, linked both ways. */
  private readonly head = new Int32Array(WAITS);
  private readonly after: Int32Array;
  private readonly before: Int32Array;

  constructor(private readonly map: SquadMap) {
    this.cost = new Int32Array(map.n);
    this.prev = new Int32Array(map.n);
    this.weight = new Int32Array(map.n);
    this.after = new Int32Array(map.n);
    this.before = new Int32Array(map.n);
    this.time = Int32Array.from(map.time, (t): number => Math.round(t * TICKS));
  }

  /** What the direct way to `goal` costs. */
  private direct(start: number, goal: number): number {
    const { map, time, weight } = this;
    if (!map.within(start, goal)) return UNREACHED;
    let sum = 0;
    for (let p = start; p !== goal;) {
      const e = map.step(p, goal);
      p = map.to[e];
      sum += (time[e] * weight[p]) >> WEIGHT;
    }
    return sum;
  }

  /** `danger` multiplies the time spent reaching a place. Stops once all goals are reached. */
  solve(start: number, danger: Float64Array, goals: Int32Array, count: number): void {
    const { cost, prev, weight, time, head, after, before, map } = this,
      { first, to, n } = map;
    cost.fill(UNREACHED);
    for (let p = 0; p < n; p++) weight[p] = (1 + CAUTION * danger[p]) * (1 << WEIGHT);
    // No best route costs more than the direct one.
    let limit = 0;
    for (let g = 0; g < count; g++) limit = Math.max(limit, this.direct(start, goals[g]));
    limit = Math.min(limit, (WAITS << WAIT) - 1);
    let last = 0;
    head[0] = start;
    after[start] = before[start] = NOWHERE;
    cost[start] = 0;
    for (let wait = 0; wait <= last; wait++) {
      for (let p = head[wait]; p !== NOWHERE; p = head[wait]) {
        head[wait] = after[p];
        if (after[p] !== NOWHERE) before[after[p]] = NOWHERE;
        after[p] = NOWHERE;
        const sofar = cost[p],
          end = first[p + 1];
        for (let e = first[p]; e < end; e++) {
          const q = to[e],
            next = sofar + (Math.imul(time[e], weight[q]) >> WEIGHT),
            old = cost[q];
          if (next >= old || next > limit) continue;
          if (old !== UNREACHED) {
            // It may still be waiting at its old cost.
            if (before[q] !== NOWHERE) after[before[q]] = after[q];
            else if (head[old >> WAIT] === q) head[old >> WAIT] = after[q];
            if (after[q] !== NOWHERE) before[after[q]] = before[q];
          }
          cost[q] = next;
          prev[q] = p;
          const at = next >> WAIT;
          while (last < at) head[++last] = NOWHERE;
          after[q] = head[at];
          before[q] = NOWHERE;
          if (head[at] !== NOWHERE) before[head[at]] = q;
          head[at] = q;
        }
      }
      let done = true;
      for (let g = 0; g < count; g++) done &&= cost[goals[g]] >> WAIT <= wait;
      if (done) return;
    }
  }

  /** The way from `start` to `goal`, the next place last; false when it is out of reach. */
  path(start: number, goal: number, out: number[]): boolean {
    out.length = 0;
    if (this.cost[goal] === UNREACHED) return false;
    for (let p = goal; p !== start; p = this.prev[p]) out.push(p);
    return true;
  }
}
