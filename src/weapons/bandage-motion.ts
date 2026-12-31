import { Vector3 } from 'three';

import type { HealCue } from '../audio/healing.ts';

/**
 * The bandaging performance as tracks over authored seconds. Positions are in camera space, so the
 * framing does not depend on the weapon; `held-bandage.ts` turns them into two arms and a strip.
 */

/** Seconds the tracks span; gameplay's hold is stretched over them. */
export const HEAL_SECONDS = 3;

/** The gun has dropped out of view, and the arms take over. */
export const GUN_DOWN = 0.14;
/** The pad has been laid on the wound, and stays there. */
export const PLACE = 0.84;
/** The hand sets off round the arm. */
const WIND = 1.04;
/** The strip is drawn tight. */
const CINCH = 2.12;
/** The closure bar goes down, and the hand lets go of it. */
export const PRESS = 2.56;

/** Beats with a sound, in authored seconds. Each leads its contact by the swell of its sound. */
export const HEAL_BEATS: readonly { at: number; name: HealCue }[] = [
  { at: 0, name: 'heal:stow' },
  { at: 0.15, name: 'heal:bring' },
  { at: 0.72, name: 'heal:place' },
  { at: 0.98, name: 'heal:wrap' },
  { at: 1.48, name: 'heal:overlap' },
  { at: CINCH - 0.07, name: 'heal:cinch' },
  { at: 2.26, name: 'heal:lay' },
  { at: PRESS - 0.07, name: 'heal:press' },
  { at: 2.68, name: 'heal:leave' },
];

/** Keyed curve through `[time, ...values]` rows. Slopes never overshoot a key, so holds stay still. */
export class Track {
  private readonly times: Float64Array;
  private readonly values: Float64Array;
  private readonly slopes: Float64Array;
  private readonly size: number;

  constructor(rows: readonly (readonly number[])[]) {
    const n = rows.length;
    const size = (this.size = rows[0].length - 1);
    this.times = Float64Array.from(rows, (row): number => row[0]);
    this.values = Float64Array.from(rows.flatMap((row): number[] => row.slice(1)));
    this.slopes = new Float64Array(n * size);
    for (let i = 1; i < n - 1; i++)
      for (let c = 0; c < size; c++) {
        const before = this.times[i] - this.times[i - 1];
        const after = this.times[i + 1] - this.times[i];
        const a = (rows[i][c + 1] - rows[i - 1][c + 1]) / before;
        const b = (rows[i + 1][c + 1] - rows[i][c + 1]) / after;
        if (a * b <= 0) continue;
        const wa = 2 * after + before;
        const wb = after + 2 * before;
        this.slopes[i * size + c] = (wa + wb) / (wa / a + wb / b);
      }
  }

  /** Channel `c` at time `t`, held past either end. */
  at(t: number, c = 0): number {
    const { times, values, slopes, size } = this;
    const last = times.length - 1;
    if (t <= times[0]) return values[c];
    if (t >= times[last]) return values[last * size + c];
    let i = 0;
    while (times[i + 1] < t) i++;
    const span = times[i + 1] - times[i];
    const u = (t - times[i]) / span;
    const a = i * size + c;
    const b = a + size;
    const u2 = u * u;
    const u3 = u2 * u;
    return (
      (2 * u3 - 3 * u2 + 1) * values[a] +
      (u3 - 2 * u2 + u) * span * slopes[a] +
      (3 * u2 - 2 * u3) * values[b] +
      (u3 - u2) * span * slopes[b]
    );
  }
}

// ---- left arm: presents the wound and holds still for it ---------------

/** Elbow. */
export const LEFT_ELBOW = new Track([
  [GUN_DOWN, -0.29, -0.38, -0.25],
  [0.4, -0.245, -0.134, -0.33],
  [0.54, -0.24, -0.125, -0.335],
  [0.72, -0.24, -0.125, -0.335],
  [0.86, -0.241, -0.137, -0.334],
  [1.0, -0.241, -0.14, -0.334],
  [1.14, -0.24, -0.127, -0.335],
  [2.02, -0.24, -0.125, -0.335],
  [2.3, -0.254, -0.119, -0.337],
  [2.5, -0.241, -0.126, -0.335],
  [2.64, -0.241, -0.14, -0.334],
  [2.74, -0.24, -0.13, -0.333],
  [3.0, -0.26, -0.24, -0.32],
]);
/** Direction from elbow to wrist. */
export const LEFT_AIM = new Track([
  [GUN_DOWN, 0.8, -0.2, -0.35],
  [0.4, 0.96, 0.18, 0.02],
  [0.54, 0.97, 0.14, 0.06],
  [0.72, 0.97, 0.14, 0.06],
  [0.86, 0.97, 0.115, 0.065],
  [1.0, 0.97, 0.11, 0.065],
  [1.14, 0.97, 0.14, 0.06],
  [2.02, 0.97, 0.14, 0.06],
  [2.3, 0.965, 0.175, 0.08],
  [2.5, 0.97, 0.142, 0.06],
  [2.64, 0.97, 0.112, 0.065],
  [2.76, 0.965, 0.14, 0.05],
  [3.0, 0.95, 0, -0.08],
]);
/** Turn of the forearm that brings the back of the hand towards the eye. */
export const LEFT_ROLL = new Track([
  [GUN_DOWN, 0.1],
  [0.54, 0.82],
  [0.74, 0.8],
  [0.88, 0.75],
  [1.14, 0.8],
  [2.02, 0.78],
  [2.3, 0.9],
  [2.5, 0.8],
  [2.64, 0.76],
  [2.84, 0.9],
]);
/** Wrist flexion; negative bends the hand back. */
export const LEFT_WRIST = new Track([
  [GUN_DOWN, 0.35],
  [0.54, 0.1],
  [0.8, 0.12],
  [0.94, 0.02],
  [1.14, 0.14],
  [2.08, 0.1],
  [2.36, 0.24],
  [2.6, 0.1],
  [2.8, 0.06],
  [3.0, 0.25],
]);

