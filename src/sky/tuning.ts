const START_HOUR = 16.5;
/** Where the celestial site puts sunset; sunrise mirrors it across midnight. */
const SUNSET_HOUR = 19.71;
// Eight active minutes of the first day's light, then a five-minute night.
export const CLOCK = Object.freeze({
  startHour: START_HOUR,
  dayHoursPerSecond: (SUNSET_HOUR - START_HOUR) / 480,
  nightHoursPerSecond: (2 * (24 - SUNSET_HOUR)) / 300,
});
export const SKY_REBAKE_COS = Math.cos((0.35 * Math.PI) / 180);
/** Lowest elevation in the sharp sky map, in radians. */
export const SKY_HORIZON = -0.1;
/** The map is redrawn a strip at a time, as clouds drift and the sun moves. */
export const SKY_STRIPS = { count: 8, seconds: 1 / 16 };
