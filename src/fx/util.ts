/**
 * Allocation-free vector scratch used by the FX spawners. Every helper writes
 * into a module-level triple and returns it, so a burst of 60 particles does
 * not create 60 Vector3s.
 */

import { clamp } from '../core/math.ts';

/** Mutable, unlike three's Vector3Like. */
interface VectorTriple {
  x: number;
  y: number;
  z: number;
}
interface BasisVectors {
  tx: number;
  ty: number;
  tz: number;
  bx: number;
  by: number;
  bz: number;
}
interface RGB {
  r: number;
  g: number;
  b: number;
}
interface FloatRng {
  float(): number;
}

export const V: VectorTriple = { x: 0, y: 0, z: 0 };
export const V2: VectorTriple = { x: 0, y: 0, z: 0 };

export function reflect<T extends VectorTriple>(
  out: T,
  dx: number,
  dy: number,
  dz: number,
  nx: number,
  ny: number,
  nz: number
): T {
  const d = dx * nx + dy * ny + dz * nz;
  out.x = dx - 2 * d * nx;
  out.y = dy - 2 * d * ny;
  out.z = dz - 2 * d * nz;
  return out;
}

/** Build any orthonormal pair around (nx,ny,nz) into t/b of `out`. */
export function basis<T extends BasisVectors>(out: T, nx: number, ny: number, nz: number): T {
  let ax = 0;
  let ay = 1;
  const az = 0;
  if (Math.abs(ny) > 0.9) {
    ax = 1;
    ay = 0;
  }
  let tx = ay * nz - az * ny;
  let ty = az * nx - ax * nz;
  let tz = ax * ny - ay * nx;
  const l = Math.hypot(tx, ty, tz) || 1;
  tx /= l;
  ty /= l;
  tz /= l;
  out.tx = tx;
  out.ty = ty;
  out.tz = tz;
  out.bx = ny * tz - nz * ty;
  out.by = nz * tx - nx * tz;
  out.bz = nx * ty - ny * tx;
  return out;
}

const B: BasisVectors = { tx: 0, ty: 0, tz: 0, bx: 0, by: 0, bz: 0 };

/**
 * Random unit direction inside a cone of half-angle `spread` (radians) around
 * a unit axis. `power` > 1 biases toward the axis.
 */
export function cone<T extends VectorTriple>(
  out: T,
  rng: FloatRng,
  ax: number,
  ay: number,
  az: number,
  spread: number,
  power: number
): T {
  basis(B, ax, ay, az);
  const u = Math.pow(rng.float(), power);
  const cosT = Math.cos(spread * u);
  const sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT));
  const phi = rng.float() * Math.PI * 2;
  const cp = Math.cos(phi) * sinT;
  const sp = Math.sin(phi) * sinT;
  out.x = ax * cosT + B.tx * cp + B.bx * sp;
  out.y = ay * cosT + B.ty * cp + B.by * sp;
  out.z = az * cosT + B.tz * cp + B.bz * sp;
  return out;
}

/** Mirror into the axis hemisphere; bias is the minimum forward cosine.
 * Keeps impact ejecta above the surface and muzzle embers down-bore.
 */
export function towardHemi<T extends VectorTriple>(
  out: T,
  ax: number,
  ay: number,
  az: number,
  bias: number
): T {
  const d = out.x * ax + out.y * ay + out.z * az;
  if (d < bias) {
    // reflect back across the plane, then push it clear of the surface
    const k = bias - d;
    out.x += ax * (k - 2 * Math.min(0, d));
    out.y += ay * (k - 2 * Math.min(0, d));
    out.z += az * (k - 2 * Math.min(0, d));
    const l = Math.hypot(out.x, out.y, out.z) || 1;
    out.x /= l;
    out.y /= l;
    out.z /= l;
  }
  return out;
}

/** Clamp within cosMax of the axis while preserving tangential direction.
 * Unlike towardHemi's 180-degree fan, this bounds impact/muzzle ejecta to a cone.
 * cosMax is the half-angle cosine, e.g. cos(55 degrees) = 0.574.
 */
export function clampCone<T extends VectorTriple>(
  out: T,
  ax: number,
  ay: number,
  az: number,
  cosMax: number
): T {
  const d = out.x * ax + out.y * ay + out.z * az;
  if (d >= cosMax) return out;
  const tx = out.x - ax * d;
  const ty = out.y - ay * d;
  const tz = out.z - az * d;
  const tl = Math.hypot(tx, ty, tz);
  if (tl < 1e-5) {
    out.x = ax;
    out.y = ay;
    out.z = az;
    return out;
  }
  const s = Math.sqrt(Math.max(0, 1 - cosMax * cosMax)) / tl;
  out.x = ax * cosMax + tx * s;
  out.y = ay * cosMax + ty * s;
  out.z = az * cosMax + tz * s;
  return out;
}

/** cos(55 deg) — the ejecta cone half-angle shared by impacts and the muzzle. */
export const COS55 = 0.5735764;

/** sRGB -> linear for one 0..1 channel. */
const srgbToLinear = (c: number): number =>
  c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);

/** CIE blackbody fit, normalised to a brightest channel of 1. Cooling sparks
 * shift from orange-white (~2500 K) to deep red (~1200 K), not constant white.
 */
export function blackbody<T extends RGB>(out: T, kelvin: number): T {
  const t = clamp(kelvin, 1000, 6500) / 100;
  let r;
  let g;
  let b;
  if (t <= 66) {
    r = 255;
    g = 99.47 * Math.log(t) - 161.12;
  } else {
    r = 329.7 * Math.pow(t - 60, -0.1332);
    g = 288.12 * Math.pow(t - 60, -0.0755);
  }
  if (t >= 66) b = 255;
  else if (t <= 19) b = 0;
  else b = 138.52 * Math.log(t - 10) - 305.04;
  r = clamp(r, 0, 255) / 255;
  g = clamp(g, 0, 255) / 255;
  b = clamp(b, 0, 255) / 255;
  r = srgbToLinear(r);
  g = srgbToLinear(g);
  b = srgbToLinear(b);
  // Normalise on the peak so the caller controls radiance.
  const m = Math.max(r, g, b, 1e-4);
  out.r = r / m;
  out.g = g / m;
  out.b = b / m;
  return out;
}

/** Scratch colour for {@link blackbody}. */
export const C: RGB = { r: 1, g: 1, b: 1 };
export const C2: RGB = { r: 1, g: 1, b: 1 };

/** Random point inside a disc of radius r on the plane whose normal is (n). */
export function discOn<T extends VectorTriple>(
  out: T,
  rng: FloatRng,
  nx: number,
  ny: number,
  nz: number,
  r: number
): T {
  basis(B, nx, ny, nz);
  const rr = Math.sqrt(rng.float()) * r;
  const a = rng.float() * Math.PI * 2;
  const cx = Math.cos(a) * rr;
  const cy = Math.sin(a) * rr;
  out.x = B.tx * cx + B.bx * cy;
  out.y = B.ty * cx + B.by * cy;
  out.z = B.tz * cx + B.bz * cy;
  return out;
}
