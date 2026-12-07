import type { Texture } from 'three';
import {
  Fn,
  If,
  Loop,
  abs,
  cameraPosition,
  cameraProjectionMatrixInverse,
  cameraWorldMatrix,
  dot,
  exp,
  float,
  max,
  min,
  screenUV,
  texture,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type { JoinNode, Node } from 'three/webgpu';

import { preGain } from '../render/pre-gain.ts';
import { skHG } from './atmosphere-tsl.ts';

/** World fog uses a single exponentially stratified medium for both extinction
 * and single scattering. Depth is positive view metres; sky pixels already
 * integrate their own atmosphere and bypass the fog.
 */
interface VolumetricShared {
  uFog: Node<'vec4'>;
  uFogAsymmetry: Node<'float'>;
  uKeyDir: Node<'vec3'>;
  uKeyIrr: Node<'vec3'>;
  ambientTex: Texture;
}
interface SampleNode extends Node<'vec4'> {
  sample(uv: Node<'vec2'>): Node<'vec4'>;
}
export interface VolumetricBuildOptions {
  color: Node<'vec3'> | Node<'vec4'> | SampleNode;
  depth: Node<'float'> | SampleNode;
  invProj?: Node<'mat4'>;
  camWorld?: Node<'mat4'>;
  camPos?: Node<'vec3'>;
  visibility?: ((worldPos: Node<'vec3'>) => Node<'float'>) | undefined;
  uv?: Node<'vec2'>;
  /** Precomputed marched inscatter (e.g. upsampled); replaces the per-pixel march. */
  inscatter?: Node<'vec3'>;
  /** Return only the marched inscatter, not the composited colour. */
  inscatterOnly?: boolean;
}

/** World ray through the current screen UV, normalised on the z = -1 plane. */
const skRayFor = Fn<[Node<'vec2'>, Node<'mat4'>, Node<'mat4'>], Node<'vec4'>>(
  ([uv, invProj, camWorld]): JoinNode<'vec4'> => {
    // Native screen/texture UV starts at the top left; camera NDC points up.
    const h = invProj.mul(vec4(uv.mul(2).sub(1).mul(vec2(1, -1)), 1, 1));
    const vd = h.xyz.div(h.w);
    const vn = vd.div(max(1e-6, vd.z.negate()));
    const w = camWorld.mul(vec4(vn, 0)).xyz;
    const rayLen = w.length();
    return vec4(w.div(rayLen), rayLen);
  }
);

export function createVolumetricNodes(
  { uFog, uFogAsymmetry, uKeyDir, uKeyIrr, ambientTex }: VolumetricShared,
  { steps = 40, march = true }: { steps?: number; march?: boolean } = {}
): { createNode: (options: VolumetricBuildOptions) => Node<'vec3'> } {
  function createNode({
    color,
    depth,
    invProj = cameraProjectionMatrixInverse,
    camWorld = cameraWorldMatrix,
    camPos = cameraPosition,
    visibility,
    uv = screenUV,
    inscatter: inscatterInput,
    inscatterOnly = false,
  }: VolumetricBuildOptions): Node<'vec3'> {
    return Fn((): Node<'vec3'> => {
      const ray = skRayFor(uv, invProj, camWorld).toVar('fogRay');
      const dir = ray.xyz;
      const depthValue =
        'sample' in depth && typeof depth.sample === 'function' ? depth.sample(uv).r : depth;
      const dist = min(depthValue.toFloat().mul(ray.w), uFog.w).toVar();
      const colorNode =
        'sample' in color && typeof color.sample === 'function' ? color.sample(uv) : color;
      const outCol = (inscatterOnly ? vec3(0) : colorNode.rgb).toVar();

      If(dist.greaterThan(1e-6), (): void => {
        const od = uFog.x
          .mul(exp(uFog.z.sub(camPos.y).mul(uFog.y)))
          .mul(dist)
          .toVar();
        const falloff = dir.y.mul(uFog.y).mul(dist).toVar();
        // Pick the Beer integral once per ray. Near-horizontal rays use its
        // constant-density limit, avoiding subtraction of nearly equal terms.
        const flat = abs(falloff).lessThanEqual(1e-4).toVar();
        const linear = flat.select(od, float(0)).toVar();
        const stratified = flat.select(float(0), od.div(flat.select(float(1), falloff))).toVar();
        const transAt = (f: Node<'float'>): Node<'float'> =>
          exp(stratified.mul(exp(falloff.mul(f).negate()).sub(1)).sub(linear.mul(f)));
        const trans = transAt(float(1)).toVar();
        const inscatter = vec3(0).toVar();
        if (inscatterInput) {
          inscatter.assign(inscatterInput);
        } else {
          const phase = skHG(dot(dir, uKeyDir).clamp(-1, 1), uFogAsymmetry);
          // Isotropized skylight proxy: the upper hemisphere has the LUT's mean
          // radiance; the lower hemisphere is black (no local bounce in the fog).
          const ambient = texture(ambientTex, vec2(0.25, 0.5)).rgb.mul(0.5);
          const beam = uKeyIrr.mul(phase);
          const lost = trans.oneMinus();
          const beamScatter = lost.toVar();
          if (march && visibility) {
            beamScatter.assign(0);
            const prev = float(0).toVar();
            const T = float(1).toVar();
            Loop(steps, ({ i }): void => {
              const f = i.toFloat().add(1).div(steps);
              const end = f.mul(f).toVar();
              const mid = prev.add(end).mul(0.5);
              const nextT = trans.toVar();
              If(i.lessThan(steps - 1), (): void => {
                nextT.assign(transAt(end));
              });
              // Exact Beer weight per segment, with visibility at its midpoint.
              const vis = visibility(camPos.add(dir.mul(dist.mul(mid))));
              beamScatter.addAssign(T.sub(nextT).mul(vis));
              T.assign(nextT);
              prev.assign(end);
            });
          }
          // Visible water droplets are treated as non-absorbing (albedo one).
          inscatter.assign(beam.mul(beamScatter).add(ambient.mul(lost)).mul(preGain));
        }
        outCol.assign(inscatterOnly ? inscatter : outCol.mul(trans).add(inscatter));
      });
      return outCol;
    })();
  }
  return { createNode };
}
