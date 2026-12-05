import { CSMFrustum } from 'three/addons/csm/CSMFrustum.js';
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import type NodeBuilder from 'three/src/nodes/core/NodeBuilder.js';
import type { FnNode } from 'three/src/nodes/tsl/TSLCore.js';
import {
  Fn,
  If,
  abs,
  add,
  dot,
  interleavedGradientNoise,
  lightPosition,
  lightTargetPosition,
  float,
  max,
  normalWorldGeometry,
  reference,
  renderGroup,
  screenCoordinate,
  sqrt,
  texture,
  uniform,
  uniformTexture,
  vec2,
  vec4,
  wgslFn,
  vogelDiskSample,
} from 'three/tsl';
/*!
 * PCF sampling adapted from Three.js (MIT).
 * Copyright © 2010-2026 three.js authors
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 */
import {
  Matrix4,
  PCFShadowMap,
  DirectionalLight,
  Vector3,
  Vector2,
  DepthTexture,
  LessEqualCompare,
  LinearFilter,
} from 'three/webgpu';
import type {
  DirectionalLightShadow,
  Node,
  PerspectiveCamera,
  ConstNode,
  VarNode,
  TextureNode,
  UniformNode,
} from 'three/webgpu';

// PCF spans neighboring depth texels on a sloping receiver. Express the
// conservative receiver bias in cascade texels, not a resolution-independent
// normalized-depth constant. Keep the authored normal offset and base bias.
const CSM_BIAS = Object.freeze({ texels: 0.5, slopeTexels: 1.5, maxSlope: 5 });
type GroupedReference<T extends string> = Node<T> & {
  setGroup(group: typeof renderGroup): GroupedReference<T>;
};
function hasReferenceGroup<T extends string>(node: Node<T>): node is GroupedReference<T> {
  return 'setGroup' in node && typeof node.setGroup === 'function';
}
function groupedReference<T extends 'float' | 'vec2'>(
  name: string,
  type: T,
  object: object
): GroupedReference<T> {
  const ref = reference(name, type, object);
  if (!hasReferenceGroup(ref)) throw new Error('[render] reference node lacks uniform grouping');
  return ref.setGroup(renderGroup);
}
type CascadeShadow = DirectionalLightShadow & { bias: number };
function cascadeBias(shadow: CascadeShadow, key: DirectionalLight): Node<'float'> {
  const field = (name: string, object: object): GroupedReference<'float'> =>
    groupedReference(name, 'float', object);
  const camera = shadow.camera;
  const width = field('right', camera).sub(field('left', camera));
  const range = field('far', camera).sub(field('near', camera));
  const mapSize = groupedReference('mapSize', 'vec2', shadow);
  const base = field('bias', shadow);
  const direction = lightPosition(key).sub(lightTargetPosition(key)).normalize();
  return Fn((): Node<'float'> => {
    const cosine = abs(dot(normalWorldGeometry, direction)).clamp(0.12, 1).toVar();
    const slope = sqrt(max(0, cosine.mul(cosine).oneMinus()))
      .div(cosine)
      .min(CSM_BIAS.maxSlope);
    return base.sub(
      width
        .div(mapSize.x)
        .mul(slope.mul(CSM_BIAS.slopeTexels).add(CSM_BIAS.texels))
        .div(max(range, 1))
    );
  })();
}

// Same five-sample Vogel/IGN PCF as Three 0.186.1's PCFShadowFilter. Only the
// parameter-node lifetime differs: one pair per shadow, not per shader build.
// Otherwise fresh reference IDs fragment the render bind group by material,
// making every draw compare/upload the same camera and light coefficients.
type PCFArguments = {
  depthTexture: DepthTexture;
  shadowCoord: Node<'vec3'>;
  shadow: CascadeShadow;
  depthLayer: Node;
};

interface PCFNodes {
  mapSize: GroupedReference<'vec2'>;
  radius: GroupedReference<'float'>;
}
const shadowFields = new WeakMap<CascadeShadow, PCFNodes>();
const stablePCFShadowFilter = Fn<PCFArguments, Node<'float'>>(
  ({ depthTexture, shadowCoord, shadow, depthLayer }): Node<'float'> => {
    const fields = shadowFields.getOrInsertComputed(shadow, (value): PCFNodes => ({
      mapSize: groupedReference('mapSize', 'vec2', value),
      radius: groupedReference('radius', 'float', value),
    }));
    const radiusScaled = fields.radius.mul(vec2(1).div(fields.mapSize).x);
    const phi = interleavedGradientNoise(screenCoordinate.xy).mul(6.28318530718);
    const compare = (i: number): Node<'float'> => {
      const uv = shadowCoord.xy.add(vogelDiskSample(float(i), float(5), phi).mul(radiusScaled));
      let depth = texture(depthTexture, uv);
      if (depthTexture.isArrayTexture) depth = depth.depth(depthLayer);
      return depth.compare(shadowCoord.z).toFloat();
    };
    return add(compare(0), compare(1), compare(2), compare(3), compare(4)).mul(1 / 5);
  }
);

