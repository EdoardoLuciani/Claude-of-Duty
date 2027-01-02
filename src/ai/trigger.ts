/** What a soldier's rifle does between the order to fire and the round: bursts, pace, recoil and how
 * steady it is held. The game and training (tools/squad-lab) share these rules. */
import type { Rng } from '../core/rng.ts';
import { COMBAT, type FireStyle, type VariantName } from './tuning.ts';

/** What widens a round's spread, each as 1-sigma radians. */
export type Spread = {
  settled: number;
  recoil: number;
  suppression: number;
  movement: number;
};
export const total = ({ settled, recoil, suppression, movement }: Spread): number =>
  settled + recoil + suppression + movement;

export class Trigger {
  readonly fireRate: number;
  private readonly reloadTime: number;
  style: FireStyle = COMBAT;
  burstLeft: number = 0;
  fireCooldown: number = 0;
  burstCooldown: number;
  ammo: number = COMBAT.magSize;
  /** Recoil built up by recent rounds. */
  kick: number = 0;
  /** 1 at firing pace, less on first sight of the player, falling to 0 as the soldier settles. */
  unsteady: number = 0;

  constructor(variant: VariantName, rng: Pick<Rng, 'range'>) {
    const irregular = variant === 'irregular';
    this.fireRate = irregular ? COMBAT.fireRateIrregular : COMBAT.fireRate;
    this.reloadTime = irregular ? COMBAT.reloadIrregular : COMBAT.reload;
    this.burstCooldown = rng.range(COMBAT.firstBurstMin, COMBAT.firstBurstMax);
  }

  /** `dt` seconds pass for a soldier moving at `speed`. */
  pass(dt: number, speed: number): void {
    this.fireCooldown -= dt;
    this.burstCooldown -= dt;
    this.kick *= Math.exp(-dt / COMBAT.kickTime);
    this.unsteady = Math.max(
      Math.min(1, speed / COMBAT.firingSpeed),
      this.unsteady - dt / COMBAT.settleTime
    );
  }

  /** The player came into view: the aim takes a moment to settle. */
  startle(): void {
    this.unsteady = Math.max(this.unsteady, COMBAT.firstSight);
  }

  /** Change an empty magazine: the seconds that takes, or 0 when there are rounds left. */
  reload(): number {
    if (this.ammo > 0) return 0;
    this.ammo = COMBAT.magSize;
    return this.reloadTime;
  }

  /** Whether a round goes now, starting the next burst when it is time for one. */
  due(suppression: number, rng: Pick<Rng, 'int' | 'range'>): boolean {
    if (this.burstLeft <= 0) {
      if (this.burstCooldown > 0) return false;
      const { burstMin, burstMax, burstGapMin, burstGapMax } = this.style;
      this.burstLeft = rng.int(burstMin, burstMax);
      this.burstCooldown =
        rng.range(burstGapMin, burstGapMax) + suppression * COMBAT.burstGapSuppress;
    }
    return this.fireCooldown <= 0;
  }

  /** A round went, `dt` seconds into which its turn came up. */
  fired(dt: number): void {
    // Overshoot of a cooldown that ran out during this frame carries into the
    // next round, so cadence does not depend on frame rate. Older idle time
    // (a burst gap, a block, a reload) does not bank rounds.
    const carry = this.fireCooldown > -dt ? this.fireCooldown : 0;
    this.fireCooldown = 1 / this.fireRate + carry;
    this.kick++;
    this.burstLeft--;
    this.ammo--;
  }

  spread(suppression: number): Spread {
    return {
      settled: COMBAT.spread * COMBAT.settledSpread,
      recoil: COMBAT.spread * this.kick ** 2 * COMBAT.kickSpread,
      suppression: COMBAT.spread * suppression * COMBAT.suppressSpread,
      movement: COMBAT.spread * this.unsteady * COMBAT.moveSpread,
    };
  }
}
