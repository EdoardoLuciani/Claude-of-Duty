import {
  float,
  int,
  luminance,
  rtt,
  screenUV,
  smoothstep,
  textureSize,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { LinearMipmapNearestFilter, UnsignedByteType } from 'three/webgpu';
import type { Node } from 'three/webgpu';

// Viewmodel glints can hit RGBA16F's ceiling; capping bloom's input keeps two
// anomalous pixels from lighting up half the screen.
const INPUT_CEILING = 16;
// Application art policy: [mip level, weight] pairs that shape the halo.
const HALO: ReadonlyArray<readonly [number, number]> = [
  [0, 1],
  [2, 0.8],
  [3, 0.6],
  [5, 0.4],
  [6, 0.2],
];
const CORNERS = [
  [-1, -1],
  [1, -1],
  [-1, 1],
  [1, 1],
] as const;

/** Glow to add to `color` before tone mapping. The original HDR colour is untouched. */
export function createBloom(
  color: Node<'vec4'>,
  strength: number,
  threshold: number
): { node: Node<'vec4'>; dispose(): void } {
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
  const mips = rtt(vec4(weighted.div(weights), 1), null, null, {
    resolutionScale: 0.25,
    depthBuffer: false,
    generateMipmaps: true,
    minFilter: LinearMipmapNearestFilter,
  });
  mips.name = 'bloomMips';
  // Tent-filter each level in its own texels.
  let halo: Node<'vec4'> = vec4(0);
  for (const [lod, weight] of HALO) {
    const step = vec2(0.5).div(textureSize(mips, int(lod)).toVec2());
    for (const [x, y] of CORNERS)
      halo = halo.add(
        mips
          .sample(screenUV.add(step.mul(vec2(x, y))))
          .level(float(lod))
          .mul(0.25 * weight)
      );
  }
  const glow = rtt(halo.mul(strength), null, null, { resolutionScale: 0.25, depthBuffer: false });
  glow.name = 'bloomGlow';
  return {
    node: glow,
    dispose(): void {
      glow.dispose();
      mips.dispose();
      highlights.dispose();
    },
  };
}
