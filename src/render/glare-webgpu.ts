import {
  float,
  Fn,
  If,
  mix,
  rtt,
  screenUV,
  textureSize,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type { Node, RTTNode, UniformNode } from 'three/webgpu';

import { DEG } from '../core/math.ts';

// Stiles–Holladay ocular straylight: L_veil/E = 10 / θ_deg² (sr⁻¹).
// In a tangent plane, integrating unit-area Gaussian kernels over log σ
// gives 1/(2πθ²). Truncate that mixture at the resolved core and outer field.
// https://doi.org/10.1111/j.1444-0938.2003.tb03080.x
const PER_LOG_SIGMA = 2 * Math.PI * 10 * DEG ** 2;
const INNER_SIGMA = Math.tan(0.5 * DEG),
  OUTER_SIGMA = Math.tan(32 * DEG);
// Quarter-resolution base; nine octaves reach the wide tail even at UHD.
const OCTAVES = 9;
const CORNERS = [
  [-1, -1],
  [1, -1],
  [-1, 1],
  [1, 1],
] as const;
// [1, 4, 6, 4, 1] / 16, with the outer taps on each side paired by bilinear filtering.
const GAUSSIAN: ReadonlyArray<readonly [number, number]> = [
  [-1.2, 5 / 16],
  [0, 6 / 16],
  [1.2, 5 / 16],
];

const gaussian = Fn<[RTTNode], Node<'vec3'>>(([source]): Node<'vec3'> => {
  const step = textureSize(source).toVec2().reciprocal().toVar();
  const sum = vec3(0).toVar();
  for (const [x, wx] of GAUSSIAN)
    for (const [y, wy] of GAUSSIAN)
      sum.addAssign(source.sample(screenUV.add(step.mul(vec2(x, y)))).rgb.mul(wx * wy));
  return sum;
});

// Reconstruct coarse levels with a cubic B-spline, not a bilinear tent.
// Pair its four weights along each axis to evaluate it in four bilinear samples.
const reconstruct = Fn<[RTTNode, Node<'vec2'>], Node<'vec3'>>(([source, uv]): Node<'vec3'> => {
  const size = textureSize(source).toVec2();
  const p = uv.mul(size).sub(0.5).toVar();
  const f = p.fract().toVar();
  const g = f.oneMinus().toVar();
  const a = g.mul(g).mul(g).div(6).toVar();
  const d = f.mul(f).mul(f).div(6).toVar();
  const b = float(2 / 3)
    .sub(f.mul(f))
    .add(d.mul(3))
    .toVar();
  // The four B-spline weights sum to one.
  const loWeight = a.add(b).toVar();
  const hiWeight = loWeight.oneMinus().toVar();
  const base = p.floor();
  const lo = base.sub(0.5).add(b.div(loWeight)).div(size).toVar();
  const hi = base.add(1.5).add(d.div(hiWeight)).div(size).toVar();
  return source
    .sample(lo)
    .rgb.mul(loWeight.x.mul(loWeight.y))
    .add(source.sample(vec2(hi.x, lo.y)).rgb.mul(hiWeight.x.mul(loWeight.y)))
    .add(source.sample(vec2(lo.x, hi.y)).rgb.mul(loWeight.x.mul(hiWeight.y)))
    .add(source.sample(hi).rgb.mul(hiWeight.x.mul(hiWeight.y)));
});

/** The exposed linear image, glare included, for an effect that bends or blurs it. */
export interface LensImage {
  /** This pixel, untouched. */
  sharp(): Node<'vec3'>;
  /** The image at `uv`, its red and blue split by `fringe` either way, and by `defocus`
   * (0..1) out of focus by about ten pixels. */
  bent(uv: Node<'vec2'>, fringe: Node<'vec2'>, defocus: Node<'float'>): Node<'vec3'>;
  /** Light arriving from the surrounding part of the screen. */
  ambient(): Node<'vec3'>;
}
/** Level 1 has 8-pixel texels, level 6 has 256-pixel ones. */
const SOFT = 1,
  AMBIENT = 6;

/** Gaussian scale of level 0 in its texels; every further level doubles it. */
const LEVEL_SIGMA = Math.sqrt(2 / 3);
/** Level 4 blurs by about 50 pixels, past any radius in use at UHD. */
const BLUR_LEVELS = 5;

/** In-frame, linear veiling glare. The sharp image gives up exactly the mass
 * assigned to the wing kernels. Exposure commutes with this convolution. */
export function createGlare(
  color: Node<'vec4'>,
  /** Blurs the whole lens image by this many pixels; zero skips the work. */
  blur: Node<'float'> = float(0)
): {
  lens: LensImage;
  setSize(width: number, height: number, projectionY: number): void;
} {
  const options = { depthBuffer: false };
  const hdr = rtt(color, 1, 1, options);
  hdr.name = 'glareSource';
  // Four bilinear taps cover a 4x4 footprint without highlight rejection.
  const texel = textureSize(hdr).toVec2().reciprocal();
  let mean: Node<'vec3'> = vec3(0);
  for (const [x, y] of CORNERS)
    mean = mean.add(hdr.sample(screenUV.add(texel.mul(vec2(x, y)))).rgb);
  const levels = [rtt(vec4(mean.mul(0.25), 1), 1, 1, options)];
  levels[0].name = 'glarePrefilter';
  const weights = Array.from({ length: OCTAVES }, (): UniformNode<'float', number> => uniform(0));
  const core = uniform(1);
  for (let i = 1; i < OCTAVES; i++) {
    // Blur before decimating to preserve the shape of small light sources.
    const level = rtt(vec4(gaussian(levels[i - 1]), 1), 1, 1, options);
    level.name = `glareGaussian${i}`;
    levels.push(level);
  }
  const wing = Fn((): Node<'vec4'> => {
    const sum = vec3(0).toVar();
    for (const [i, level] of levels.entries()) {
      const weight = weights[i];
      If(weight.greaterThan(0), (): void => {
        // The prefilter already has the wing target's resolution.
        sum.addAssign((i === 0 ? level.rgb : reconstruct(level, screenUV)).mul(weight));
      });
    }
    return vec4(sum, 0);
  });
  const glow = rtt(wing(), 1, 1, options);
  glow.name = 'glareWing';
  /** `image` as it looks at `uv` once the whole screen is blurred. */
  const veil = Fn<[Node<'vec3'>, Node<'vec2'>], Node<'vec3'>>(([image, uv]): Node<'vec3'> => {
    const result = image.toVar();
    If(blur.greaterThan(0), (): void => {
      const finest = blur.div(4 * LEVEL_SIGMA).toVar();
      const lod = finest
        .max(1)
        .log2()
        .min(BLUR_LEVELS - 1)
        .toVar();
      const sum = vec3(0).toVar();
      for (let i = 0; i < BLUR_LEVELS; i++) {
        const weight = lod.sub(i).abs().oneMinus().toVar();
        If(weight.greaterThan(0), (): void => {
          sum.addAssign(reconstruct(levels[i], uv).mul(weight));
        });
      }
      // Below the finest level, variance adds up linearly.
      result.assign(mix(result, sum, finest.mul(finest).min(1)));
    });
    return result;
  });
  return {
    lens: {
      sharp: (): Node<'vec3'> => veil(hdr.rgb, screenUV).mul(core).add(glow.rgb),
      bent: (uv, fringe, defocus): Node<'vec3'> => {
        const split = vec3(
          hdr.sample(uv.sub(fringe)).r,
          hdr.sample(uv).g,
          hdr.sample(uv.add(fringe)).b
        );
        // The glow is too wide to show the split or the blur.
        return veil(mix(split, reconstruct(levels[SOFT], uv), defocus), uv)
          .mul(core)
          .add(glow.sample(uv).rgb);
      },
      ambient: (): Node<'vec3'> => reconstruct(levels[AMBIENT], screenUV),
    },
    setSize(width, height, projectionY): void {
      hdr.setSize(width, height);
      let w = Math.max(1, Math.floor(width / 4)),
        h = Math.max(1, Math.floor(height / 4));
      glow.setSize(w, h);
      const focalPx = height * 0.5 * projectionY;
      const sigmaMin = INNER_SIGMA * focalPx;
      const sigmaMax = OUTER_SIGMA * focalPx;
      // Effective scale at octave i is ~sqrt(2/3) of its texel pitch:
      // previous Gaussian passes contribute 1/3 of the variance and the
      // cubic reconstruction supplies the other 1/3, in octave texels².
      const pitch = height / h;
      const radius = LEVEL_SIGMA * pitch;
      let scattered = 0;
      for (let i = 0; i < levels.length; i++) {
        levels[i].setSize(w, h);
        const lo = Math.max(sigmaMin, radius * 2 ** (i - 0.5));
        const hi = Math.min(sigmaMax, radius * 2 ** (i + 0.5));
        const mass = hi > lo ? PER_LOG_SIGMA * Math.log(hi / lo) : 0;
        weights[i].value = mass;
        scattered += mass;
        w = Math.max(1, Math.floor(w / 2));
        h = Math.max(1, Math.floor(h / 2));
      }
      core.value = 1 - scattered;
    },
  };
}
