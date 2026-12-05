import type { Texture } from 'three';
import type { Vector3 } from 'three';
import type { FnNode } from 'three/src/nodes/tsl/TSLCore.js';
import {
  Fn,
  If,
  Loop,
  abs,
  cameraPosition,
  cameraProjectionMatrixInverse,
  cameraWorldMatrix,
  clamp,
  dot,
  exp,
  float,
  max,
  min,
  mix,
  screenCoordinate,
  screenUV,
  smoothstep,
  texture,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type { Node } from 'three/webgpu';
import type { ConstNode, JoinNode, VarNode } from 'three/webgpu';

import { preGain } from '../render/pre-gain.ts';
import { skHG, SK_PI } from './atmosphere-tsl.ts';
import { skIGN, skVal3 } from './noise.ts';

/** World fog marches shadowed inscatter and composites per-channel analytic transmittance before
 * the first-person pass. TAA resolves upstream; fog owns no temporal history.
 * Callers may march inscatter separately (e.g. at reduced resolution) and pass it back in.
 * Scattering gain and extinction are independently tuned. Depth is positive view metres;
 * zero background bypasses fog because the sky already integrates atmospheric scattering.
 * Optional visibility(worldPos,pixelNoise) supplies CSM occlusion; cloud shadow remains without it.
 */
interface VolumetricShared {
  uFog: Node<'vec4'>;
  uFog2: Node<'vec4'>;
  uFogExt: Node<'vec3'>;
  uPhase: Node<'vec4'>;
  uKeyDir: Node<'vec3'>;
  uKeyIrr: Node<'vec3'>;
  uFogDrift: Node<'vec3'>;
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
  visibility?: ((worldPos: Node<'vec3'>, noise?: Node<'float'>) => Node<'float'>) | undefined;
  frame?: Node<'float'>;
  uv?: Node<'vec2'>;
  coordinate?: Node<'vec2'>;
  /** Precomputed marched inscatter (e.g. upsampled); replaces the per-pixel march. */
  inscatter?: Node<'vec3'>;
  /** Return only the marched inscatter, not the composited colour. */
  inscatterOnly?: boolean;
}

export function createVolumetricNodes(
  shared: VolumetricShared,
  { steps = 40, march = true }: { steps?: number; march?: boolean } = {}
): {
  createNode: ({
    color,
    depth,
    invProj,
    camWorld,
    camPos,
    visibility,
    frame,
    uv,
    coordinate,
    inscatter,
    inscatterOnly,
  }: VolumetricBuildOptions) => Node<'vec3'>;
  skFogDensity: FnNode<[Vector3 | Node<'vec3'>], Node<'float'>>;
  skFogAmbient: FnNode<[number | Node<'float'> | Node<'uint'>], Node<'vec3'>>;
  skHeightIntegral: FnNode<
    [
      number | Node<'float'> | Node<'uint'>,
      number | Node<'float'> | Node<'uint'>,
      number | Node<'float'> | Node<'uint'>,
    ],
    Node<'float'>
  >;
} {
  const { uFog, uFog2, uFogExt, uPhase, uKeyDir, uKeyIrr, uFogDrift, ambientTex, skCloudShadow } =
    shared;

  /**
   * Colour of the haze as a function of the angle to the key. The two texels of
   * the ambient LUT are the two ends of that axis — whole-sky average (cool) and
   * horizon band average (warm) — so distance separates by hue, not by grey.
   */
  const skFogAmbient = Fn<[Node<'float'>], Node<'vec3'>>(([cosKey]): Node<'vec3'> => {
    const cool = texture(ambientTex, vec2(0.25, 0.5)).rgb;
    const hor = texture(ambientTex, vec2(0.75, 0.5)).rgb;
    const keyHue = uKeyIrr.div(max(1e-4, max(uKeyIrr.x, max(uKeyIrr.y, uKeyIrr.z))));
    const f = float(0.5).add(clamp(cosKey, -1, 1).mul(0.5));
    const warm = hor.mul(mix(vec3(1), keyHue, 0.55)).mul(1.3);
    return mix(cool, warm, f.mul(f));
  });

  /** Dual-lobe HG: a forward peak for the shafts, a broad back lobe behind you. */
  const skFogPhase = (cosTheta: Node<'float'>): Node<'float'> =>
    mix(skHG(cosTheta, uPhase.x), skHG(cosTheta, uPhase.y), uPhase.z);

  /**
   * The shaft gain applied to the *anisotropic excess only*, so the knob lifts
   * the forward peak without veiling every pixel with the isotropic floor.
   */
  const skFogInscatterPhase = Fn<[Node<'float'>], Node<'float'>>(([cosTheta]): Node<'float'> => {
    const iso = 1 / (4 * SK_PI);
    const p = skFogPhase(cosTheta);
    return p.add(max(0, p.sub(iso)).mul(uFog2.y.sub(1)));
  });

  /** Near-field ramp: twelve metres of real air scatters nothing measurable. */
  const skFogNearRamp = Fn<[Node<'float'>], Node<'float'>>(([t]): Node<'float'> =>
    smoothstep(0, 12, t)
  );

  /** Normalised density: 1 at the fog base, exponential above, wind-torn. */
  const skFogDensity = Fn<[Node<'vec3'>], Node<'float'>>(([p]): VarNode<'float', Node<'float'>> => {
    const h = exp(p.y.sub(uFog.z).negate().mul(uFog.y));
    const result = h.toVar();
    If(uFog2.w.greaterThan(0.001), (): void => {
      const q = p.mul(uPhase.w).add(uFogDrift);
      const n = skVal3(q)
        .mul(0.63)
        .add(skVal3(q.mul(2.71).add(5.1)).mul(0.37));
      result.assign(h.mul(mix(1, float(0.3).add(n.mul(1.55)), uFog2.w)));
    });
    return result;
  });

  /**
   * Closed form of integral(0..t) exp(-(y-b)/H) ds along a ray. Exact, so the
   * transmittance applied to geometry is smooth at full resolution.
   */
  const skHeightIntegral = Fn<[Node<'float'>, Node<'float'>, Node<'float'>], Node<'float'>>(
    ([y0, dy, t]): VarNode<'float', ConstNode<'float', number>> => {
      const d0 = exp(y0.sub(uFog.z).negate().mul(uFog.y));
      const x = dy.mul(uFog.y).mul(t);
      const result = float(0).toVar();
      If(abs(x).lessThan(1e-4), (): void => {
        result.assign(d0.mul(t));
      }).Else((): void => {
        result.assign(d0.mul(float(1).sub(exp(x.negate()))).div(dy.mul(uFog.y)));
      });
      return result;
    }
  );

  /** World ray through the current screen UV, normalised on the z = -1 plane. */
  const skRayFor = Fn<[Node<'vec2'>, Node<'mat4'>, Node<'mat4'>], Node<'vec4'>>(
    ([uv, invProj, camWorld]): JoinNode<'vec4'> => {
      // Native screen/texture UV has its origin at the top left; camera NDC
      // points up. Flip only the reconstruction coordinate, not the depth/color
      // sample. Otherwise ground pixels march skyward and mirror the sun's lobe.
      const h = invProj.mul(vec4(uv.mul(2).sub(1).mul(vec2(1, -1)), 1, 1));
      const vd = h.xyz.div(h.w);
      const vn = vd.div(max(1e-6, vd.z.negate()));
      const w = camWorld.mul(vec4(vn, 0)).xyz;
      const rayLen = w.length();
      return vec4(w.div(rayLen), rayLen);
    }
  );

  /**
   * Build the fog node. `color` is the world colour node; `depth` is the linear
   * positive view depth in metres; `invProj`/`camWorld` are the camera matrices
   * (the caller may pass the built-in `cameraProjectionMatrixInverse` /
   * `cameraWorldMatrix` nodes); `visibility` is optional.
   */
  function createNode({
    color,
    depth,
    invProj = cameraProjectionMatrixInverse,
    camWorld = cameraWorldMatrix,
    camPos = cameraPosition,
    visibility,
    frame = float(0),
    uv = screenUV,
    coordinate = screenCoordinate,
    inscatter: inscatterInput,
    inscatterOnly = false,
  }: VolumetricBuildOptions): Node<'vec3'> {
    const fogged = Fn((): VarNode<'vec3', Node<'vec3'>> => {
      // TSL evaluates expressions where they are consumed, not where JS
      // declares them. Materialise the ray so the march cannot rebuild it.
      const ray = skRayFor(uv, invProj, camWorld).toVar('fogRay');
      const dir = ray.xyz;
      const rayLen = ray.w;

      // `color`/`depth` may be texture nodes (a `PassNode`'s getTextureNode()) or
      // values already evaluated for this fragment (e.g. TSL's `linearDepth`).
      const depthValue =
        'sample' in depth && typeof depth.sample === 'function' ? depth.sample(uv).r : depth;
      const sky = depthValue.lessThanEqual(1e-6);
      // The sky dome already integrates atmospheric scattering over the full
      // view ray. Fogging its cleared-depth pixels a second time replaces the
      // clouds and blue sky with a featureless grey haze.
      const dist = sky.select(float(0), min(depthValue.mul(rayLen), uFog.w)).toFloat();
      const colorNode =
        'sample' in color && typeof color.sample === 'function' ? color.sample(uv) : color;
      const outCol = (inscatterOnly ? vec3(0) : colorNode.rgb).toVar();

      If(dist.greaterThan(0.02), (): void => {
        const od = skHeightIntegral(camPos.y, dir.y, dist);
        const trans = exp(uFogExt.mul(od).negate());

        const inscatter = vec3(0).toVar();
        if (inscatterInput) {
          inscatter.assign(inscatterInput);
        } else {
          // Built only where this pixel marches or integrates its own inscatter.
          const cosKey = dot(dir, uKeyDir).toVar();
          const phase = skFogInscatterPhase(cosKey).toVar();
          const ambient = skFogAmbient(cosKey).mul(uFog2.z).toVar();
          if (march) {
            const dith = skIGN(coordinate.add(frame.mul(5.588238))).toVar();
            // Static per-pixel shadow-filter rotation is also invariant over the
            // march. Passing it in prevents a callback from rebuilding it per step.
            const shadowNoise = visibility ? skIGN(coordinate).toVar('fogShadowNoise') : null;
            // Explicit variables keep both expensive cloud taps outside Loop.
            // Build them only for the marched path, not analytic-only quality.
            const cloudNear = skCloudShadow(camPos.xz, uKeyDir).toVar();
            const cloudFar = skCloudShadow(camPos.add(dir.mul(dist)).xz, uKeyDir).toVar();
            const L = vec3(0).toVar();
            const T = float(1).toVar();
            const prev = float(0).toVar();
            Loop(steps, ({ i }): void => {
              const f = i.toFloat().add(dith).div(steps);
              const t = dist
                .mul(
                  f
                    .mul(f)
                    .mul(float(3).sub(f.mul(2)))
                    .mul(0.35)
                )
                .add(dist.mul(f.mul(f).mul(f)).mul(0.65));
              const dt = t.sub(prev).toVar();
              prev.assign(t);
              If(dt.greaterThan(1e-5), (): void => {
                const wp = camPos.add(dir.mul(t));
                const dens = skFogDensity(wp);
                If(dens.greaterThan(1e-4), (): void => {
                  const sigmaS = uFog.x.mul(dens).mul(skFogNearRamp(t));
                  const sigmaE = max(1e-7, uFog2.x.mul(dens));
                  let vis = mix(cloudNear, cloudFar, f);
                  if (visibility) vis = vis.mul(visibility(wp, shadowNoise ?? undefined));
                  // Ambient occlusion proxy: a shadowed sample sees far less sky.
                  const ambOcc = float(0.42).add(vis.mul(0.58));
                  const j = uKeyIrr.mul(vis.mul(phase)).add(ambient.mul(ambOcc));
                  const aT = exp(sigmaE.mul(dt).negate());
                  L.addAssign(T.mul(j).mul(sigmaS).mul(float(1).sub(aT)).div(sigmaE));
                  T.mulAssign(aT);
                });
              });
            });
            inscatter.assign(L);
          } else {
            // No raymarch: single scattering with a uniform visibility term, with
            // the near-field ramp folded in analytically (it averages 0.5 over the
            // first twelve metres).
            const odNear = skHeightIntegral(camPos.y, dir.y, min(dist, 12.0));
            const odS = max(0, od.sub(odNear.mul(0.5)));
            const mono = float(1).sub(exp(uFog2.x.mul(odS).negate()));
            inscatter.assign(
              uKeyIrr
                .mul(phase.mul(0.55))
                .add(ambient)
                .mul(uFog.x.div(max(1e-6, uFog2.x)))
                .mul(mono)
            );
          }
          // Pack once, before either the half-resolution store or direct composite.
          inscatter.mulAssign(preGain);
        }

        outCol.assign(inscatterOnly ? inscatter : outCol.mul(trans).add(inscatter));
      });
      return outCol;
    });
    return fogged();
  }

  return { createNode, skFogDensity, skFogAmbient, skHeightIntegral };
}
