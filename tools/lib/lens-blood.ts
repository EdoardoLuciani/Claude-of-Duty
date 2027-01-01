import { clamp, clamp01, lerp, smoothstep, TAU } from '../../src/core/math.ts';
import type { Rng } from '../../src/core/rng.ts';
import { Noise } from '../../src/fx/noise.ts';

export const LENS_BLOOD_WIDTH = 1536;
export const LENS_BLOOD_HEIGHT = 864;

/** Part of the injury range over which one splat spreads from its core to its rim. */
const GROWTH = 0.14;
const ASPECT = LENS_BLOOD_WIDTH / LENS_BLOOD_HEIGHT;

/** A tapered capsule; equal ends make a drop. Lengths are in screen heights. */
interface Stroke {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  ra: number;
  rb: number;
}
interface Splat {
  strokes: Stroke[];
  /** Injury at which the core appears. */
  arrival: number;
  /** Depth of the thickest part, which wets first. */
  depth: number;
  /** How far neighbouring strokes flow together. */
  blend: number;
}

/** 0 at the screen centre, 1 at the middle of each edge, more in the corners. */
const rim = (x: number, y: number): number => Math.hypot((x / ASPECT) * 2 - 1, y * 2 - 1);

/**
 * Blood on the eye, thrown in from the screen's edges and clear of its centre.
 * RG: surface normal. B: thickness. A: the injury at which blood reaches the pixel; 255 never.
 */
