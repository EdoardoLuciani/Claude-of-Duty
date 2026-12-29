// The sun sets near 19.71 and rises near 4.29: eight active minutes of the first day's
// light, then a five-minute night.
export const CLOCK = Object.freeze({
  startHour: 16.5,
  dayHoursPerSecond: 3.21 / 480,
  nightHoursPerSecond: 8.58 / 300,
});
export const SKY_REBAKE_COS = Math.cos((0.35 * Math.PI) / 180);
