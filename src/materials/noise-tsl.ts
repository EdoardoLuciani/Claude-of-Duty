import type { Vector2 } from 'three';
import type { FnNode } from 'three/src/nodes/tsl/TSLCore.js';
import {
  cos,
  dot,
  float,
  floor,
  Fn,
  fract,
  max,
  min,
  mix,
  mod,
  sin,
  smoothstep,
  sqrt,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type { JoinNode, Node } from 'three/webgpu';

// Periodic, sin-free lattice hash from the authored GLSL noise stack. Wrapping
// the lattice (not the fractional coordinate) is what makes tile edges meet.
export const hash11 = Fn<[Node<'float'>], Node<'float'>>(([input]): Node<'float'> => {
  const p = fract(input.mul(0.1031)).toVar();
  p.mulAssign(p.add(33.33));
  p.mulAssign(p.add(p));
  return fract(p);
});

// Explicit layouts emit reusable shader functions instead of expanding the
// lattice arithmetic into every octave/cell and rebuilding that TSL graph.
const hash12 = Fn<[Node<'vec2'>], Node<'float'>>(([p]): Node<'float'> => {
  const p3 = fract(vec3(p.x, p.y, p.x).mul(0.1031)).toVar();
  p3.addAssign(dot(p3, p3.yzx.add(33.33)));
  return fract(p3.x.add(p3.y).mul(p3.z));
}).setLayout({ name: 'ow_hash12', type: 'float', inputs: [{ name: 'p', type: 'vec2' }] });

const hash22 = Fn<[Node<'vec2'>], Node<'vec2'>>(([p]): Node<'vec2'> => {
  const p3 = fract(vec3(p.x, p.y, p.x).mul(vec3(0.1031, 0.103, 0.0973))).toVar();
  p3.addAssign(dot(p3, p3.yzx.add(33.33)));
  return fract(p3.xx.add(p3.yz).mul(p3.zy));
}).setLayout({ name: 'ow_hash22', type: 'vec2', inputs: [{ name: 'p', type: 'vec2' }] });

const grad2 = Fn<[Node<'vec2'>, Node<'vec2'>], Node<'vec2'>>(([i, period]): JoinNode<'vec2'> => {
  const angle = hash12(mod(i, period).add(0.317)).mul(6.28318530718);
  return vec2(cos(angle), sin(angle));
}).setLayout({
  name: 'ow_grad2',
  type: 'vec2',
  inputs: [
    { name: 'i', type: 'vec2' },
    { name: 'period', type: 'vec2' },
  ],
});

const periodicNoise = Fn<[Node<'vec2'>, Node<'vec2'>], Node<'float'>>(
  ([p, period]): Node<'float'> => {
    const i = floor(p);
    const f = fract(p);
    const u = f
      .mul(f)
      .mul(f)
      .mul(f.mul(f.mul(6).sub(15)).add(10));
    const a = dot(grad2(i, period), f);
    const b = dot(grad2(i.add(vec2(1, 0)), period), f.sub(vec2(1, 0)));
    const c = dot(grad2(i.add(vec2(0, 1)), period), f.sub(vec2(0, 1)));
    const d = dot(grad2(i.add(vec2(1, 1)), period), f.sub(vec2(1, 1)));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y).mul(Math.SQRT2);
  }
).setLayout({
  name: 'ow_periodicNoise',
  type: 'float',
  inputs: [
    { name: 'p', type: 'vec2' },
    { name: 'period', type: 'vec2' },
  ],
});

// Octave count is fixed at graph construction, not a dynamic per-fragment loop.
function fbm(
  octaves: number
): FnNode<
  [Vector2 | Node<'vec2'>, Vector2 | Node<'vec2'>, number | Node<'float'> | Node<'uint'>],
  Node<'float'>
> {
  return Fn<[Node<'vec2'>, Node<'vec2'>, Node<'float'>], Node<'float'>>(
    ([p, period, gain]): Node<'float'> => {
      const frequency = p.toVar();
      const tile = period.toVar();
      const amplitude = float(0.5).toVar();
      const sum = float(0).toVar();
      const weight = float(0).toVar();
      for (let i = 0; i < octaves; i++) {
        sum.addAssign(amplitude.mul(periodicNoise(frequency, tile)));
        weight.addAssign(amplitude);
        frequency.mulAssign(2);
        tile.mulAssign(2);
        amplitude.mulAssign(gain);
      }
      return sum.div(max(weight, 0.0001));
    }
  );
}

export const fbm3 = fbm(3);
export const fbm4 = fbm(4);
export const fbm01 = (noise: Node<'float'>): Node<'float'> => noise.mul(0.5).add(0.5);

// Returns F1, F2 and the two id hashes of the closest periodic cell.
export const worley = Fn<[Node<'vec2'>, Node<'vec2'>, Node<'float'>], Node<'vec4'>>(
  ([p, period, jitter]): JoinNode<'vec4'> => {
    const ip = floor(p),
      fp = fract(p);
    const f1 = float(8).toVar(),
      f2 = float(8).toVar();
    const id = vec2(0).toVar();
    for (let y = -1; y <= 1; y++)
      for (let x = -1; x <= 1; x++) {
        const g = vec2(x, y);
        const cell = mod(ip.add(g), period);
        const offset = hash22(cell.add(0.771)).mul(jitter).add(float(1).sub(jitter).mul(0.5));
        const r = g.add(offset).sub(fp);
        const d = dot(r, r);
        const closer = d.lessThan(f1);
        f2.assign(closer.select(f1, min(f2, d)));
        id.assign(closer.select(hash22(cell.add(3.117)), id));
        f1.assign(min(f1, d));
      }
    return vec4(sqrt(f1), sqrt(f2), id);
  }
);

export const scratches = (
  p: Node<'vec2'>,
  period: Node<'vec2'>,
  stretch: Node<'float'> | number,
  slope: Node<'float'> | number,
  thin: Node<'float'> | number
): Node<'float'> => {
  const q = vec2(p.x.add(p.y.mul(slope)), p.y.mul(stretch));
  const tile = vec2(period.x, period.y.mul(stretch));
  const n = fbm01(fbm4(q, tile, 0.5));
  const edge = typeof thin === 'number' ? float(thin) : thin;
  return smoothstep(edge, edge.add(0.06), n).mul(
    smoothstep(edge.add(0.06), edge.add(0.2), n).oneMinus()
  );
};
