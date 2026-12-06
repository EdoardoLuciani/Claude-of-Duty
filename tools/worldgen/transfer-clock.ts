import { HOURS } from '../../src/core/sky-transfer-grid.ts';
import { Celestial } from '../../src/sky/celestial.ts';

/** Samples of the authored sun path, concentrated near the two horizon crossings. */
export function sunClock(): { hours: Float32Array; directions: Float32Array } {
  const celestial = new Celestial();
  const hours = new Float32Array(HOURS),
    directions = new Float32Array(3 * HOURS);
  for (let h = 0; h < HOURS; h++) {
    const u = h / (HOURS - 1),
      hour = 4.15 + 15.7 * (u - (0.65 * Math.sin(2 * Math.PI * u)) / (2 * Math.PI));
    hours[h] = hour;
    const sun = celestial.setHour(hour).sun;
    sun
      .setY(Math.max(0.006, sun.y))
      .normalize()
      .toArray(directions, 3 * h);
  }
  return { hours, directions };
}
