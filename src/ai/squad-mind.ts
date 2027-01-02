/** One soldier's current choices and how fast a body carries them out. The game and training
 * (tools/squad-lab) share these rules. */
import { RUN_SPEED, type Stance } from './squad-map.ts';
import { CONTINUE, GRENADE, type Options, type Order, STAY } from './squad-options.ts';
import { SNEAK_PACE } from './tuning.ts';

/** Seconds between decisions. */
export const THINK = 0.25;
/** Radians a second a body turns. */
export const TURN = 6;
/** Metres a second a body moves. */
export const pace = (stance: Stance): number => RUN_SPEED * (stance ? SNEAK_PACE : 1);

export class Mind {
  order: Order = STAY;
  stance: Stance = 0;
  /** Whether to shoot when the player is in view. */
  shoot: boolean = false;
  /** Which way to look until then. */
  look: number = 0;
  /** Places still ahead, the next one last. */
  path: number[] = [];

  /** Take up option `i`; false when it changes nothing about where to go. */
  obey(options: Options, at: number, i: number): boolean {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only orders are stored there
    const order = options.order[i] as Order;
    this.stance = options.stance[i] ? 1 : 0;
    this.shoot = options.shoot[i] === 1;
    this.look = options.look[i];
    if (order === CONTINUE || order >= GRENADE) return false;
    this.order = order;
    this.path.length = 0;
    if (order !== STAY) options.way(at, order, options.dest[i], this.path);
    return true;
  }
}
