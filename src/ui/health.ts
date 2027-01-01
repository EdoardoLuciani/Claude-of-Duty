import { clamp01, damp } from '../core/math.ts';

export interface HealthState {
  health: number;
  maxHealth: number;
  armour: number;
  maxArmour: number;
}
/** Vitals animation state. */
export class HealthFx {
  hpShown = 1;
  armourShown = 0;
  armourFlash = 0;

  /** Plate flash when the player's armour absorbs damage. */
  onArmour(absorbed: number, plateBreak: boolean): void {
    this.armourFlash = Math.min(1, (plateBreak ? 0.85 : 0.3) + absorbed / 70);
  }

  update(dt: number, s: HealthState): void {
    const h = clamp01(s.health / s.maxHealth);
    // the bar chases the value so a burst reads as a slide, not a jump; the
    // numeral is the truth and updates immediately
    this.hpShown = damp(this.hpShown, h, 16, dt);
    const armour = Math.max(0, s.armour);
    this.armourShown = damp(this.armourShown, armour > 0 ? 1 : 0, 10, dt);
    if (this.armourShown > 0.01) this.armourFlash = Math.max(0, this.armourFlash - dt * 3.2);
  }
}
