import { clamp01 } from '../core/math.ts';
import { ease, Pool } from './util.ts';

export const KILLFEED_CAPACITY = 6;

interface KillfeedRow {
  headshot: boolean;
  sequence: number;
  x: number;
  alpha: number;
}

/** The player's kills: six bounded rows, newest first. */
export class Killfeed {
  readonly pool = new Pool(KILLFEED_CAPACITY);
  readonly rows = Array.from({ length: KILLFEED_CAPACITY }, (): KillfeedRow => ({
    headshot: false,
    sequence: 0,
    x: 26,
    alpha: 0,
  }));
  private sequence = 0;
  push(headshot: boolean): (typeof this.pool.items)[number] {
    const it = this.pool.acquire();
    it.life = 5.6;
    const row = this.rows[it.i];
    row.headshot = headshot;
    row.sequence = ++this.sequence;
    return it;
  }
  update(dt: number): void {
    for (const it of this.pool.items) {
      if (!this.pool.advance(it, dt)) continue;
      const inT = clamp01(it.t / 0.16),
        outT = clamp01((it.t - (it.life - 0.45)) / 0.45),
        row = this.rows[it.i];
      row.x = Number(((1 - ease.outQuint(inT)) * 26).toFixed(2));
      row.alpha = Number((ease.outQuad(inT) * (1 - ease.inQuad(outT))).toFixed(3));
    }
  }
  clear(): void {
    this.pool.releaseAll();
  }
}