// An abrupt key-light change redraws every cascade so they never disagree.
const LIGHT_CUT_ANGLE_COS = Math.cos((2 * Math.PI) / 180);
// Keep PCF taps inside a retained map, not just the slice's corners.
const COVER_MARGIN_TEXELS = 2;
const _toMap = new Matrix4();
const _slice = new CSMFrustum();
const _corners = [_slice.vertices.near, _slice.vertices.far];
const _sun = new Vector3();
export class StableCSMShadowNode extends CSMShadowNode {
  declare _stableOutput: ReturnType<CSMShadowNode['setup']>;
  declare _stableFade: boolean;
  declare _stableCascades: number;
  _cameraProjection = new Matrix4();
  _lastSun = new Vector3();
  _nextFar = 0;

  override updateFrustums(): void {
    super.updateFrustums();
    if (this.camera) this._cameraProjection.copy(this.camera.projectionMatrix);
  }

  // Called before the graph applies temporal jitter. Refit only real lens
  // changes, retaining the lights, split vectors and cached shader expression.
  // The first real frame redraws every map; warm frames drew them empty.
  prepareCascades(): void {
    const { camera, light } = this;
    // Cold setup draws all maps with Three's defaults; setup() requires a sun.
    if (!camera || !(light instanceof DirectionalLight)) return;
    const refit = !this._cameraProjection.equals(camera.projectionMatrix);
    if (refit) this.updateFrustums();
    _sun.subVectors(light.target.position, light.position).normalize();
    const refreshAll =
      refit || this._nextFar === 0 || _sun.dot(this._lastSun) < LIGHT_CUT_ANGLE_COS;
    this._lastSun.copy(_sun);
    // ShadowNode advances shadow.matrix only when it draws. A skipped layer
    // keeps its matching depth and transform for both world lighting and fog,
    // so it is reusable exactly while that transform still covers its slice.
    for (let i = 0; i < this.lights.length; i++) {
      const shadow = this.lights[i].shadow;
      if (shadow)
        shadow.autoUpdate =
          refreshAll ||
          i === 0 ||
          i === this._nextFar ||
          !this._covers(i, shadow, camera.matrixWorld);
    }
    this._nextFar = refreshAll || this._nextFar + 1 >= this.lights.length ? 1 : this._nextFar + 1;
  }

  // Every corner of cascade i's current view slice lands inside its retained map.
  _covers(
    i: number,
    shadow: Pick<DirectionalLightShadow, 'mapSize' | 'matrix'>,
    cameraWorld: Matrix4
  ): boolean {
    // Directional shadow matrices are affine: one combined transform per slice.
    this.frustums[i].toSpace(_toMap.multiplyMatrices(shadow.matrix, cameraWorld), _slice);
    const margin = COVER_MARGIN_TEXELS / shadow.mapSize.x;
    for (const corners of _corners)
      for (const { x, y, z } of corners)
        // Three's own fit can leave the far slice's tips past the far plane;
        // a retained map shares that, so only test the sides and near plane.
        if (x < margin || x > 1 - margin || y < margin || y > 1 - margin || z < 0) return false;
    return true;
  }

  override setup(builder: NodeBuilder): ReturnType<CSMShadowNode['setup']> {
    // The inherited Fn still runs setupShadowPosition for each builder/context.
    // Its camera, split and far-distance references remain live native nodes.
    if (
      !this._stableOutput ||
      this.camera === null ||
      this._stableFade !== this.fade ||
      this._stableCascades !== this.cascades
    ) {
      this._stableOutput = super.setup(builder);
      this._stableFade = this.fade;
      this._stableCascades = this.cascades;
    }
    for (const light of this.lights) {
      const shadow = light.shadow;
      if (!shadow) continue;
      if (!(this.light instanceof DirectionalLight))
        throw new Error('[render] CSM requires a directional light');
      shadow.biasNode ??= cascadeBias(shadow, this.light);
      if (builder.renderer.shadowMap.type === PCFShadowMap) {
        if (!('filterNode' in shadow) || !shadow.filterNode)
          Object.assign(shadow, { filterNode: stablePCFShadowFilter });
      } else if ('filterNode' in shadow && shadow.filterNode === stablePCFShadowFilter) {
        shadow.filterNode = null;
      }
    }
    return this._stableOutput;
  }
}

// Three's depth.compare() only emits fragment-stage WGSL. The explicit-LOD
// equivalent retains hardware comparison filtering in a compute shader.
const compareLevel =
  wgslFn(`fn cascadeCompare(depth: texture_depth_2d, comparison: sampler_comparison,
  uv: vec2<f32>, receiver: f32) -> f32 {
  return textureSampleCompareLevel(depth, comparison, uv, receiver);
}`);

