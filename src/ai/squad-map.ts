/**
 * What learned squads know about the map: places to stand, travel times between them and how
 * much of a body can be seen from one to another, plus the trained network's weights.
 * Written by tools/export-squad-arena.ts --game.
 */
import * as THREE from 'three';

import type { PhysicsSystem } from '../physics/index.ts';

export const HIDDEN = 64;
/** Inputs describing the situation, and one option (tools/squad-lab/src/sim.rs). */
export const CONTEXT = 31;
export const OPTION = 33;
export const SQUAD_WEIGHTS =
  (CONTEXT + 1) * HIDDEN + (OPTION + 1) * HIDDEN + 2 * (HIDDEN + 1) * HIDDEN + HIDDEN + 1;
/** Visible places that count as fully open (tools/squad-lab/src/arena.rs). */
const OPEN_PLACES = 1500;
const CELL = 1.5;

export type Stance = 0 | 1;
export const NOWHERE = -1;

export class SquadMap {
  readonly n: number;
  readonly pos: Float32Array;
  readonly inside: Uint8Array;
  readonly weights: Float32Array;
  /** Neighbours of place p are `to[first[p]]` up to `to[first[p + 1]]`. */
  readonly first: Uint32Array;
  readonly to: Uint32Array;
  readonly time: Float32Array;
  readonly ladder: Uint8Array;
  /** Two bits per eye and body stance: visible samples of the body. */
  private readonly exposure: Uint8Array;
  /** Tenths of a second at a run. */
  private readonly travelTimes: Uint8Array;
  readonly near: number[][];
  readonly open: Float32Array;
  /** Danger weight of a visible body at each distance, by whole metre. */
  private readonly fade = Float32Array.from(
    { length: 256 },
    (_, d): number => 1 / (1 + (d / 25) ** 2)
  );
  private readonly cells = new Map<number, number[]>();

  constructor(buffer: ArrayBuffer) {
    const [n, m, weights] = new Uint32Array(buffer, 0, 3);
    let at = 12;
    const take = <T>(
      View: new (b: ArrayBuffer, o: number, l: number) => T,
      count: number,
      size: number
    ): T => {
      const view = new View(buffer, at, count);
      at += count * size;
      return view;
    };
    this.n = n;
    this.pos = take(Float32Array, n * 3, 4);
    const ends = take(Uint32Array, m * 2, 4);
    const times = take(Float32Array, m, 4);
    this.weights = take(Float32Array, weights, 4);
    const ladders = take(Uint8Array, m, 1);
    this.inside = take(Uint8Array, n, 1);
    this.exposure = take(Uint8Array, n * n, 1);
    this.travelTimes = take(Uint8Array, n * n, 1);

    this.first = new Uint32Array(n + 1);
    for (const p of ends) this.first[p + 1]++;
    for (let p = 0; p < n; p++) this.first[p + 1] += this.first[p];
    const next = this.first.slice();
    this.to = new Uint32Array(m * 2);
    this.time = new Float32Array(m * 2);
    this.ladder = new Uint8Array(m * 2);
    for (let e = 0; e < m; e++)
      for (let side = 0; side < 2; side++) {
        const slot = next[ends[e * 2 + side]]++;
        this.to[slot] = ends[e * 2 + 1 - side];
        this.time[slot] = times[e];
        this.ladder[slot] = ladders[e];
      }
    this.near = Array.from({ length: n }, (): number[] => []);
    this.open = new Float32Array(n);
    for (let p = 0; p < n; p++) {
      let seen = 0;
      for (let q = 0; q < n; q++) {
        if (q !== p && this.travelTimes[p * n + q] < 22) this.near[p].push(q);
        if (this.exposure[p * n + q] & 3) seen++;
      }
      this.open[p] = seen / OPEN_PLACES;
      const key = this.cell(this.pos[p * 3], this.pos[p * 3 + 2]);
      this.cells.getOrInsertComputed(key, (): number[] => []).push(p);
    }
  }

  static async load(url: string): Promise<SquadMap> {
    const response = await fetch(url);
    if (!response.ok || !response.body)
      throw new Error(`[ai] ${url} is missing: run tools/build-assets.ts`);
    return new SquadMap(
      await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
    );
  }

  private cell(x: number, z: number): number {
    return (Math.floor(x / CELL) + 512) * 1024 + Math.floor(z / CELL) + 512;
  }

  distance(p: number, q: number): number {
    const { pos } = this;
    return Math.hypot(
      pos[p * 3] - pos[q * 3],
      pos[p * 3 + 1] - pos[q * 3 + 1],
      pos[p * 3 + 2] - pos[q * 3 + 2]
    );
  }
  /** Seconds from p to q at a run, 25.5 at most. */
  travel(p: number, q: number): number {
    return this.travelTimes[p * this.n + q] / 10;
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

/** Cheapest routes from one place. */
export class SquadRoutes {
  private readonly cost: Float32Array;
  private readonly prev: Int32Array;
  /** Places by cost, an eighth of a second each. Kept between searches, `sizes` says how full. */
  private readonly buckets: number[][] = [];
  private readonly sizes: number[] = [];

  constructor(private readonly map: SquadMap) {
    this.cost = new Float32Array(map.n);
    this.prev = new Int32Array(map.n);
  }

  /** `danger` multiplies the time spent reaching a place. Stops once all goals are reached. */
  solve(
    start: number,
    danger: Float32Array | null,
    caution: number,
    goals: readonly number[]
  ): void {
    const { cost, prev, buckets, sizes, map } = this;
    cost.fill(Infinity);
    prev.fill(NOWHERE);
    sizes.fill(0);
    let furthest = 0;
    const queue = (p: number, at: number): void => {
      cost[p] = at;
      const slot = Math.floor(at * 8);
      while (buckets.length <= slot) sizes[buckets.push([]) - 1] = 0;
      buckets[slot][sizes[slot]++] = p;
      if (slot > furthest) furthest = slot;
    };
    queue(start, 0);
    for (let b = 0; b <= furthest; b++) {
      for (let i = 0; i < sizes[b]; i++) {
        const p = buckets[b][i];
        // Queued again since, at a lower cost.
        if (Math.floor(cost[p] * 8) < b) continue;
        for (let e = map.first[p]; e < map.first[p + 1]; e++) {
          const q = map.to[e];
          const next = cost[p] + map.time[e] * (danger ? 1 + caution * danger[q] : 1);
          if (next >= cost[q]) continue;
          prev[q] = p;
          queue(q, next);
        }
      }
      if (goals.every((g): boolean => cost[g] * 8 < b)) return;
    }
  }

  /** Places after `start` up to `goal`; false when it is out of reach. */
  path(start: number, goal: number, out: number[]): boolean {
    out.length = 0;
    for (let p = goal; p !== start; p = this.prev[p]) {
      if (p === NOWHERE) {
        out.length = 0;
        return false;
      }
      out.push(p);
    }
    out.reverse();
    return true;
  }
}
