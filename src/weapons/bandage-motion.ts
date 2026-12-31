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
/** The strip is drawn tight. */
const CINCH = 2.2;
/** The closure bar goes down, and the hand lets go of it. */
export const PRESS = 2.62;

/** Beats with a sound and a nudge of the view, in authored seconds. */
export const HEAL_BEATS = [
  { at: 0.78, name: 'heal:place' },
  { at: 1.3, name: 'heal:wrap' },
  { at: 1.81, name: 'heal:wrap' },
  { at: CINCH, name: 'heal:cinch' },
  { at: PRESS, name: 'heal:press' },
] as const;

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
  [0.14, -0.29, -0.4, -0.28],
  [0.4, -0.245, -0.162, -0.355],
  [0.56, -0.24, -0.155, -0.36],
  [0.78, -0.24, -0.155, -0.36],
  [0.96, -0.241, -0.163, -0.359],
  [1.2, -0.24, -0.157, -0.36],
  [2.16, -0.24, -0.155, -0.36],
  [2.34, -0.232, -0.151, -0.368],
  [2.5, -0.24, -0.154, -0.36],
  [2.63, -0.241, -0.16, -0.359],
  [2.84, -0.24, -0.154, -0.357],
  [3.0, -0.27, -0.33, -0.32],
]);
/** Direction from elbow to wrist. */
export const LEFT_AIM = new Track([
  [0.14, 0.76, -0.2, -0.55],
  [0.4, 0.95, 0.19, -0.17],
  [0.56, 0.97, 0.15, -0.13],
  [0.78, 0.97, 0.15, -0.13],
  [0.96, 0.97, 0.132, -0.125],
  [1.2, 0.97, 0.148, -0.13],
  [2.16, 0.97, 0.145, -0.13],
  [2.34, 0.96, 0.18, -0.1],
  [2.5, 0.97, 0.148, -0.13],
  [2.63, 0.97, 0.132, -0.125],
  [2.84, 0.955, 0.19, -0.15],
  [3.0, 0.88, -0.1, -0.36],
]);
/** Turn of the forearm that brings the back of the hand towards the eye. */
export const LEFT_ROLL = new Track([
  [0.14, 0.1],
  [0.56, 0.82],
  [0.8, 0.8],
  [0.96, 0.77],
  [1.2, 0.8],
  [2.16, 0.78],
  [2.34, 0.88],
  [2.5, 0.8],
  [2.63, 0.77],
  [2.82, 0.95],
]);
/** Wrist flexion; negative bends the hand back. */
export const LEFT_WRIST = new Track([
  [0.14, 0.35],
  [0.56, 0.1],
  [0.8, 0.12],
  [0.98, 0.02],
  [1.24, 0.14],
  [2.16, 0.1],
  [2.34, 0.22],
  [2.6, 0.1],
  [2.8, -0.02],
  [3.0, 0.3],
]);

// ---- right hand: free moves around the winding -------------------------

/** Up from below with the dressing, and to a stop over the wound. */
export const RIGHT_HAND = new Track([
  [0.14, 0.2, -0.36, -0.2],
  [0.34, 0.19, -0.05, -0.31],
  [0.5, 0.13, 0.03, -0.345],
  [PRESS, 0.13, 0.0, -0.33],
  [2.82, 0.18, 0.0, -0.32],
  [3.0, 0.25, -0.31, -0.24],
]);
export const RIGHT_FINGERS = new Track([
  [0.14, -0.7, 0.6, -0.3],
  [0.36, -0.88, 0.16, -0.4],
  [0.54, -0.92, -0.12, -0.3],
  [0.8, -0.93, -0.25, -0.2],
  [2.64, -0.9, -0.3, -0.2],
  [2.8, -0.9, -0.05, -0.3],
  [3.0, -0.8, 0.3, -0.5],
]);
export const RIGHT_BACK = new Track([
  [0.14, 0.2, 0.6, -0.75],
  [0.36, 0.1, 0.8, -0.55],
  [0.6, -0.1, 0.85, -0.45],
  [2.64, -0.2, 0.85, -0.45],
  [3.0, 0.1, 0.9, -0.3],
]);
/** 0 on the free tracks, 1 riding the strip. Both ends are at rest, so the pad is laid down. */
export const RIGHT_RIDE = new Track([
  [0.44, 0],
  [PLACE, 1],
  [2.66, 1],
  [2.86, 0],
]);

// ---- the strip ---------------------------------------------------------

/** Share of the cloth laid: quick over the far side, slower where the hand comes round and pulls. */
export const FEED = new Track([
  [1.12, 0],
  [1.25, 0.09],
  [1.45, 0.33],
  [1.56, 0.42],
  [1.65, 0.5],
  [1.9, 0.76],
  [2.08, 0.865],
  [2.19, 0.885],
  [2.42, 0.885],
  [2.5, 0.93],
  [PRESS, 1],
]);
/** Free cloth between the arm and the roll (m). */
export const REACH = new Track([
  [1.12, 0.004],
  [1.23, 0.05],
  [1.34, 0.05],
  [1.44, 0.078],
  [1.55, 0.092],
  [1.65, 0.055],
  [1.85, 0.052],
  [1.97, 0.076],
  [2.08, 0.078],
  [2.18, 0.066],
  [2.31, 0.1],
  [2.41, 0.096],
  [2.52, 0.08],
  [PRESS, 0.002],
]);
/** The last pull also hauls the roll along the arm, towards the player's right (m). */
export const HAUL = new Track([
  [2.12, 0],
  [2.31, 0.045],
  [2.41, 0.043],
  [2.56, 0],
]);
/** Pull on the cloth: straightens the strip, tugs the arm along and closes the laps. */
export const TENSION = new Track([
  [PLACE, 0],
  [1.12, 0.2],
  [1.25, 0.55],
  [1.45, 0.5],
  [1.55, 0.9],
  [1.66, 0.5],
  [1.92, 0.45],
  [2.08, 0.75],
  [2.18, 0.6],
  [2.27, 1],
  [2.41, 1],
  [2.54, 0.6],
  [2.74, 0],
]);
/** How loose the laid laps still sit, 0..1. */
export const LOOSE = new Track([
  [1.12, 1],
  [1.55, 0.75],
  [2.18, 0.85],
  [2.29, 0],
]);

/**
 * Turn of the right hand about its fingers over one orbit, -1..1, from over the arm (0) past the
 * far side (0.25) and beneath (0.5). It winds up slowly and flips back out of sight underneath.
 */
export const PRONATION = new Track([
  [0, -0.75],
  [0.25, 0],
  [0.45, 1],
  [0.6, 0.25],
  [0.76, -0.9],
  [0.86, -1],
  [1, -0.75],
]);

export const BLEED = new Track([
  [0.14, 0.12],
  [0.5, 0.62],
  [PLACE, 1.05],
]);
export const SOAK = new Track([
  [0.76, 0],
  [1.12, 0.36],
  [2.18, 0.62],
  [2.4, 0.86],
  [3.0, 1],
]);

/** Finger poses and how long each takes to close, from its start on. */
export const LEFT_POSES = [
  { at: 0, pose: 'bandageFist', ease: 0.25 },
  { at: 2.66, pose: 'woundStretch', ease: 0.16 },
] as const;
export const RIGHT_POSES = [
  { at: 0, pose: 'dressing', ease: 0.08 },
  { at: 1.78, pose: 'dressingTight', ease: 0.4 },
  { at: 2.5, pose: 'dressingPress', ease: 0.14 },
  { at: 2.7, pose: 'open', ease: 0.16 },
] as const;