interface ShadowLayer {
  matrix: Node<'mat4'>;
  depth: ReturnType<typeof uniformTexture>;
  params: Node<'vec2'>;
  split: Node<'float'>;
}

const sampleShadowLayer = (
  layer: ShadowLayer,
  point: Node<'vec3'>,
  phi: Node<'float'>
): VarNode<'float', ConstNode<'float', number>> =>
  Fn((): VarNode<'float', ConstNode<'float', number>> => {
    const h = layer.matrix.mul(vec4(point, 1)).toVar();
    const uvz = h.xyz.div(h.w).toVar();
    const result = float(1).toVar();
    If(
      uvz.x
        .greaterThanEqual(0)
        .and(uvz.x.lessThanEqual(1))
        .and(uvz.y.greaterThanEqual(0))
        .and(uvz.y.lessThanEqual(1))
        .and(uvz.z.greaterThan(0))
        .and(uvz.z.lessThan(1)),
      (): void => {
        const uv = vec2(uvz.x, uvz.y.oneMinus());
        const receiver = max(0, uvz.z.sub(layer.params.x));
        const tap = (i: number): Node<'float'> => {
          const tapUV = uv.add(vogelDiskSample(float(i), float(4), phi).mul(layer.params.y));
          return Fn<[], Node<'float'>>((_, builder): Node<'float'> =>
            builder.shaderStage === 'compute'
              ? compareLevel({
                  depth: layer.depth,
                  comparison: layer.depth,
                  uv: tapUV,
                  receiver,
                }).toFloat()
              : layer.depth.sample(tapUV).compare(receiver).toFloat()
          )();
        };
        // Four Vogel taps, built in order 0..3 as before.
        result.assign(tap(0).add(tap(1)).add(tap(2)).add(tap(3)).mul(0.25));
      }
    );
    return result;
  })();

/** Four Vogel taps for both the fog march and the foreground key. Read each
 * retained depth texture together with the world shadow matrix that produced it. */
export function createCascadeReceiver(
  csm: CSMShadowNode,
  camera: PerspectiveCamera
): {
  visibility: FnNode<
    [Vector3 | Node<'vec3'>, number | Node<'float'> | Node<'uint'> | undefined],
    Node<'float'>
  >;
  dispose: () => void;
} {
  const placeholders: DepthTexture[] = [];
  const identity = new Matrix4();
  const layers = Array.from(
    { length: csm.cascades },
    (
      _,
      index
    ): {
      matrix: UniformNode<'mat4', Matrix4>;
      depth: TextureNode;
      params: UniformNode<'vec2', Vector2>;
      split: UniformNode<'float', number>;
    } => {
      // Texture uniforms are deduplicated by initial texture UUID. A distinct
      // placeholder per cascade prevents three later maps sharing one binding.
      const empty = new DepthTexture(1, 1);
      empty.compareFunction = LessEqualCompare;
      empty.minFilter = empty.magFilter = LinearFilter;
      placeholders.push(empty);
      const shadow = (): DirectionalLightShadow | undefined => csm.lights[index]?.shadow;
      const matrix = uniform(identity)
        .setGroup(renderGroup)
        .onRenderUpdate((): Matrix4 => shadow()?.matrix ?? identity);
      const depth = uniformTexture(empty).onRenderUpdate(
        (): DepthTexture => shadow()?.map?.depthTexture ?? empty
      );
      const params = uniform(new Vector2())
        .setGroup(renderGroup)
        .onRenderUpdate((_frame, self): Vector2 => {
          const s = shadow();
          if (s)
            self.value.set(
              (2.2 * (s.camera.right - s.camera.left)) /
                s.mapSize.x /
                (s.camera.far - s.camera.near),
              1.6 / s.mapSize.x
            );
          return self.value;
        });
      const split = uniform(0)
        .setGroup(renderGroup)
        .onRenderUpdate((): number => (csm.breaks[index] ?? 0) * Math.min(camera.far, csm.maxFar));
      return { matrix, depth, params, split };
    }
  );
  const view = uniform(camera.matrixWorldInverse).setGroup(renderGroup);
  const visibility = Fn<[Node<'vec3'>, Node<'float'> | undefined], Node<'float'>>(
    ([point, noise = interleavedGradientNoise(screenCoordinate.xy)]): VarNode<
      'float',
      ConstNode<'float', number>
    > => {
      const distance = view.mul(vec4(point, 1)).z.negate().toVar();
      const phi = noise.mul(6.28318530718).toVar();
      const result = float(1).toVar();
      let branch;
      for (const layer of layers) {
        const condition = distance.lessThan(layer.split);
        // A void body: returning the assign node would emit `return` in this inline Fn().
        const body = (): void => {
          result.assign(sampleShadowLayer(layer, point, phi));
        };
        branch = branch ? branch.ElseIf(condition, body) : If(condition, body);
      }
      return result;
    }
  );
  return {
    visibility,
    dispose: (): void => {
      for (const empty of placeholders) empty.dispose();
    },
  };
}
