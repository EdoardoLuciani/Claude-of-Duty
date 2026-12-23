import { BARY_EPS } from '../../src/physics/math.ts';
import { firstHit, type RayTree } from './transfer-ray-tree.ts';

// Split a convex polygon in a projective cube face. Straight lines here are
// planes through the receiver, so a triangle removes its true angular extent.
function split(
  p: number[],
  a: number,
  b: number,
  c: number,
  inside: number[],
  outside: number[]
): void {
  inside.length = outside.length = 0;
  let x = p[p.length - 2],
    y = p[p.length - 1],
    d = a * x + b * y + c;
  for (let i = 0; i < p.length; i += 2) {
    const u = p[i],
      v = p[i + 1],
      e = a * u + b * v + c;
    if (d > 0 !== e > 0) {
      const t = d / (d - e),
        s = x + t * (u - x),
        r = y + t * (v - y);
      inside.push(s, r);
      outside.push(s, r);
    }
    (e > 0 ? inside : outside).push(u, v);
    x = u;
    y = v;
    d = e;
  }
}
/** Angular integration for small apertures. Subtract certified blocker cones,
 * not votes on a direction lattice (which can miss an entire sky slit).
 * Clip before quadrature: subpixel openings retain their projected area. */
export function apertureSky(
  tree: RayTree
): (frame: Float32Array, offset: number, bins: Float64Array) => boolean {
  const trace = firstHit(tree, 1000),
    hit = { triangle: 0, distance: 0, back: false },
    o = new Float64Array(3),
    n = new Float64Array(3),
    d = new Float64Array(3),
    lines = new Float64Array(9);
  const pool: number[][] = [],
    todo: number[][] = [];
  const take = (): number[] => pool.pop() ?? [];
  return (frame, off, bins): boolean => {
    let tiles = 0;
    bins.fill(0);
    for (let i = 0; i < 3; i++) {
      o[i] = frame[off + i];
      n[i] = frame[off + i + 3];
    }
    for (let face = 0; face < 5; face++) {
      const axis = face === 0 ? 1 : face <= 2 ? 0 : 2,
        sg = face === 2 || face === 4 ? -1 : 1,
        U = axis === 0 ? 2 : 0,
        V = axis === 1 ? 2 : 1;
      d[axis] = sg;
      function blocked(x: number, y: number): boolean {
        const inv = 1 / Math.sqrt(1 + x * x + y * y);
        d[U] = x;
        d[V] = y;
        return trace(o[0], o[1], o[2], d[0] * inv, d[1] * inv, d[2] * inv, hit);
      }
      for (let v = axis === 1 ? -1 : 0; v < 1; v += 0.5)
        for (let u = -1; u < 1; u += 0.5) {
          const quad = take(),
            lit = take(),
            back = take();
          quad.length = 0;
          quad.push(u, v, u + 0.5, v, u + 0.5, v + 0.5, u, v + 0.5);
          split(quad, n[U], n[V], sg * n[axis], lit, back);
          todo.push(lit);
          pool.push(quad, back);
        }
      while (todo.length) {
        // Bound pathological sliver geometry. The caller retains its full primary
        // quadrature if this refinement cannot finish, never a partial integral.
        if (++tiles > 16384) {
          while (todo.length) pool.push(todo.pop()!);
          return false;
        }
        let p = todo.pop()!,
          area = 0,
          mx = 0,
          my = 0,
          loX = Infinity,
          hiX = -Infinity,
          loY = Infinity,
          hiY = -Infinity;
        for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
          const x = p[i],
            y = p[i + 1],
            w = p[j] * y - x * p[j + 1];
          area += w;
          mx += (x + p[j]) * w;
          my += (y + p[j + 1]) * w;
          loX = Math.min(loX, x);
          hiX = Math.max(hiX, x);
          loY = Math.min(loY, y);
          hiY = Math.max(hiY, y);
        }
        if (area < 1e-10) {
          pool.push(p);
          continue;
        }
        mx /= 3 * area;
        my /= 3 * area;
        let occluded = blocked(mx, my);
        // Empty space at the centroid is not evidence that the entire polygon
        // escapes. Check corners just inside its boundary, then bound the size
        // of all-sky integration tiles to resolve intervening silhouettes.
        for (let i = 0; !occluded && i < p.length; i += 2)
          occluded = blocked(p[i] * 0.999 + mx * 0.001, p[i + 1] * 0.999 + my * 0.001);
        if (occluded) {
          const tr = hit.triangle,
            k = 10 * tr,
            P = tree.planes,
            j = tree.axes[tr],
            a = (j + 1) % 3,
            b = (j + 2) % 3;
          const t = P[k + 3] - P[k] * o[0] - P[k + 1] * o[1] - P[k + 2] * o[2],
            sgn = t < 0 ? -1 : 1;
          const du = o[a] - P[k + 4],
            dv = o[b] - P[k + 5],
            bu = du * P[k + 6] + dv * P[k + 7],
            bv = du * P[k + 8] + dv * P[k + 9];
          // Homogeneous barycentric halfspaces, expressed as A*u+B*v+C>=0.
          for (let i = 0; i < 3; i++) {
            const j = i === 0 ? U : i === 1 ? V : axis,
              f = i === 2 ? sg : 1,
              h = f * sgn * P[k + j];
            lines[i] = bu * h + Math.abs(t) * f * (j === a ? P[k + 6] : j === b ? P[k + 7] : 0);
            lines[i + 3] = bv * h + Math.abs(t) * f * (j === a ? P[k + 8] : j === b ? P[k + 9] : 0);
            lines[i + 6] = h - lines[i] - lines[i + 3];
            for (let e = 0; e < 9; e += 3) lines[e + i] += 2 * BARY_EPS * h;
          }
          for (let e = 0; e < 9 && p.length; e += 3) {
            const inner = take(),
              outer = take(),
              a = lines[e],
              b = lines[e + 1];
            split(p, a, b, lines[e + 2] + 1e-8 * (Math.abs(a) + Math.abs(b)), inner, outer);
            pool.push(p);
            p = inner;
            if (outer.length) todo.push(outer);
            else pool.push(outer);
          }
        } else if (Math.max(hiX - loX, hiY - loY) > 1 / 64) {
          const l = take(),
            r = take(),
            vertical = hiY - loY > hiX - loX;
          split(
            p,
            Number(!vertical),
            Number(vertical),
            vertical ? -(loY + hiY) / 2 : -(loX + hiX) / 2,
            l,
            r
          );
          todo.push(l, r);
        } else {
          const inv = 1 / Math.sqrt(1 + mx * mx + my * my);
          d[U] = mx;
          d[V] = my;
          const x = d[0] * inv,
            y = d[1] * inv,
            z = d[2] * inv,
            angle = Math.atan2(z, x) / (2 * Math.PI);
          const bin =
            5 *
            (Math.min(15, Math.floor(16 * y)) * 32 + Math.floor(32 * (angle - Math.floor(angle))));
          const solid = 0.5 * area * inv ** 3,
            w = solid * Math.max(0, x * n[0] + y * n[1] + z * n[2]);
          bins[bin] += w * x;
          bins[bin + 1] += w * y;
          bins[bin + 2] += w * z;
          bins[bin + 3] += w;
          bins[bin + 4] += solid;
        }
        pool.push(p);
      }
    }
    return true;
  };
}
