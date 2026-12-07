import type { Camera } from 'three';
import GTAONode from 'three/addons/tsl/display/GTAONode.js';
import type NodeBuilder from 'three/src/nodes/core/NodeBuilder.js';
import {
  abs,
  acos,
  clamp,
  cos,
  cross,
  dot,
  float,
  Fn,
  getScreenPositionFromClip,
  getViewPosition,
  If,
  int,
  interleavedGradientNoise,
  isBackgroundDepth,
  Loop,
  mat3,
  max,
  min,
  mix,
  normalize,
  PI,
  rand,
  screenCoordinate,
  sin,
  textureLoad,
  textureSize,
  uint,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type { Node, NodeMaterial, TextureNode } from 'three/webgpu';

/*!
 * Horizon kernel adapted from Three.js GTAONode (r187).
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

/** Half-resolution GTAO for the game's perspective WebGPU camera. Keep Three's
 * target, noise, frame scheduling and clear; specialize only the horizon shader. */
export class PerspectiveGTAO extends GTAONode {
  declare _material: NodeMaterial;
  declare _ao: () => Node<'float'>;
  declare _resolution: Node<'vec2'>;
  declare _noiseNode: TextureNode;
  declare _cameraProjectionMatrix: Node<'mat4'>;
  declare _cameraProjectionMatrixInverse: Node<'mat4'>;
  declare _temporalDirection: Node<'float'>;
  declare _temporalOffset: Node<'float'>;

  constructor(
    private readonly raw: TextureNode,
    private readonly normals: { sample(uv: Node<'vec2'>): Node<'vec3'> } & Node<'vec3'>,
    camera: Camera
  ) {
    super(raw, normals, camera);
  }

  override setup(builder: NodeBuilder): ReturnType<GTAONode['setup']> {
    const output = super.setup(builder);
    this._ao = (): Node<'float'> => this.horizons();
    this._material.fragmentNode = this._ao();
    return output;
  }

  private horizons(): Node<'float'> {
    const proj = this._cameraProjectionMatrix;
    const inv = this._cameraProjectionMatrixInverse;
    return Fn((): Node<'float'> => {
      const at = uv();
      const g = this.raw.gather().sample(at);
      const depth = min(min(g.x, g.y), min(g.z, g.w)).toConst();
      isBackgroundDepth(depth).discard();
      const size = textureSize(this.raw, uint(0)).toVec2().toConst();
      const center = at.mul(size).floor().toConst();
      const view = getViewPosition(at, depth, inv).toVec3().toConst();
      const normal = this.normals.sample(at).normalize().toConst();
      const viewDir = normalize(view.negate()).toConst();
      const clip = proj.mul(vec4(view, 1)).toConst();
      // Steps are in the view XY plane, so project only the offset's XY.
      // Retain the same divide and screen transform for both candidate UVs.
      const clipScale = vec2(proj.element(0).x, proj.element(1).y).toConst();
      const invRadius = this.radius.reciprocal().toConst();
      const xScale = inv.element(0).x.toConst();
      const yScale = inv.element(1).y.toConst();
      const zScale = inv.element(2).w.toConst();
      const last = inv.element(3).toConst();

      const noiseUv = vec2(at.x, at.y.oneMinus()).mul(
        this._resolution.div(textureSize(this._noiseNode, uint(0)).toVec2())
      );
      const randomVec = this._noiseNode.sample(noiseUv).xyz.mul(2).sub(1);
      const tangent = vec3(randomVec.xy, 0).normalize();
      const bitangent = vec3(tangent.y.negate(), tangent.x, 0);
      const kernel = mat3(tangent, bitangent, vec3(0, 0, 1));
      const jitter = interleavedGradientNoise(screenCoordinate.add(this._temporalOffset)).add(
        rand(at.add(this._temporalDirection.mul(0.02)).mul(2).sub(1))
      );
      const directions = this.samples.value < 30 ? 3 : 5;
      const steps = Math.ceil(this.samples.value / directions);
      const ao = float(0).toVar();
      Loop({ start: int(0), end: int(directions), type: 'int', condition: '<' }, ({ i }): void => {
        const angle = float(i).div(directions).mul(PI).add(this._temporalDirection).toConst();
        const dir = kernel.mul(vec3(cos(angle), sin(angle), 0)).toConst();
        const clipDir = vec4(dir.xy.mul(clipScale).mul(this.radius), 0, 0).toConst();
        const b = normalize(cross(dir, viewDir)).toConst();
        const t = cross(b, viewDir).toConst();
        const projected = normal.sub(b.mul(dot(normal, b))).toConst();
        const projectedLen = projected.length().toConst();
        const n = projected.div(max(projectedLen, 0.0001)).toConst();
        const nSin = dot(n, t).toConst();
        const nCos = clamp(dot(n, viewDir), 0, 1).toConst();
        const angleN = nSin
          .greaterThanEqual(0)
          .select(float(1), float(-1))
          .mul(acos(nCos))
          .toConst();
        const initial = dot(viewDir, cross(n, b)).toConst();
        const h = vec2(initial, initial.negate()).toVar();

        const extend = (sampleUV: Node<'vec2'>, horizon: Node<'float'>): void => {
          const texel = sampleUV.mul(size).floor().toConst();
          If(
            sampleUV.x
              .greaterThan(0)
              .and(sampleUV.x.lessThan(1))
              .and(sampleUV.y.greaterThan(0))
              .and(sampleUV.y.lessThan(1))
              .and(texel.x.notEqual(center.x).or(texel.y.notEqual(center.y))),
            (): void => {
              // The stock nearest-depth sample loads floor(UV * size), too.
              const d = textureLoad(this.raw, texel.toIVec2()).r.toConst();
              // Sparse inverse of Three's perspective matrix. Its fourth column
              // retains the TAA jitter and any asymmetric projection offset.
              const ndc = vec2(sampleUV.x, sampleUV.y.oneMinus()).mul(2).sub(1);
              const w = zScale.mul(d).add(last.w).toConst();
              const dz = last.z.div(w).sub(view.z).toConst();
              If(abs(dz).lessThan(this.thickness), (): void => {
                const xy = ndc.mul(vec2(xScale, yScale)).add(last.xy).div(w);
                const delta = vec3(xy.sub(view.xy), dz).toConst();
                const len = delta.length().toConst();
                const slope = dot(viewDir, delta).div(max(len, 0.0001));
                const f = min(len.mul(invRadius), 1).toConst();
                horizon.assign(mix(max(horizon, slope), horizon, f.mul(f)));
              });
            }
          );
        };
        Loop(int(steps), ({ i: j }): void => {
          const s = float(j)
            .add(1)
            .add(jitter)
            .mul(1 / steps)
            .toConst();
          const offset = clipDir.mul(s.mul(s)).toConst();
          extend(getScreenPositionFromClip(clip.add(offset)).toVec2().toConst(), h.x);
          extend(getScreenPositionFromClip(clip.sub(offset)).toVec2().toConst(), h.y);
        });

        // Cosine-weighted inner integral (Activision GTAO paper, Eq. 7).
        const term = (angle: Node<'float'>): Node<'float'> => {
          const twice = angle.mul(2);
          return cos(twice.sub(angleN)).negate().add(nCos).add(twice.mul(nSin));
        };
        ao.addAssign(
          projectedLen.mul(
            term(acos(h.y))
              .add(term(acos(h.x).negate()))
              .mul(0.25)
          )
        );
      });
      ao.assign(clamp(ao.div(directions), 0, 1));
      ao.assign(ao.pow(this.scale));
      return ao;
    })();
  }
}
