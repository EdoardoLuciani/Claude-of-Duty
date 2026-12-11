import type ComputeNode from 'three/src/nodes/gpgpu/ComputeNode.js';
import {
  Fn,
  If,
  float,
  globalId,
  ivec2,
  max,
  min,
  select,
  texture,
  textureLoad,
  textureStore,
  uniform,
  vec2,
  vec3,
  vec4,
  wgslFn,
} from 'three/tsl';
import { HalfFloatType, StorageTexture, Vector2 } from 'three/webgpu';
import type { Node } from 'three/webgpu';
import type { TextureNode } from 'three/webgpu';

import type { VolumetricBuildOptions } from '../sky/volumetrics.ts';

type FogBuilder = (inputs: VolumetricBuildOptions) => Node<'vec3'> | Node<'vec4'>;
/** Relative depth difference at which a half-resolution sample's weight halves;
 * the quadratic falloff lets the closest-depth sample dominate across edges. */
const DEPTH_TOLERANCE = 0.02;
/** Sky depth sorts behind all geometry when picking the nearest representative pixel. */
const SKY_DEPTH = 1e9;
const decodeResolvedDepth = wgslFn(
  `fn decodeResolvedDepth(a: f32) -> f32 {
    return unpack2x16float(pack2x16float(vec2f(a, 0.0)) & 65520u).x - 1.0;
  }`
);

/** Native compute passes scheduled by the render graph. The shadowed march runs at
 * half world resolution; a display-resolution pass keeps the exact analytic transmittance and
 * upsamples inscatter with depth-aware weights. Publish the full-resolution storage
 * texture directly so haze does not materialize an extra identity RTT. */
