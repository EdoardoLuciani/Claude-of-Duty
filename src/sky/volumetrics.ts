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
  mix,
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
  uFogOptics: Node<'vec2'>;
  uKeyDir: Node<'vec3'>;
  uKeyIrr: Node<'vec3'>;
  ambientTex: Texture;
  skCloudShadow: (worldXZ: Node<'vec2'>, sunDir: Node<'vec3'>) => Node<'float'>;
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

/** Beer transmittance through the analytic height profile to distance t. */
const transmittance = Fn<[Node<'float'>, Node<'float'>, Node<'float'>], Node<'float'>>(
  ([sigma0, slope, t]): Node<'float'> => {
    const x = slope.mul(t).toVar();
    const path = t.toVar();
    If(abs(x).greaterThan(1e-4), (): void => {
      path.assign(exp(x.negate()).oneMinus().div(slope));
    });
    return exp(sigma0.mul(path).negate());
  }
);

export function createVolumetricNodes(
  { uFog, uFogOptics, uKeyDir, uKeyIrr, ambientTex, skCloudShadow }: VolumetricShared,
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
        const sigma0 = uFog.x.mul(exp(uFog.z.sub(camPos.y).mul(uFog.y))).toVar();
        const slope = dir.y.mul(uFog.y).toVar();
        const trans = transmittance(sigma0, slope, dist).toVar();
        const inscatter = vec3(0).toVar();
        if (inscatterInput) {
          inscatter.assign(inscatterInput);
        } else {
          const phase = skHG(dot(dir, uKeyDir).clamp(-1, 1), uFogOptics.y);
          // Isotropized skylight proxy: the upper hemisphere has the LUT's mean
          // radiance; the lower hemisphere is black (no local bounce in the fog).
          const ambient = texture(ambientTex, vec2(0.25, 0.5)).rgb.mul(0.5);
          const beam = uKeyIrr.mul(phase);
          const beamScatter = float(0).toVar();
          if (march) {
            const cloudNear = skCloudShadow(camPos.xz, uKeyDir).toVar();
            const cloudFar = skCloudShadow(camPos.add(dir.mul(dist)).xz, uKeyDir).toVar();
            const prev = float(0).toVar();
            const T = float(1).toVar();
            Loop(steps, ({ i }): void => {
              const f = i.toFloat().add(1).div(steps);
              const end = f.mul(f).toVar();
              const mid = prev.add(end).mul(0.5);
              const nextT = transmittance(sigma0, slope, end.mul(dist)).toVar();
              // Exact attenuation difference over the segment, with its direct
              // visibility sampled at the midpoint. No independent shaft gain.
              let vis = mix(cloudNear, cloudFar, mid);
              if (visibility) vis = vis.mul(visibility(camPos.add(dir.mul(dist.mul(mid)))));
              beamScatter.addAssign(T.sub(nextT).mul(vis));
              T.assign(nextT);
              prev.assign(end);
            });
          } else {
            // Low quality assumes a single cloud visibility for the whole ray.
            const mid = camPos.add(dir.mul(dist.mul(0.5)));
            beamScatter.assign(trans.oneMinus().mul(skCloudShadow(mid.xz, uKeyDir)));
          }
          inscatter.assign(
            beam.mul(beamScatter).add(ambient.mul(trans.oneMinus())).mul(uFogOptics.x).mul(preGain)
          );
        }
        outCol.assign(inscatterOnly ? inscatter : outCol.mul(trans).add(inscatter));
      });
      return outCol;
    })();
  }
  return { createNode };
}
