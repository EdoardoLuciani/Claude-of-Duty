import {
  Fn,
  float,
  luminance,
  rtt,
  screenUV,
  smoothstep,
  textureSize,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { UnsignedByteType } from 'three/webgpu';
import type { Node, RTTNode } from 'three/webgpu';

// Viewmodel glints can hit RGBA16F's ceiling; capping bloom's input keeps two
// anomalous pixels from lighting up half the screen.
const INPUT_CEILING = 16;
// Application art policy: weight of the halo at each successive octave.
const HALO = [1, 0.8, 0.6, 0.4, 0.2, 0.1];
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
const reconstruct = Fn<[RTTNode], Node<'vec3'>>(([source]): Node<'vec3'> => {
  const size = textureSize(source).toVec2();
  const p = screenUV.mul(size).sub(0.5).toVar();
  const f = p.fract().toVar();
  const g = f.oneMinus().toVar();
  const a = g.mul(g).mul(g).div(6).toVar();
  const d = f.mul(f).mul(f).div(6).toVar();
  const b = float(2 / 3)
    .sub(f.mul(f))
    .add(d.mul(3))
    .toVar();
  const c = float(2 / 3)
    .sub(g.mul(g))
    .add(a.mul(3))
    .toVar();
  const loWeight = a.add(b).toVar();
  const hiWeight = c.add(d).toVar();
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

/** Glow to add to `color` before tone mapping. The original HDR colour is untouched. */
export function createBloom(
  color: Node<'vec4'>,
  strength: number,
  threshold: number
): { node: Node<'vec4'>; setSize(width: number, height: number): void; dispose(): void } {
  const rgb = color.rgb.min(INPUT_CEILING);
  const mask = smoothstep(threshold, threshold + 0.01, luminance(rgb));
  // Threshold every pixel before filtering so subpixel lamps still contribute.
  // The cap lets this full-size target use UNORM.
  const highlights = rtt(vec4(rgb.mul(mask).div(INPUT_CEILING), 1), null, null, {
    type: UnsignedByteType,
    depthBuffer: false,
  });
  highlights.name = 'bloomHighlights';
  // At quarter resolution, four bilinear taps ±1 source texel cover each 4x4
  // footprint once. Luma weighting keeps single fireflies from dominating.
  const texel = textureSize(highlights).toVec2().reciprocal();
  let weighted: Node<'vec3'> = vec3(0),
    weights: Node<'float'> = float(0);
  for (const [x, y] of CORNERS) {
    const tap = highlights.sample(screenUV.add(texel.mul(vec2(x, y)))).rgb.mul(INPUT_CEILING);
    const w = luminance(tap).add(1).reciprocal();
    weighted = weighted.add(tap.mul(w));
    weights = weights.add(w);
  }
  const options = { depthBuffer: false };
  const levels = [rtt(vec4(weighted.div(weights), 1), 1, 1, options)];
  levels[0].name = 'bloomPrefilter';
  // Blur *before* decimating. A box-filtered mip chain bins a small light into
  // one broad texel; magnifying that texel prints its shape around the light.
  let halo = gaussian(levels[0]).mul(HALO[0]);
  for (let i = 1; i < HALO.length; i++) {
    const level = rtt(vec4(gaussian(levels[i - 1]), 1), 1, 1, options);
    level.name = `bloomGaussian${i}`;
    levels.push(level);
    halo = halo.add(reconstruct(level).mul(HALO[i]));
  }
  const glow = rtt(vec4(halo.mul(strength), 0), 1, 1, options);
  glow.name = 'bloomGlow';
  let lastWidth = 0,
    lastHeight = 0;
  return {
    node: glow,
    setSize(width, height): void {
      if (width === lastWidth && height === lastHeight) return;
      lastWidth = width;
      lastHeight = height;
      let w = Math.max(1, Math.floor(width / 4)),
        h = Math.max(1, Math.floor(height / 4));
      glow.setSize(w, h);
      for (const level of levels) {
        level.setSize(w, h);
        w = Math.max(1, Math.floor(w / 2));
        h = Math.max(1, Math.floor(h / 2));
      }
    },
    dispose(): void {
      glow.dispose();
      for (const level of levels) level.dispose();
      highlights.dispose();
    },
  };
}
