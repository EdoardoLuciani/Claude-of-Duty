/**
 * The bandaging performance as tracks over authored seconds. Positions are in camera space, so the
 * framing does not depend on the weapon; `held-bandage.ts` turns them into two arms and a strip.
 */

/** Seconds the tracks span; gameplay's hold is stretched over them. */
export const HEAL_SECONDS = 3;

/** The gun has dropped out of view, and the arms take over. */
export const GUN_DOWN = 0.14;
/** The dressing hits the wound, and the pad stays on it. */
export const SLAP = 0.74;
/** The strip is hauled tight. */
export const CINCH = 2.05;
/** The closure bar goes down, and the hand lets go of it. */
export const PRESS = 2.48;
/** The pouch stays between the teeth while the dressing is ripped out. */
export const RIP = 0.4;

/** Beats with a sound and a jolt, in authored seconds. */
export const HEAL_BEATS = [
  { at: RIP, name: 'heal:rip' },
  { at: SLAP, name: 'heal:slap' },
  { at: 1.08, name: 'heal:wrap' },
  { at: 1.62, name: 'heal:wrap' },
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

// ---- left arm: presents the wound, takes the hits, tests the fist ------

/** Elbow. */
export const LEFT_ELBOW = new Track([
  [0.14, -0.29, -0.4, -0.28],
  [0.31, -0.25, -0.18, -0.35],
  [0.46, -0.24, -0.15, -0.36],
  [0.72, -0.24, -0.158, -0.36],
  [0.775, -0.243, -0.186, -0.357],
  [0.92, -0.24, -0.16, -0.36],
  [2.0, -0.24, -0.155, -0.36],
  [2.14, -0.222, -0.146, -0.378],
  [2.3, -0.232, -0.15, -0.37],
  [2.46, -0.24, -0.154, -0.36],
  [2.52, -0.243, -0.178, -0.357],
  [2.64, -0.24, -0.15, -0.36],
  [2.79, -0.24, -0.148, -0.357],
  [3.0, -0.3, -0.56, -0.26],
]);
/** Direction from elbow to wrist. */
export const LEFT_AIM = new Track([
  [0.14, 0.76, -0.2, -0.55],
  [0.31, 0.93, 0.27, -0.22],
  [0.46, 0.97, 0.165, -0.13],
  [0.72, 0.97, 0.145, -0.13],
  [0.775, 0.97, 0.08, -0.11],
  [0.92, 0.97, 0.155, -0.13],
  [2.0, 0.97, 0.145, -0.13],
  [2.14, 0.95, 0.22, -0.06],
  [2.3, 0.97, 0.17, -0.1],
  [2.46, 0.97, 0.145, -0.13],
  [2.52, 0.97, 0.09, -0.11],
  [2.66, 0.95, 0.22, -0.15],
  [2.79, 0.94, 0.25, -0.17],
  [3.0, 0.8, -0.25, -0.5],
]);
/** Turn of the forearm that brings the back of the hand towards the eye. */
export const LEFT_ROLL = new Track([
  [0.14, 0.1],
  [0.5, 0.86],
  [0.72, 0.8],
  [0.79, 0.66],
  [0.95, 0.8],
  [2.02, 0.78],
  [2.14, 0.98],
  [2.34, 0.82],
  [2.5, 0.7],
  [2.64, 0.86],
  [2.8, 1.1],
]);
/** Wrist flexion; negative bends the hand back. */
export const LEFT_WRIST = new Track([
  [0.14, 0.35],
  [0.5, 0.1],
  [0.72, 0.12],
  [0.79, -0.42],
  [1.0, 0.16],
  [2.02, 0.1],
  [2.14, 0.34],
  [2.42, 0.12],
  [2.5, -0.12],
  [2.62, -0.2],
  [2.74, 0.24],
  [3.0, 0.3],
]);

// ---- right hand: free moves around the winding -------------------------

export const RIGHT_HAND = new Track([
  [0.14, 0.17, -0.34, -0.2],
  [0.27, 0.135, -0.135, -0.235],
  [0.38, 0.128, -0.125, -0.23],
  [0.42, 0.142, -0.13, -0.235],
  [0.5, 0.26, -0.085, -0.32],
  [0.6, 0.265, 0.015, -0.36],
  [0.7, 0.16, -0.01, -0.35],
  [PRESS, 0.13, -0.01, -0.33],
  [2.6, 0.17, 0.02, -0.33],
  [2.76, 0.27, -0.13, -0.24],
  [2.95, 0.32, -0.5, -0.12],
]);
export const RIGHT_FINGERS = new Track([
  [0.14, -0.6, 0.7, -0.2],
  [0.3, -0.95, 0.12, 0.22],
  [0.42, -0.95, 0.1, 0.2],
  [0.5, -0.8, 0.5, -0.35],
  [0.62, -0.84, 0.1, -0.5],
  [0.74, -0.9, -0.35, -0.2],
  [2.5, -0.9, -0.3, -0.2],
  [2.62, -0.9, 0.05, -0.35],
  [2.8, -0.8, 0.3, -0.5],
]);
export const RIGHT_BACK = new Track([
  [0.14, 0.2, 0.5, -0.8],
  [0.3, 0.05, 0.75, -0.65],
  [0.42, 0.05, 0.8, -0.6],
  [0.5, 0.35, 0.8, -0.45],
  [0.74, -0.2, 0.85, -0.45],
  [2.5, -0.2, 0.85, -0.45],
  [2.8, 0.1, 0.9, -0.3],
]);
/** 0 on the free tracks, 1 riding the strip. It arrives at full speed: that is the slap. */
export const RIGHT_RIDE = new Track([
  [0.56, 0],
  [0.66, 0.3],
  [0.735, 0.97],
  [SLAP, 1],
  [2.55, 1],
  [2.68, 0],
]);

// ---- the strip ---------------------------------------------------------

/** Share of the cloth laid: quick over the far side, slower where the hand comes round and pulls. */
export const FEED = new Track([
  [0.86, 0],
  [1.0, 0.09],
  [1.22, 0.33],
  [1.34, 0.42],
  [1.44, 0.5],
  [1.72, 0.76],
  [1.92, 0.865],
  [2.04, 0.885],
  [2.28, 0.885],
  [2.36, 0.93],
  [PRESS, 1],
]);
/** Free cloth between the arm and the roll (m). */
export const REACH = new Track([
  [0.86, 0.004],
  [0.98, 0.05],
  [1.1, 0.05],
  [1.21, 0.078],
  [1.33, 0.092],
  [1.45, 0.055],
  [1.66, 0.052],
  [1.8, 0.076],
  [1.92, 0.078],
  [2.03, 0.066],
  [2.14, 0.128],
  [2.27, 0.12],
  [2.38, 0.08],
  [PRESS, 0.002],
]);
/** The last pull also hauls the roll along the arm, towards the player's right (m). */
export const HAUL = new Track([
  [1.96, 0],
  [2.14, 0.075],
  [2.27, 0.07],
  [2.42, 0],
]);
/** Pull on the cloth: straightens the strip, tugs the arm along and closes the laps. */
export const TENSION = new Track([
  [0.86, 0.2],
  [1.0, 0.55],
  [1.22, 0.5],
  [1.33, 0.9],
  [1.46, 0.5],
  [1.74, 0.45],
  [1.92, 0.75],
  [2.03, 0.6],
  [2.12, 1],
  [2.27, 1],
  [2.4, 0.7],
]);
/** How loose the laid laps still sit, 0..1. */
export const LOOSE = new Track([
  [0.86, 1],
  [1.33, 0.75],
  [2.03, 0.85],
  [2.14, 0],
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
  [0.45, 0.62],
  [0.74, 1.05],
]);
export const SOAK = new Track([
  [SLAP, 0],
  [0.9, 0.36],
  [2.03, 0.62],
  [2.2, 0.86],
  [3.0, 1],
]);

/** Finger poses and how long each takes to close, from its start on. */
export const LEFT_POSES = [
  { at: 0, pose: 'bandageFist', ease: 0.2 },
  { at: 0.745, pose: 'woundSplay', ease: 0.07 },
  { at: 0.88, pose: 'bandageFist', ease: 0.22 },
  { at: 2.56, pose: 'woundStretch', ease: 0.11 },
  { at: 2.7, pose: 'bandageFist', ease: 0.13 },
] as const;
export const RIGHT_POSES = [
  { at: 0, pose: 'dressing', ease: 0.08 },
  { at: 0.72, pose: 'dressingPress', ease: 0.05 },
  { at: 0.84, pose: 'dressing', ease: 0.1 },
  { at: 1.6, pose: 'dressingTight', ease: 0.4 },
  { at: 2.4, pose: 'dressingPress', ease: 0.09 },
  { at: 2.58, pose: 'open', ease: 0.12 },
] as const;
