/** Where a soldier can walk: map-aligned cells found at load by spreading out from the spawn points. */
import type { Vector3 } from 'three';

import type { PhysicsSystem } from '../physics/index.ts';

const CELL = 0.4;
/** What a soldier's controller fits through and climbs. */
export const BODY = {
  radius: 0.34,
  height: 1.78,
  stepHeight: 0.42,
  slopeLimit: (48 * Math.PI) / 180,
};
const SIDES = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;
/** Metres along each side of the blocks that are searched one by one. */
const BLOCK = 4;

interface Point {
  x: number;
  y: number;
  z: number;
}

export class Grid {
  /** Feet positions, three numbers a cell. */
  readonly at: number[] = [];
  /** Which block each cell belongs to, and how many there are. */
  readonly block: number[] = [];
  readonly blocks: number;
  /** A cell well inside each block. */
  readonly middle: readonly number[];
  /** Four neighbours a cell, or -1. */
  private readonly next: Int32Array;
  private readonly cells = new Map<number, number[]>();
  private readonly queue: Int32Array;

  /** `turn` is the map's rotation: cells line up with its walls. */
  constructor(
    private readonly phys: PhysicsSystem,
    from: Iterable<Point>,
    private readonly turn: { cos: number; sin: number }
  ) {
    const home: [number, number][] = [],
      next: number[] = [],
      blocks = new Map<string, number>();
    const add = (i: number, k: number, x: number, y: number, z: number): number => {
      const key = i * 4096 + k,
        here = this.cells.getOrInsertComputed(key, (): number[] => []),
        known = here.find((c): boolean => Math.abs(this.at[c * 3 + 1] - y) < 0.3);
      if (known !== undefined) return known;
      if (!this.fits(x, y, z)) return -1;
      const cell = home.push([i, k]) - 1;
      here.push(cell);
      this.at.push(x, y, z);
      next.push(-1, -1, -1, -1);
      const name = [x, y, z].map((v): number => Math.floor(v / BLOCK)).join();
      this.block.push(blocks.getOrInsert(name, blocks.size));
      return cell;
    };
    for (const { x, y, z } of from) {
      const [i, k] = this.key(x, z),
        [px, pz] = this.place(i, k),
        floor = this.floor(px, y, pz);
      if (!Number.isNaN(floor)) add(i, k, px, floor, pz);
    }
    for (let cell = 0; cell < home.length; cell++) {
      const [i, k] = home[cell];
      for (const [s, [di, dk]] of SIDES.entries()) {
        // Halfway must hold a soldier too, or thin walls and gaps would be walked through.
        const [mx, mz] = this.place(i + di / 2, k + dk / 2),
          half = this.floor(mx, this.at[cell * 3 + 1], mz);
        if (Number.isNaN(half) || !this.fits(mx, half, mz)) continue;
        const [x, z] = this.place(i + di, k + dk),
          y = this.floor(x, half, z);
        if (!Number.isNaN(y)) next[cell * 4 + s] = add(i + di, k + dk, x, y, z);
      }
    }
    this.blocks = blocks.size;
    const inside = Array.from(blocks, (): number[] => []);
    for (const [cell, b] of this.block.entries()) inside[b].push(cell);
    this.middle = inside.map((cells): number => cells[cells.length >> 1]);
    this.next = Int32Array.from(next);
    this.queue = new Int32Array(home.length);
  }

  get size(): number {
    return this.block.length;
  }

  private place(i: number, k: number): [number, number] {
    const { cos, sin } = this.turn;
    return [(cos * i + sin * k) * CELL, (cos * k - sin * i) * CELL];
  }
  private key(x: number, z: number): [number, number] {
    const { cos, sin } = this.turn;
    return [Math.round((cos * x - sin * z) / CELL), Math.round((sin * x + cos * z) / CELL)];
  }
  private floor(x: number, y: number, z: number): number {
    const { phys } = this,
      reach = BODY.stepHeight + 0.05,
      hit = phys.raycastCoords(x, y + reach, z, 0, -1, 0, 2 * reach, phys.MASK.WORLD);
    return hit.hit && hit.normal.y >= Math.cos(BODY.slopeLimit) ? hit.point.y : NaN;
  }
  private fits(x: number, y: number, z: number): boolean {
    const { staticWorld, MASK } = this.phys,
      r = BODY.radius * 0.85,
      low = y + BODY.stepHeight + 0.02 + r,
      high = y + BODY.height - r;
    return staticWorld.overlapCapsule(x, low, z, x, high, z, r, MASK.CHARACTER) === 0;
  }

  /** Where a cell is. */
  point(cell: number, out: Vector3): Vector3 {
    return out.fromArray(this.at, cell * 3);
  }

  /** The cell closest to a point, up to `reach` cells away, or -1. */
  cell({ x, y, z }: Point, reach = 2): number {
    const [i, k] = this.key(x, z);
    let best = -1,
      least = Infinity;
    for (let di = -reach; di <= reach; di++)
      for (let dk = -reach; dk <= reach; dk++)
        for (const c of this.cells.get((i + di) * 4096 + k + dk) ?? []) {
          const away = di * di + dk * dk + 9 * (this.at[c * 3 + 1] - y) ** 2;
          if (away < least) [best, least] = [c, away];
        }
    return best;
  }

  /** Steps to the nearest of `goals`, into `out`, from everywhere up to a little beyond the cells
   * in `from`; -1 from elsewhere. */
  spread(goals: readonly number[], from: readonly number[], out: Int32Array): void {
    const { next, queue } = this;
    out.fill(-1);
    let end = 0;
    for (const g of goals) {
      out[g] = 0;
      queue[end++] = g;
    }
    for (let i = 0, far = 0, last = Infinity; i < end; i++) {
      const steps = out[queue[i]];
      if (steps > last) break;
      if (steps > far) {
        far = steps;
        if (last === Infinity && from.every((c): boolean => out[c] >= 0)) last = steps + 15;
      }
      for (let s = 0, at = queue[i] * 4; s < 4; s++) {
        const to = next[at + s];
        if (to < 0 || out[to] >= 0) continue;
        out[to] = steps + 1;
        queue[end++] = to;
      }
    }
  }

  /** The cell a few steps from `cell` down the slope of `steps`. */
  ahead(cell: number, steps: Int32Array): number {
    for (let n = 0; n < 4; n++)
      for (let s = 0; s < 4; s++) {
        const to = this.next[cell * 4 + s];
        if (to < 0 || steps[to] >= steps[cell] || steps[to] < 0) continue;
        cell = to;
        break;
      }
    return cell;
  }
}