export function buildLensBlood(rng: Rng): Uint8Array {
  const noise = new Noise(rng);
  const W = LENS_BLOOD_WIDTH,
    H = LENS_BLOOD_HEIGHT;
  const reach = new Float32Array(W * H).fill(1);
  const height = new Float32Array(W * H);

  const paint = ({ strokes, arrival, depth, blend }: Splat): void => {
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    for (const s of strokes) {
      const pad = Math.max(s.ra, s.rb) + blend + 0.012;
      x0 = Math.min(x0, s.ax - pad, s.bx - pad);
      y0 = Math.min(y0, s.ay - pad, s.by - pad);
      x1 = Math.max(x1, s.ax + pad, s.bx + pad);
      y1 = Math.max(y1, s.ay + pad, s.by + pad);
    }
    const px0 = clamp(Math.floor(x0 * H), 0, W),
      px1 = clamp(Math.ceil(x1 * H), 0, W),
      py0 = clamp(Math.floor(y0 * H), 0, H),
      py1 = clamp(Math.ceil(y1 * H), 0, H);
    const w = px1 - px0;
    if (w <= 0 || py1 <= py0) return;
    const field = new Float32Array(w * (py1 - py0)).fill(1);
    for (const s of strokes) {
      const pad = Math.max(s.ra, s.rb) + blend + 0.012;
      const sx0 = clamp(Math.floor((Math.min(s.ax, s.bx) - pad) * H), px0, px1),
        sx1 = clamp(Math.ceil((Math.max(s.ax, s.bx) + pad) * H), px0, px1),
        sy0 = clamp(Math.floor((Math.min(s.ay, s.by) - pad) * H), py0, py1),
        sy1 = clamp(Math.ceil((Math.max(s.ay, s.by) + pad) * H), py0, py1);
      const dx = s.bx - s.ax,
        dy = s.by - s.ay,
        len2 = dx * dx + dy * dy || 1;
      // Flow only joins strokes wide enough to hold together.
      const k = Math.min(blend, Math.max(s.ra, s.rb) * 1.4);
      for (let py = sy0; py < sy1; py++)
        for (let px = sx0; px < sx1; px++) {
          const x = (px + 0.5) / H,
            y = (py + 0.5) / H;
          const t = clamp01(((x - s.ax) * dx + (y - s.ay) * dy) / len2);
          const d =
            Math.hypot(x - s.ax - dx * t, y - s.ay - dy * t) - lerp(s.ra, s.rb, Math.pow(t, 0.7));
          const i = (py - py0) * w + px - px0;
          const e = Math.max(k - Math.abs(field[i] - d), 0) / k;
          field[i] = Math.min(field[i], d) - e * e * k * 0.25;
        }
    }
    for (let py = py0; py < py1; py++)
      for (let px = px0; px < px1; px++) {
        const raw = field[(py - py0) * w + px - px0];
        if (raw > 0.02) continue;
        const x = (px + 0.5) / H,
          y = (py + 0.5) / H;
        // Ragged rims on the big shapes; fine drops keep the roundness of surface tension.
        const rough = smoothstep(0.006, 0.03, depth);
        const ragged =
          (noise.fbm(x * 13, y * 13, 5) - 0.5) * 0.03 +
          (noise.fbm(x * 46, y * 46, 3) - 0.5) * 0.009;
        const d = raw + ragged * rough;
        const i = py * W + px;
        const inner = clamp01(-d / depth);
        reach[i] = Math.min(reach[i], arrival + GROWTH * (1 - inner) + Math.max(0, d) * H * 0.3);
        if (d >= 0) continue;
        // A rounded rim, then a film that pools unevenly: nearly bare here, opaque there.
        const bead = clamp01(-d / Math.min(0.011, depth));
        const film = 0.16 + 1.1 * smoothstep(0.34, 0.68, noise.warped(x * 6, y * 6, 1.1, 5));
        const thick = (1 - (1 - bead) ** 2) * lerp(0.55, film, rough);
        height[i] = Math.max(height[i], thick);
      }
  };

  /** Blood that lands nearer the centre arrives with worse injuries. */
  const arrivalAt = (x: number, y: number): number =>
    clamp(lerp(0.9, 0.1, smoothstep(0.72, 1.28, rim(x, y))) + rng.range(-0.1, 0.1), 0.05, 0.84);
  const clear = (x: number, y: number, limit: number): boolean => rim(x, y) > limit;

  // Splats thrown across each edge, denser towards the corners.
  const count = 38;
  for (let n = 0; n < count; n++) {
    // Walk the border so that no edge is left bare.
    const along = ((n + rng.range(-0.35, 0.35)) / count) * 2 * (ASPECT + 1);
    const s = (along + 2 * (ASPECT + 1)) % (2 * (ASPECT + 1));
    // A few land farther in, and only near death.
    const mortal = n % 5 === 2;
    const inset = mortal ? rng.range(0.06, 0.12) : rng.range(-0.035, 0.05);
    let x: number, y: number;
    if (s < ASPECT) [x, y] = [s, inset];
    else if (s < ASPECT + 1) [x, y] = [ASPECT - inset, s - ASPECT];
    else if (s < 2 * ASPECT + 1) [x, y] = [2 * ASPECT + 1 - s, 1 - inset];
    else [x, y] = [inset, 2 * ASPECT + 2 - s];
    const corner = smoothstep(1.0, 1.35, rim(x, y));
    const r = lerp(0.014, 0.046, Math.pow(rng.float(), 1.6)) * (1 + corner * 1.1);
    const inward = Math.atan2(0.5 - y, ASPECT / 2 - x) + rng.range(-0.7, 0.7);
    const arrival = mortal ? 0.89 : arrivalAt(x, y);
    const strokes: Stroke[] = [];
    const drop = (ax: number, ay: number, ra: number, bx = ax, by = ay, rb = ra): void => {
      if (clear(bx, by, 0.66)) strokes.push({ ax, ay, bx, by, ra, rb });
    };
    // Core: a few lobes that flow together.
    for (let i = 0; i < 6; i++) {
      const a = rng.range(0, TAU),
        d = r * rng.range(0, 1.1);
      drop(x + Math.cos(a) * d, y + Math.sin(a) * d, r * rng.range(0.45, 0.95));
    }
    // Fingers thrown out of the core, most of them along its flight, each ending in a bead.
    const fingers = rng.int(7, 13);
    for (let i = 0; i < fingers; i++) {
      const spread = rng.range(-1, 1);
      const a = inward + spread * Math.abs(spread) * 2.4;
      const reachOut = r * rng.range(1.3, 3.1) * (1 - Math.abs(spread) * 0.45);
      const ex = x + Math.cos(a) * reachOut,
        ey = y + Math.sin(a) * reachOut;
      drop(x + Math.cos(a) * r * 0.5, y + Math.sin(a) * r * 0.5, r * 0.3, ex, ey, r * 0.045);
      const bead = r * rng.range(0.07, 0.15);
      drop(ex, ey, bead, ex + Math.cos(a) * bead * 1.6, ey + Math.sin(a) * bead * 1.6, bead * 0.8);
    }
    paint({ strokes, arrival, depth: r * 0.7, blend: r * 0.35 });
    // Satellites: smaller and more stretched the farther they flew.
    for (let i = rng.int(40, 75); i > 0; i--) {
      const spread = rng.range(-1, 1);
      const a = inward + spread * Math.abs(spread) * 2.2;
      const far = Math.pow(rng.float(), 1.5);
      const d = r * (1.5 + far * 5.5);
      const sx = x + Math.cos(a) * d,
        sy = y + Math.sin(a) * d;
      if (!clear(sx, sy, 0.62)) continue;
      const size =
        Math.min(0.0075, r * lerp(0.17, 0.05, far)) * (0.16 + 1.1 * Math.pow(rng.float(), 2.2));
      const stretch = size * rng.range(0, 0.5 + far * 2.5);
      const tip: Stroke = {
        ax: sx,
        ay: sy,
        bx: sx + Math.cos(a) * stretch,
        by: sy + Math.sin(a) * stretch,
        ra: size,
        rb: size * 0.5,
      };
      paint({
        strokes: [tip],
        arrival: clamp(
          arrival + far * 0.12 + rng.range(-0.03, 0.05),
          0.05,
          Math.max(0.85, arrival)
        ),
        depth: size,
        blend: size,
      });
    }
    // Some of the upper splats are heavy enough to run.
    if (y < 0.72 && rng.float() < 0.28) {
      const run: Stroke[] = [];
      let rx = x + rng.range(-0.5, 0.5) * r,
        ry = y + r * 0.5;
      const width = r * rng.range(0.07, 0.12);
      const steps = rng.int(2, 9);
      for (let i = 0; i < steps; i++) {
        const nx = rx + rng.range(-0.0035, 0.0035),
          ny = ry + rng.range(0.012, 0.024);
        if (!clear(nx, ny, 0.72)) break;
        const end = i === steps - 1;
        run.push({ ax: rx, ay: ry, bx: nx, by: ny, ra: width, rb: end ? width * 1.9 : width });
        [rx, ry] = [nx, ny];
      }
      if (run.length)
        paint({ strokes: run, arrival: arrival + 0.1, depth: width * 1.2, blend: width });
    }
  }

  // Fine mist over everything, thinning towards the centre.
  for (let n = 0; n < 4200; n++) {
    const x = rng.range(0, ASPECT),
      y = rng.range(0, 1);
    const at = rim(x, y);
    if (rng.float() > smoothstep(0.6, 1.25, at)) continue;
    // Droplets come in clouds, not evenly.
    if (noise.fbm(x * 3.1 + 40, y * 3.1, 3) < 0.48) continue;
    const size = 0.0007 + 0.0032 * Math.pow(rng.float(), 5);
    const drop: Stroke = { ax: x, ay: y, bx: x, by: y, ra: size, rb: size };
    paint({ strokes: [drop], arrival: arrivalAt(x, y), depth: size, blend: size });
  }

  // A thin smeared film in the corners, under the splats.
  for (let py = 0; py < H; py++)
    for (let px = 0; px < W; px++) {
      const x = (px + 0.5) / H,
        y = (py + 0.5) / H;
      const near = smoothstep(0.92, 1.38, rim(x, y));
      if (!near) continue;
      const streaks = noise.warped(x * 3.2 + 9, y * 3.2 - 5, 1.4, 5) * near;
      const i = py * W + px;
      const film = 0.34 * smoothstep(0.2, 0.62, streaks);
      if (film <= 0.004) continue;
      height[i] = Math.max(height[i], film);
      reach[i] = Math.min(reach[i], 0.8 - 0.6 * smoothstep(0.2, 0.75, streaks));
    }

  const out = new Uint8Array(W * H * 4);
  // Soften the surface before taking its slope, or every rim glitters like a cliff edge.
  let surface = height;
  const at = (x: number, y: number): number => surface[clamp(y, 0, H - 1) * W + clamp(x, 0, W - 1)];
  for (let pass = 0; pass < 2; pass++) {
    const soft = new Float32Array(W * H);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        let sum = 0;
        for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) sum += at(x + ox, y + oy);
        soft[y * W + x] = sum / 9;
      }
    surface = soft;
  }
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const nx = (at(x - 1, y) - at(x + 1, y)) * 1.6 + (at(x - 2, y) - at(x + 2, y)) * 0.8,
        ny = (at(x, y - 1) - at(x, y + 1)) * 1.6 + (at(x, y - 2) - at(x, y + 2)) * 0.8;
      const l = Math.hypot(nx, ny, 1);
      const i = (y * W + x) * 4;
      out[i] = Math.round((nx / l) * 127 + 128);
      out[i + 1] = Math.round((ny / l) * 127 + 128);
      out[i + 2] = Math.round(clamp01(height[y * W + x] / 1.3) * 255);
      out[i + 3] = Math.round(clamp01(reach[y * W + x]) * 255);
    }
  return out;
}
