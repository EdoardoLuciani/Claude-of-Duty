import { Rng } from '../../src/core/rng.ts';
import type { StaticWorld } from '../../src/physics/bvh.ts';
import { REFLECTANCE } from '../../src/physics/diffuse-reflectance.ts';
import { makeHitRecord } from '../../src/physics/math.ts';
import { MASK } from '../../src/physics/surfaces.ts';

export interface SurfaceProbe {
  position: [number, number, number];
  normal: [number, number, number];
}
export interface IncidentLight {
  width: number;
  height: number;
  pixels: Float32Array;
  sun: number[];
  beam: number;
}
// Texel-centred bilinear equirect, with longitude wrap. Only escaped upper
// directions have radiance: the rendered lower hemisphere is not an emitter.
function radiance(l: IncidentLight, x: number, y: number, z: number): number {
  const u = (Math.atan2(z, x) / (2 * Math.PI) + 0.5) * l.width - 0.5,
    v = (Math.asin(Math.min(1, y)) / Math.PI + 0.5) * l.height - 0.5;
  const ix = Math.floor(u),
    iy = Math.floor(v),
    fx = u - ix,
    fy = v - iy;
  const x0 = (ix + l.width) % l.width,
    x1 = (x0 + 1) % l.width,
    y0 = iy * l.width,
    y1 = Math.min(iy + 1, l.height - 1) * l.width;
  return (
    (1 - fy) * ((1 - fx) * l.pixels[y0 + x0] + fx * l.pixels[y0 + x1]) +
    fy * ((1 - fx) * l.pixels[y1 + x0] + fx * l.pixels[y1 + x1])
  );
}
/** Independent backwards Lambert path tracer. No transfer lookup, shadow atlas,
 * chart bias, importance cache or codec. Integrates incident lux (no receiver
 * albedo); omit ONLY the unreflected beam, which is the renderer's direct key.
 * Sample the live sun explicitly at every subsequent vertex. Russian roulette
 * bounds work, not transport order. Independent batch means estimate the error. */
export function reference(
  w: StaticWorld,
  probe: SurfaceProbe,
  lights: IncidentLight[]
): { lux: number[]; ci95: number[]; paths: number } {
  const hit = makeHitRecord(),
    m = lights.length,
    sums = new Float64Array(m),
    means = new Float64Array(m),
    m2 = new Float64Array(m),
    ci = new Float64Array(m);
  const batchSize = 4096;
  for (let batch = 1; batch <= 4096; batch++) {
    const rng = new Rng(Math.imul(batch, 2654435761) >>> 0);
    sums.fill(0);
    for (let path = 0; path < batchSize; path++) {
      let [x, y, z] = probe.position,
        [nx, ny, nz] = probe.normal,
        beta = Math.PI;
      for (let depth = 0; ; depth++) {
        // Rotate a cosine sample into the current shading frame (Frisvad basis).
        const r = Math.sqrt(rng.float()),
          a = 2 * Math.PI * rng.float(),
          s = r * Math.cos(a),
          t = r * Math.sin(a),
          c = Math.sqrt(1 - r * r);
        const sign = nz >= 0 ? 1 : -1,
          inv = -1 / (sign + nz),
          b = nx * ny * inv;
        const dx = (1 + sign * nx * nx * inv) * s + b * t + nx * c,
          dy = sign * b * s + (sign + ny * ny * inv) * t + ny * c,
          dz = -sign * nx * s - ny * t + nz * c;
        x += nx * 0.001;
        y += ny * 0.001;
        z += nz * 0.001;
        if (!w.raycast(x, y, z, dx, dy, dz, 1000, MASK.SIGHT, hit)) {
          if (dy > 0) for (let j = 0; j < m; j++) sums[j] += beta * radiance(lights[j], dx, dy, dz);
          break;
        }
        x = hit.px;
        y = hit.py;
        z = hit.pz;
        nx = hit.nx;
        ny = hit.ny;
        nz = hit.nz;
        beta *= REFLECTANCE[hit.surface];
        for (let j = 0; j < m; j++) {
          const l = lights[j],
            [sx, sy, sz] = l.sun,
            cos = sx * nx + sy * ny + sz * nz;
          if (
            cos > 0 &&
            !w.raycastAny(
              x + 0.001 * nx,
              y + 0.001 * ny,
              z + 0.001 * nz,
              sx,
              sy,
              sz,
              1000,
              MASK.SIGHT
            )
          )
            sums[j] += (beta / Math.PI) * cos * l.beam;
        }
        if (depth >= 2) {
          if (rng.float() >= 0.5) break;
          beta *= 2;
        }
      }
    }
    let converged = true;
    for (let j = 0; j < m; j++) {
      const sample = sums[j] / batchSize,
        d = sample - means[j];
      means[j] += d / batch;
      m2[j] += d * (sample - means[j]);
      ci[j] = 1.96 * Math.sqrt(m2[j] / ((batch - 1) * batch));
      converged &&= ci[j] <= Math.max(0.5, 0.025 * means[j]);
    }
    if (batch >= 16 && converged)
      return { lux: [...means], ci95: [...ci], paths: batch * batchSize };
  }
  throw Error(`Diffuse reference did not converge: ${means.join(', ')} ± ${ci.join(', ')}`);
}
