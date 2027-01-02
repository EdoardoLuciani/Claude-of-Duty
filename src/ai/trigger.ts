/** A soldier's rifle: its pace, its magazine and how far the aim is off. The game and training
 * (tools/squad-lab) share these rules. */
import { RIFLE } from './tuning.ts';

export class Trigger {
  ammo: number = RIFLE.magazine;
  /** Seconds until the next round can go. */
  cooldown: number = 0;
  /** Radians the aim is off by recent shots and by moving. */
  sway: number = 0;

  /** `dt` seconds pass for a soldier moving at `speed`. */
  pass(dt: number, speed: number): void {
    this.cooldown -= dt;
    this.sway = Math.max(speed * RIFLE.moveSway, this.sway * Math.exp(-dt / RIFLE.settle));
  }

  /** Change an empty magazine: the seconds that takes, or 0 when there are rounds left. */
  reload(): number {
    if (this.ammo > 0) return 0;
    this.ammo = RIFLE.magazine;
    return RIFLE.reload;
  }

  /** A round went, `dt` seconds into which its turn came up. */
  fired(dt: number): void {
    // What is left of a cooldown that ran out within this frame carries over, so the pace does not
    // depend on the frame rate. Longer waits do not bank rounds.
    this.cooldown = 1 / RIFLE.rate + (this.cooldown > -dt ? this.cooldown : 0);
    this.sway += RIFLE.kick;
    this.ammo--;
  }

  /** Error of the next round, 1-sigma radians. */
  get spread(): number {
    return RIFLE.spread + this.sway;
  }
}