// ---- right hand: free moves around the winding -------------------------

/** Up from below with the dressing, and to a stop over the wound. */
export const RIGHT_HAND = new Track([
  [GUN_DOWN, 0.3, -0.36, -0.2],
  [0.32, 0.2, 0, -0.3],
  [0.44, 0.13, 0.06, -0.335],
  [0.6, 0.11, 0.03, -0.335],
  [2.6, 0.086, -0.028, -0.308],
  [2.68, 0.086, -0.04, -0.307],
  [2.75, 0.105, -0.022, -0.3],
  [3.0, 0.23, -0.225, -0.26],
]);
/** Direction of the hand and forearm, which stay in line, and of the back of the hand. They hold
 * still from the first touch to the last: a bandaging hand travels around the arm, it never turns. */
export const RIGHT_FINGERS = new Track([
  [GUN_DOWN, -0.9, 0.3, -0.35],
  [0.44, -0.97, -0.06, -0.2],
  [2.72, -0.97, -0.06, -0.2],
  [3.0, -0.92, 0.2, -0.35],
]);
export const RIGHT_BACK = new Vector3(0, 0.86, -0.5);
/** 0 on the free tracks, 1 riding the strip. Both ends are at rest, so the pad is laid down. */
export const RIGHT_RIDE = new Track([
  [0.42, 0],
  [PLACE, 1],
  [PRESS, 1],
  [2.66, 0],
]);

// ---- the strip ---------------------------------------------------------

/** Share of the cloth laid: quick over the far side, slower where the hand comes round and pulls. */
export const FEED = new Track([
  [WIND, 0],
  [1.17, 0.09],
  [1.37, 0.33],
  [1.48, 0.42],
  [1.57, 0.5],
  [1.82, 0.76],
  [2.0, 0.865],
  [2.1, 0.888],
  [2.3, 0.905],
  [PRESS, 1],
]);
/** Free cloth between the arm and the roll (m). */
export const REACH = new Track([
  [WIND, 0.004],
  [1.16, 0.055],
  [1.28, 0.102],
  [1.36, 0.1],
  [1.47, 0.066],
  [1.56, 0.045],
  [1.68, 0.082],
  [1.8, 0.106],
  [1.92, 0.092],
  [2.06, 0.066],
  [2.3, 0.074],
  [PRESS, 0.002],
]);
/** The last pull also hauls the roll along the arm, towards the player's right (m). */
export const HAUL = new Track([
  [2.02, 0],
  [2.3, 0.03],
  [PRESS, 0],
]);
/** Pull on the cloth: straightens the strip, tugs the arm along and closes the laps. */
export const TENSION = new Track([
  [PLACE, 0],
  [WIND, 0.2],
  [1.17, 0.6],
  [1.37, 0.55],
  [1.47, 0.9],
  [1.58, 0.55],
  [1.84, 0.55],
  [2.0, 0.8],
  [2.08, 0.75],
  [2.24, 1],
  [2.32, 1],
  [2.48, 0.6],
  [2.66, 0],
]);
/** How loose the laid laps still sit, 0..1. */
export const LOOSE = new Track([
  [WIND, 1],
  [1.47, 0.75],
  [2.08, 0.85],
  [2.28, 0],
]);

export const BLEED = new Track([
  [GUN_DOWN, 0.12],
  [0.5, 0.62],
  [PLACE, 1.05],
]);
export const SOAK = new Track([
  [0.76, 0],
  [1.04, 0.36],
  [2.1, 0.62],
  [2.36, 0.86],
  [3.0, 1],
]);

/** Finger poses and how long each takes to close, from its start on. */
export const LEFT_POSES = [
  { at: 0, pose: 'bandageFist', ease: 0.25 },
  { at: 2.6, pose: 'woundRelease', ease: 0.3 },
] as const;
export const RIGHT_POSES = [
  { at: 0, pose: 'dressing', ease: 0.08 },
  { at: 1.6, pose: 'dressingThin', ease: 0.5 },
  { at: 2.48, pose: 'dressingPress', ease: 0.14 },
] as const;