export function createFogCompute(
  fog: FogBuilder,
  inputs: VolumetricBuildOptions & { depth: TextureNode },
  resolved: TextureNode | null = null
): {
  computeNodes: readonly [ComputeNode, ComputeNode];
  textureNode: TextureNode;
  setSize(width: number, height: number, worldWidth: number, worldHeight: number): void;
  dispose(): void;
} {
  const output = new StorageTexture();
  output.type = HalfFloatType;
  output.generateMipmaps = false;
  output.name = 'Volumetric fog compute';
  // RGB: marched inscatter; A: the representative pixel's linear depth (0 = sky).
  const half = new StorageTexture();
  half.type = HalfFloatType;
  half.generateMipmaps = false;
  half.name = 'Volumetric fog inscatter';
  const dispatch = [1, 1, 1];
  const halfDispatch = [1, 1, 1];
  const halfSize = uniform(new Vector2(1, 1));
  const size = uniform(new Vector2(1, 1));
  const world = uniform(new Vector2(1, 1));
  const depth = inputs.depth;
  const depthAt = (pixel: Node<'vec2'>): Node<'float'> => {
    const uv = pixel.add(0.5).div(world);
    return depth.sample(uv).r;
  };

  // March the centre of a continuous 2x2 footprint. At a depth discontinuity
  // alternate nearest and farthest geometry so the upsampler has samples on
  // both sides. Only an all-sky footprint can represent sky.
  const marchKernel = Fn((): void => {
    const texel = globalId.xy;
    If(
      texel.x.lessThan(halfSize.x.toUint()).and(texel.y.lessThan(halfSize.y.toUint())),
      (): void => {
        const base = texel.toVec2().mul(2);
        const last = world.sub(1);
        const pick = base.toVar();
        const pickDepth = float(0).toVar();
        const lo = float(SKY_DEPTH).toVar(),
          hi = float(0).toVar(),
          sum = float(0).toVar();
        const nearest = texel.x.add(texel.y).bitAnd(1).equal(0);
        for (let i = 0; i < 4; i++) {
          const pixel = min(base.add(vec2(i & 1, i >> 1)), last);
          const d = depthAt(pixel).toVar();
          lo.assign(min(lo, d));
          hi.assign(max(hi, d));
          sum.addAssign(d);
          // Raw sky depth (0) already loses the farthest pick.
          const key = select(nearest.and(d.lessThanEqual(1e-6)), float(SKY_DEPTH), d);
          if (i === 0) {
            pickDepth.assign(key);
          } else {
            If(select(nearest, key.lessThan(pickDepth), key.greaterThan(pickDepth)), (): void => {
              pick.assign(pixel);
              pickDepth.assign(key);
            });
          }
        }
        // On a continuous surface the footprint represents its centre. Alternating
        // the min/max corner here checkerboards even a single sloping ceiling.
        const coherent = lo.greaterThan(0).and(hi.sub(lo).lessThan(lo.mul(DEPTH_TOLERANCE)));
        const coordinate = select(coherent, min(base.add(0.5), last), pick).add(0.5);
        const stored = select(
          coherent,
          sum.mul(0.25),
          select(pickDepth.greaterThanEqual(SKY_DEPTH), float(0), pickDepth)
        );
        const inscatter = fog({
          ...inputs,
          depth: stored,
          uv: coordinate.div(world),
          inscatterOnly: true,
        });
        textureStore(half, texel, vec4(inscatter, stored));
      }
    );
  })();

  const compositeKernel = Fn((): void => {
    If(globalId.x.lessThan(size.x.toUint()).and(globalId.y.lessThan(size.y.toUint())), (): void => {
      // Match fragment pixel centres; keep pass inputs in the native graph
      // so TRAA retains its render-pipeline jitter callbacks.
      const coordinate = globalId.xy.toVec2().add(0.5);
      let pixelDepth: Node<'float'>;
      let fogColor: VolumetricBuildOptions['color'] = inputs.color;
      if (resolved) {
        const sampleResolved = textureLoad(resolved, ivec2(globalId.xy)).toVar();
        pixelDepth = decodeResolvedDepth({ a: sampleResolved.a }).toFloat().toVar();
        fogColor = sampleResolved;
      } else {
        pixelDepth = depth.sample(coordinate.div(size)).r.toVar();
      }
      // Bilinear footprint over the four nearest half-resolution texels, reweighted
      // by depth similarity. Sky samples (depth 0) carry no weight; the pixel's own
      // texel is geometry whenever the pixel is, so a fogged pixel's weight is nonzero.
      const position = coordinate.div(size).mul(world).mul(0.5).sub(0.5);
      const origin = position.floor();
      const f = position.sub(origin);
      const lastTexel = halfSize.sub(1);
      const halfTexture = texture(half);
      const toRelative = float(1).div(max(pixelDepth, 1e-4).mul(DEPTH_TOLERANCE)).toVar();
      const sum = vec3(0).toVar();
      const weight = float(0).toVar();
      for (let i = 0; i < 4; i++) {
        const ox = i & 1,
          oy = i >> 1;
        const at = origin.add(vec2(ox, oy)).clamp(vec2(0), lastTexel);
        const sample = textureLoad(halfTexture, ivec2(at)).toVar();
        const bilinear = (ox ? f.x : f.x.oneMinus()).mul(oy ? f.y : f.y.oneMinus());
        const relative = sample.a.sub(pixelDepth).mul(toRelative);
        const w = select(
          sample.a.lessThanEqual(1e-6),
          float(0),
          bilinear.add(1e-4).div(relative.mul(relative).add(1))
        );
        sum.addAssign(sample.rgb.mul(w));
        weight.addAssign(w);
      }
      const color = fog({
        ...inputs,
        color: fogColor,
        depth: pixelDepth,
        uv: coordinate.div(size),
        inscatter: sum.div(max(weight, 1e-6)),
      });
      textureStore(output, globalId.xy, vec4(color, 1));
    });
  })();
  // Native compute(node, dispatch, workgroups) selects dispatchSize for arrays.
  // @types exposes setCount(), but that method is absent from the pinned runtime.
  const marchNode = marchKernel.computeKernel([8, 8, 1]).setName('Volumetric fog march');
  marchNode.dispatchSize = halfDispatch;
  const compositeNode = compositeKernel.computeKernel([8, 8, 1]).setName('Volumetric fog');
  compositeNode.dispatchSize = dispatch;
  return {
    computeNodes: [marchNode, compositeNode],
    textureNode: texture(output),
    setSize(width, height, worldWidth, worldHeight): void {
      size.value.set(width, height);
      world.value.set(worldWidth, worldHeight);
      halfSize.value.set(Math.ceil(worldWidth / 2), Math.ceil(worldHeight / 2));
      output.setSize(width, height, 1);
      half.setSize(halfSize.value.x, halfSize.value.y, 1);
      dispatch[0] = Math.ceil(width / 8);
      dispatch[1] = Math.ceil(height / 8);
      halfDispatch[0] = Math.ceil(halfSize.value.x / 8);
      halfDispatch[1] = Math.ceil(halfSize.value.y / 8);
    },
    dispose(): void {
      marchNode.dispose();
      compositeNode.dispose();
      half.dispose();
      output.dispose();
    },
  };
}
