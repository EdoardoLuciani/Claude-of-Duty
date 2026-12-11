import type {
  Material,
  Vector3,
  MeshStandardMaterialParameters,
  MeshPhysicalMaterialParameters,
} from 'three';
import type { MeshPhysicalNodeMaterialNodeProperties } from 'three/src/materials/nodes/MeshPhysicalNodeMaterial.js';
import type TextureNode from 'three/src/nodes/accessors/TextureNode.js';
import type NodeBuilder from 'three/src/nodes/core/NodeBuilder.js';
import {
  Break,
  Fn,
  If,
  Loop,
  abs,
  cameraPosition,
  cameraViewMatrix,
  clamp,
  cross,
  dFdx,
  dFdy,
  diffuseColor,
  dot,
  exp2,
  float,
  fract,
  int,
  frontFacing,
  length,
  max,
  mix,
  materialMetalness,
  materialRoughness,
  modelWorldMatrixInverse,
  normalLocal,
  normalMap,
  normalViewGeometry,
  normalWorldGeometry,
  normalize,
  positionLocal,
  positionWorld,
  smoothstep,
  step,
  texture,
  transformNormalToView,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
  vertexColor,
} from 'three/tsl';
import {
  Color,
  Vector4,
  MeshPhysicalNodeMaterial,
  MeshStandardNodeMaterial,
  UniformNode,
} from 'three/webgpu';
import type { Node, PhysicalLightingModel, Texture } from 'three/webgpu';
import type { ConstNode, JoinNode, NormalMapNode, VarNode, VertexColorNode } from 'three/webgpu';

import { hash11 } from './noise-tsl.ts';

// Three adds shader-node fields to its base parameters; the surface system owns those inputs.
type MaterialGraphInputs = keyof MeshPhysicalNodeMaterialNodeProperties;

/** Physical-only values require the physical constructor; shader graphs are not authoring options. */
export type SurfaceMaterialOptions =
  | (Omit<MeshStandardMaterialParameters, MaterialGraphInputs> & { physical?: false })
  | (Omit<MeshPhysicalMaterialParameters, MaterialGraphInputs> & { physical: true });

export interface SurfaceParams {
  uvMode: 'planar' | 'triplanar' | 'mesh';
  localSpace: boolean;
  scale: number;
  offset: [number, number];
  parallax: number;
  parallaxFade: [number, number];
  parallaxLayers?: number;
  detail: [number, number, number, number];
  detailWorld: number;
  macro: [number, number, number, number];
  macroBig: [number, number, number, number];
  patch: [number, number, number, number];
  cloth: [number, number];
  macroRelief: number;
  detile: number;
  weather: [number, number, number, number];
  wear: [number, number, number, number];
  wearMaterial: [number, number, number, number];
  wearColor: number;
  dustColor: number;
  grimeColor: number;
  rustColor: number;
  tint: number;
  normalStrength: number;
  roughness: [number, number, number?];
  aoStrength: number;
  alphaMask: boolean;
  vertexMasks: boolean;
}
interface SurfaceTextureSet {
  name?: string;
  albedo: Texture;
  normal: Texture;
  orm: Texture;
}
interface SharedSurfaceMaps {
  detail: Texture;
  macro: Texture;
}

class ThinSheetMaterial extends MeshPhysicalNodeMaterial {
  static override get type(): string {
    return 'ThinSheetMaterial';
  }

  readonly diffuseTransmittance = uniform(0);

  override setupLightingModel(): PhysicalLightingModel {
    const model = super.setupLightingModel();
    const reflect = model.direct.bind(model);
    const tau = this.diffuseTransmittance;
    model.direct = (light, builder): void => {
      reflect(light, builder);
      // Lambertian BTDF: irradiance on the far side times its transmitted
      // fraction / pi. lightColor already includes this light's visibility.
      const n = frontFacing.select(normalViewGeometry, normalViewGeometry.negate());
      const cosBack = dot(n, light.lightDirection.toVec3()).negate().max(0);
      const rho = diffuseColor.rgb.saturate();
      // Approximate one pass through the dye from the reflected colour's
      // two passes. Keep weave variation, and bound R + T per channel.
      const transmit = rho.sqrt().mul(tau).min(rho.oneMinus());
      const diffuse = light.reflectedLight.directDiffuse;
      const transmitted = light.lightColor
        .toVec3()
        .mul(transmit)
        .mul(cosBack.mul(1 / Math.PI));
      diffuse.assign(diffuse.toVec3().add(transmitted));
    };
    return model;
  }
}
const tint = (hex: number | string): ConstNode<'vec3', Vector3> => {
  const c = new Color(hex);
  return vec3(c.r, c.g, c.b);
};
// Keep the display texture footprint when temporal reconstruction shades fewer
// world pixels. No sampler change in the view, stock controls or no-AA path.
function sample(map: Texture | TextureNode, coords: Node<'vec2'>, layer?: number): Node<'vec4'> {
  const tap = texture(map, coords);
  const source = layer === undefined ? tap : tap.depth(int(layer));
  return Fn(({ context }: NodeBuilder): TextureNode => {
    if (
      context &&
      typeof context === 'object' &&
      'worldMipBias' in context &&
      context.worldMipBias instanceof UniformNode
    )
      return source.bias(context.worldMipBias.toFloat());
    return source;
  })();
}
function worldFootprintScale(): Node<'float'> {
  return Fn(({ context }: NodeBuilder): Node<'float'> => {
    if (
      context &&
      typeof context === 'object' &&
      'worldMipBias' in context &&
      context.worldMipBias instanceof UniformNode
    )
      return exp2(context.worldMipBias.toFloat());
    return float(1);
  })();
}
const axisNormal = (n: Node<'vec3'>, axis: 0 | 1 | 2, sign: Node<'float'>): JoinNode<'vec3'> =>
  axis === 0
    ? vec3(sign.mul(n.z), n.y, sign.negate().mul(n.x))
    : axis === 1
      ? vec3(n.x, sign.mul(n.z), sign.negate().mul(n.y))
      : vec3(sign.mul(n.x), n.y, sign.mul(n.z));

// Geometry-based frame, independent of the sampled normal and the derivative
// of the fragment UV. World projection works on GLBs with no useful UVs.
function axisFrame(
  p: Node<'vec3'>,
  n: Node<'vec3'>,
  axis: 0 | 1 | 2,
  scale: number | Node<'float'>,
  offset: Node<'vec2'>
): { uv: Node<'vec2'>; sign: Node<'float'>; axis: 0 | 2 | 1 } {
  const component = axis === 0 ? n.x : axis === 1 ? n.y : n.z;
  const s = step(0, component).mul(2).sub(1);
  const coords =
    axis === 0
      ? vec2(p.z.negate().mul(s), p.y)
      : axis === 1
        ? vec2(p.x, p.z.negate().mul(s))
        : vec2(p.x.mul(s), p.y);
  return { uv: coords.mul(scale).add(offset), sign: s, axis };
}

const cross2 = (a: Node<'vec2'>, b: Node<'vec2'>): Node<'float'> => a.x.mul(b.y).sub(a.y.mul(b.x));
const parallaxRayOffsets = new WeakMap<Material, Node<'float'>>();

/** Distance in metres along the current view ray from the geometric triangle to
 * the POM-marched virtual relief surface, or null for non-parallax materials. */
export function getParallaxRayOffset(material: Material): Node<'float'> | null {
  return parallaxRayOffsets.get(material) ?? null;
}

// Explicit gradients remain stable inside the divergent height march; sampling
// the alpha of the authored albedo tile without grad chooses the wrong mip.
// Returns (u, v, rayDistMetres) so prePass velocity can reproject the virtual
// relief point without running a second height march.
function parallaxUV(
  map: Texture,
  uv0: Node<'vec2'>,
  vt: Node<'vec3'>,
  depth: Node<'float'>,
  parallaxMetres: Node<'float'>,
  fade: Node<'float'>,
  maxLayers: number
): VarNode<'vec3', Node<'vec3'>> {
  const result = vec3(uv0, 0).toVar();
  // Explicit assignments keep derivatives outside the non-uniform march branch.
  // Scale UV derivatives to the display footprint so subnative TSR marches the
  // same height mip and layer density as native.
  const footprint = worldFootprintScale();
  const dx = vec2(0).toVar(),
    dy = vec2(0).toVar();
  dx.assign(dFdx(uv0).mul(footprint));
  dy.assign(dFdy(uv0).mul(footprint));
  const height = (at: Node<'vec2'>): Node<'float'> => texture(map, at).grad(dx, dy).a.oneMinus();
  If(depth.greaterThan(0).and(fade.greaterThan(0.001)), (): void => {
    const coords = uv0.toVar();
    const invCos = float(1)
      .div(max(abs(vt.z), 0.3))
      .toVar();
    const travel = vt.xy.mul(invCos).mul(depth).mul(fade).toVar();
    // Invert the screen-to-UV gradients to measure the full relief offset in pixels.
    // Keep the authored budget up close; don't march in subpixel increments.
    const pixels = vec2(cross2(travel, dy), cross2(dx, travel))
      .length()
      .div(max(cross2(dx, dy).abs(), 1e-20));
    const budget = max(mix(float(maxLayers), 8, clamp(abs(vt.z), 0, 1)).mul(fade), 4);
    const nl = pixels.clamp(1, budget).toVar();
    const layer = float(1).div(nl).toVar();
    const stepUv = travel.mul(layer).toVar();
    const cur = float(0).toVar();
    const h = height(coords).toVar();
    const lastHeight = float(0).toVar();
    Loop(48, ({ i }): void => {
      // Break appends itself to the TSL stack; returning it appends it twice.
      If(cur.greaterThanEqual(h).or(float(i).greaterThanEqual(nl)), (): void => {
        Break();
      });
      lastHeight.assign(h);
      coords.subAssign(stepUv);
      h.assign(height(coords));
      cur.addAssign(layer);
    });
    const prev = coords.add(stepUv);
    const after = h.sub(cur);
    const before = lastHeight.sub(cur).add(layer);
    // At a crossing after <= 0 and before >= 0. Negate both terms so the
    // epsilon guard cannot turn the negative denominator positive.
    const mixWeight = clamp(after.negate().div(max(before.sub(after), 0.0001)), 0, 1);
    const hitFrac = max(cur.sub(layer.mul(mixWeight)), 0);
    result.assign(
      vec3(mix(coords, prev, mixWeight), hitFrac.mul(parallaxMetres).mul(fade).mul(invCos))
    );
  });
  return result;
}

function runoff(
  sAxis: Node<'float'>,
  y: Node<'float'>,
  wobble: Node<'float'>
): { amount: Node<'float'>; random: Node<'float'>; below: Node<'float'> } {
  const u = sAxis.mul(1.55),
    cell = u.floor(),
    lat = fract(u);
  const r0 = hash11(cell.mul(1.37).add(3.1));
  const r1 = hash11(cell.mul(2.71).add(11.7));
  const src = smoothstep(0.3, 0.62, r0)
    .mul(r1.mul(0.45).add(0.55))
    .mul(lat.mul(Math.PI).sin().pow(2))
    .mul(r0.mul(0.45).add(0.8));
  const jitter = r1.mul(1.2).add(r0.mul(0.5));
  const below = y
    .add(jitter)
    .div(2.85)
    .floor()
    .add(1)
    .mul(2.85)
    .sub(jitter)
    .add(wobble.mul(0.2))
    .sub(y);
  const run = smoothstep(0, 0.15, below).mul(smoothstep(0.15, 1.65, below).oneMinus());
  return { amount: clamp(run.mul(src), 0, 1), random: r1, below };
}

/**
 * Strict-WebGPU node material for the packed procedural surface textures.
 * `p` is the merged library/variant parameter record; `shared` holds the
 * detail albedo/normal and macro maps. Owns neither the input textures nor the
 * baked geometry. Keeps vertex RGBA as wear/grime/AO/tint masks, not albedo.
 */
export function createSurfaceNodeMaterial(
  set: SurfaceTextureSet,
  p: SurfaceParams,
  shared: SharedSurfaceMaps,
  threeProps: SurfaceMaterialOptions = {}
): MeshStandardNodeMaterial {
  const { physical, ...props } = threeProps;
  const sheet = p.cloth[0] > 0;
  const options = { color: 0xffffff, roughness: 1, metalness: 1, dithering: true, ...props };
  let mat: MeshStandardNodeMaterial;
  if (sheet) {
    const thin = new ThinSheetMaterial(options);
    thin.diffuseTransmittance.value = p.cloth[0];
    mat = thin;
  } else {
    mat = physical ? new MeshPhysicalNodeMaterial(options) : new MeshStandardNodeMaterial(options);
  }
  // A JS record of shared expressions, not a TSL function returning a struct:
  // consuming color/opacity must not also build the unrelated normal channels.
  const channels = ((): {
    color: Node<'vec3'>;
    opacity: Node<'float'>;
    normal: Node<'vec3'> | NormalMapNode;
    rough: Node<'float'>;
    metal: Node<'float'>;
    ao: Node<'float'>;
  } => {
    const projected = p.uvMode !== 'mesh';
    // Keep these values uniform so materials share compiled shaders; constants specialize pipelines.
    const scale = uniform(projected ? 1 / p.scale : p.scale);
    const normalAmp = uniform(p.normalStrength);
    const weather = uniform(new Vector4(...p.weather));
    const offset = vec2(...p.offset);
    const worldP = positionWorld,
      geometricN = normalize(normalWorldGeometry);
    const worldN = frontFacing.select(geometricN, geometricN.negate());
    const localP = positionLocal,
      localN = normalize(normalLocal);
    const surfP = p.localSpace ? localP : worldP;
    const surfN = p.localSpace ? localN : geometricN;
    const faceN = frontFacing.select(surfN, surfN.negate());
    const maskColor = p.vertexMasks
      ? Fn((builder: NodeBuilder): ConstNode<'vec4', Vector4> | VertexColorNode =>
          builder.hasGeometryAttribute('color') ? vertexColor() : vec4(0)
        )()
      : null;

    const fx = axisFrame(surfP, faceN, 0, scale, offset);
    const fy = axisFrame(surfP, faceN, 1, scale, offset);
    const fz = axisFrame(surfP, faceN, 2, scale, offset);
    const weight = abs(faceN).pow(vec3(5));
    const w = weight.div(max(weight.x.add(weight.y).add(weight.z), 0.0001));
    const dominant = w.x
      .greaterThan(w.y)
      .and(w.x.greaterThan(w.z))
      .select(float(0), w.y.greaterThan(w.z).select(float(1), float(2)));
    const frame = {
      uv: dominant.equal(0).select(fx.uv, dominant.equal(1).select(fy.uv, fz.uv)),
      sign: dominant.equal(0).select(fx.sign, dominant.equal(1).select(fy.sign, fz.sign)),
    };
    // Unlike the projection axis, the lighting frame must follow the real
    // interpolated normal. Re-anchor the dominant tangent as the GLSL hook did.
    const axisT =
      p.uvMode === 'planar'
        ? dominant
            .equal(0)
            .select(
              vec3(0, 0, fx.sign.negate()),
              dominant.equal(1).select(vec3(1, 0, 0), vec3(fz.sign, 0, 0))
            )
        : null;
    const tangent = axisT ? normalize(axisT.sub(faceN.mul(dot(axisT, faceN)))).toVar() : null;
    const bitangent = axisT ? cross(faceN, tangent!).toVar() : null;
    const anchoredNormal = (n: Node<'vec3'>): Node<'vec3'> =>
      tangent!.mul(n.x).add(bitangent!.mul(n.y)).add(faceN.mul(n.z));
    const baseUV = projected ? frame.uv : uv().mul(scale).add(offset);
    const dist = length(cameraPosition.sub(worldP));
    let coords = baseUV;
    // Occlusion march follows the authored albedo height, with layers scaled to the
    // on-screen relief offset and a distance fade. Triplanar uses the non-marching fallback.
    if (p.parallax > 0 && p.uvMode === 'planar') {
      const view = p.localSpace
        ? normalize(modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz.sub(localP))
        : normalize(cameraPosition.sub(worldP));
      const vt = normalize(vec3(dot(view, tangent!), dot(view, bitangent!), dot(view, faceN)));
      const fade = smoothstep(p.parallaxFade[0], p.parallaxFade[1], dist).oneMinus();
      const parallaxMetres = uniform(p.parallax);
      const depth = parallaxMetres.mul(scale);
      const map = set.albedo;
      const layers = p.parallaxLayers ?? 22;
      const pom = Fn((): VarNode<'vec3', Node<'vec3'>> =>
        parallaxUV(map, baseUV, vt, depth, parallaxMetres, fade, layers)
      )().toVar();
      coords = pom.xy;
      parallaxRayOffsets.set(mat, pom.z);
    }

    let alb: Node<'vec4'>, orm: Node<'vec3'>, nT: Node<'vec3'> | undefined, nP: Node<'vec3'> | null;
    const unpack = (tex: Node<'vec4'>): Node<'vec3'> =>
      normalize(
        vec3(
          tex.r.mul(2).sub(1).mul(normalAmp),
          tex.g.mul(2).sub(1).mul(normalAmp),
          tex.b.mul(2).sub(1)
        )
      );
    const mapAt = (f: { uv: Node<'vec2'> }): Node<'vec4'> => sample(set.albedo, f.uv);
    const ormAt = (f: { uv: Node<'vec2'> }): Node<'vec3'> => sample(set.orm, f.uv).rgb;
    const normalAt = (f: { uv: Node<'vec2'>; sign: Node<'float'> }): Node<'vec3'> =>
      unpack(sample(set.normal, f.uv));
    if (p.uvMode === 'triplanar') {
      alb = mapAt(fx).mul(w.x).add(mapAt(fy).mul(w.y)).add(mapAt(fz).mul(w.z)).toVar();
      orm = ormAt(fx).mul(w.x).add(ormAt(fy).mul(w.y)).add(ormAt(fz).mul(w.z)).toVar();
      nP = normalize(
        axisNormal(normalAt(fx), 0, fx.sign)
          .mul(w.x)
          .add(axisNormal(normalAt(fy), 1, fy.sign).mul(w.y))
          .add(axisNormal(normalAt(fz), 2, fz.sign).mul(w.z))
      ).toVar();
    } else {
      if (p.parallax > 0 && p.uvMode === 'planar') {
        // At subnative scales, a 2x2 coarse quad straddling a sharp mip-0 POM cliff
        // spikes dFdx(coords) into coarse mips; keep foreshortened slopes intact
        // while capping coarse-quad spikes relative to the display-scaled base UV grad.
        const foot = worldFootprintScale().toVar();
        const dxBase = dFdx(baseUV).mul(foot).toVec2().toVar();
        const dyBase = dFdy(baseUV).mul(foot).toVec2().toVar();
        const dxPom = dFdx(coords).mul(foot).toVec2().toVar();
        const dyPom = dFdy(coords).mul(foot).toVec2().toVar();
        const cap = foot.greaterThan(0.999).select(float(1e6), float(2.0)).toVar();
        const sx = cap
          .mul(length(dxBase))
          .div(max(length(dxPom), 1e-10))
          .min(1);
        const sy = cap
          .mul(length(dyBase))
          .div(max(length(dyPom), 1e-10))
          .min(1);
        const gx = dxPom.mul(sx).toVec2().toVar();
        const gy = dyPom.mul(sy).toVec2().toVar();
        alb = texture(set.albedo, coords).grad(gx, gy).toVar();
        orm = texture(set.orm, coords).grad(gx, gy).rgb.toVar();
        nT = unpack(texture(set.normal, coords).grad(gx, gy)).toVar();
      } else {
        alb = sample(set.albedo, coords).toVar();
        orm = sample(set.orm, coords).rgb.toVar();
        nT = unpack(sample(set.normal, coords)).toVar();
      }
      if (p.detile > 0) {
        const coords2 = vec2(
          coords.x.mul(0.803).sub(coords.y.mul(0.596)),
          coords.x.mul(0.596).add(coords.y.mul(0.803))
        )
          .mul(0.617)
          .add(vec2(0.37, 0.71));
        const alb2 = sample(set.albedo, coords2);
        const orm2 = sample(set.orm, coords2).rgb;
        const n2 = unpack(sample(set.normal, coords2));
        const blend = clamp(
          sample(
            shared.macro,
            surfP.xz
              .add(surfP.y.mul(0.7))
              .mul(p.macro[0] * 5)
              .add(0.21)
          )
            .g.sub(0.36)
            .mul(2.4),
          0,
          1
        ).mul(p.detile);
        let weightA = float(1).sub(blend).toVar();
        let weightB = blend.toVar();
        const threshold = max(weightA, weightB).sub(0.18);
        weightA = max(weightA.sub(threshold), 0).toVar();
        weightB = max(weightB.sub(threshold), 0).toVar();
        const inv = float(1).div(max(weightA.add(weightB), 0.0001));
        alb = alb.mul(weightA).add(alb2.mul(weightB)).mul(inv).toVar();
        orm = orm.mul(weightA).add(orm2.mul(weightB)).mul(inv).toVar();
        nT = normalize(nT.mul(weightA).add(n2.mul(weightB))).toVar();
      }
      nP = p.uvMode === 'planar' ? anchoredNormal(nT).toVar() : null;
    }

    let color = alb.rgb;
    let occlusion = orm.r;
    let roughness = orm.g;
    let metalness = orm.b;
    const detailTiles =
      p.uvMode === 'mesh' || !(p.detailWorld > 0) || p.scale < 0.3
        ? p.detail[0]
        : Math.max(1.2, p.scale / p.detailWorld);
    const detUV = (p.uvMode === 'triplanar' ? frame.uv : coords).mul(detailTiles);
    const detFade = smoothstep(p.detail[3] * 0.45, p.detail[3], dist).oneMinus();
    const micro = sample(shared.detail, detUV, 0);
    const tooth = micro.a.sub(0.5).mul(2);
    const dn = sample(shared.detail, detUV, 1).rgb.mul(2).sub(1);
    color = color
      .mul(
        float(1).add(tooth.mul(0.95).add(micro.r.sub(0.5).mul(1.25)).mul(p.detail[2]).mul(detFade))
      )
      .toVar();
    occlusion = occlusion
      .mul(
        float(1).sub(
          max(tooth.negate(), 0)
            .mul(0.3 * p.detail[2])
            .mul(detFade)
        )
      )
      .toVar();
    let height = clamp(alb.a.add(tooth.mul(0.16).mul(detFade)), 0, 1).toVar();
    if (p.uvMode === 'mesh') {
      nT = normalize(vec3(nT!.xy.add(dn.xy.mul(p.detail[1]).mul(detFade)), nT!.z));
    } else {
      const dP =
        p.uvMode === 'planar'
          ? anchoredNormal(dn)
          : dominant
              .equal(0)
              .select(
                axisNormal(dn, 0, fx.sign),
                dominant.equal(1).select(axisNormal(dn, 1, fy.sign), axisNormal(dn, 2, fz.sign))
              );
      const component = dP.sub(faceN.mul(dot(dP, faceN)));
      nP = normalize(nP!.add(component.mul(p.detail[1]).mul(detFade))).toVar();
    }

    // Broad finish variation follows the selected projection space, including wear/grime.
    // Environmental weather below still uses world height and orientation.
    const macroUV = step(0.62, abs(faceN.y))
      .greaterThan(0.5)
      .select(surfP.xz, vec2(surfP.x.add(surfP.z.mul(0.63)), surfP.y));
    const mac1 = sample(shared.macro, macroUV.mul(p.macro[0]));
    const mac2 = sample(shared.macro, macroUV.mul(p.macro[0] * 0.211).add(0.37));
    const macro = clamp(
      mac1.r.mul(0.55).add(mac2.b.mul(0.45)).sub(0.5).mul(p.macroBig[0]).add(0.5),
      0,
      1
    );
    color = color.mul(mix(1, macro.mul(0.92).add(0.55), p.macro[1])).toVar();
    if (p.macroBig[1] > 0) {
      const bigUV = macroUV.mul(p.macroBig[2]);
      const big = clamp(
        sample(shared.macro, bigUV)
          .r.mul(0.62)
          .add(sample(shared.macro, bigUV.mul(0.37).add(0.61)).b.mul(0.38))
          .sub(0.5)
          .mul(2.3),
        -1,
        1
      );
      color = color.mul(big.mul(p.macroBig[1]).add(1)).toVar();
      roughness = clamp(roughness.sub(big.mul(p.macroBig[1] * 0.55)), 0, 1).toVar();
    }
    color = color.mul(mix(vec3(1), vec3(1.05, 1, 0.93), mac2.r.sub(0.5).mul(p.macro[3]))).toVar();
    roughness = clamp(
      roughness
        .add(mac1.g.sub(0.5).mul(p.macro[2]))
        .add(mac1.a.sub(0.5).mul(0.16))
        .sub(tooth.mul(0.07).mul(detFade)),
      0,
      1
    ).toVar();
    if (p.macroRelief > 0 && projected && !p.localSpace) {
      const mUV = macroUV.mul(p.macro[0]);
      const dx = sample(shared.macro, mUV.add(vec2(0.035, 0))).b.sub(mac1.b);
      const dy = sample(shared.macro, mUV.add(vec2(0, 0.035))).b.sub(mac1.b);
      const up = step(0.62, abs(worldN.y));
      const tilt = vec3(dx.negate(), 0, dy.negate()).mul(p.macroRelief).mul(up);
      nP = normalize(nP!.add(tilt.sub(worldN.mul(dot(worldN, tilt))))).toVar();
      color = color.mul(float(1).sub(mac1.b.sub(0.5).mul(0.16).mul(up))).toVar();
    }

    const vertical = smoothstep(0.34, 0.72, abs(worldN.y)).oneMinus();
    const sAxis = worldP.z.mul(worldN.x).sub(worldP.x.mul(worldN.z));
    if (p.patch[0] > 0) {
      const cell = vec2(sAxis, worldP.y)
        .div(Math.max(p.patch[1], 0.4))
        .add(mac2.rg.sub(0.5).mul(0.35));
      const id = cell.floor(),
        cf = cell.sub(id);
      const r0 = hash11(id.x.mul(7.31).add(id.y.mul(13.77)).add(5.1));
      const r1 = hash11(id.x.mul(3.17).add(id.y.mul(9.41)).add(21.3));
      const r2 = hash11(id.x.mul(11.93).add(id.y.mul(4.73)).add(37.7));
      const r3 = hash11(id.x.mul(5.51).add(id.y.mul(17.29)).add(53.9));
      const lo = vec2(r1.mul(0.3).add(0.05), r2.mul(0.3).add(0.05));
      const hi = vec2(r2.mul(0.26).negate().add(0.95), r3.mul(0.26).negate().add(0.95));
      const feather = r1.mul(0.03).add(0.028);
      const a0 = smoothstep(lo, lo.add(feather), cf);
      const a1 = smoothstep(hi.sub(feather), hi, cf).oneMinus();
      const mask = a0.x
        .mul(a0.y)
        .mul(a1.x)
        .mul(a1.y)
        .mul(step(1 - p.patch[0], r0))
        .mul(vertical);
      const warm = r3.greaterThan(0.48);
      const sign = warm.select(float(1), float(-1));
      color = color.mul(float(1).add(sign.mul(p.patch[2]).mul(mask))).toVar();
      color = color
        .mul(mix(vec3(1), warm.select(vec3(0.975, 0.988, 1.02), vec3(1.03, 1.008, 0.968)), mask))
        .toVar();
      roughness = clamp(roughness.add(mask.mul(p.patch[3])), 0, 1).toVar();
      const lip = mask.mul(float(1).sub(mask)).mul(4);
      color = color.mul(lip.mul(0.13).add(1)).toVar();
      height = clamp(height.add(mask.mul(0.07)).add(lip.mul(0.05)), 0, 1).toVar();
    }
    if (p.weather.some((x): boolean => x > 0)) {
      const dust = clamp(worldN.y, 0, 1)
        .pow(2)
        .mul(weather.x)
        .mul(smoothstep(0.3, 0.8, mac1.b.mul(0.7).add(mac2.g.mul(0.5))));
      color = mix(color, tint(p.dustColor), dust.mul(0.75)).toVar();
      roughness = clamp(roughness.add(dust.mul(0.3)), 0, 1).toVar();
      metalness = metalness.mul(float(1).sub(dust.mul(0.85))).toVar();
      const sN = sample(shared.macro, vec2(sAxis.mul(0.46), worldP.y.mul(0.155))).a;
      const sFine = sample(shared.macro, vec2(sAxis.mul(1.35).add(0.4), worldP.y.mul(0.42))).g;
      const run = runoff(sAxis, worldP.y, sN.sub(0.5));
      let streak = clamp(
        vertical
          .mul(run.amount)
          .mul(clamp(weather.y.mul(2.2), 0, 1.15))
          .mul(smoothstep(0.3, 0.66, sN.mul(0.72).add(sFine.mul(0.38)))),
        0,
        1
      ).toVar();
      if (p.vertexMasks) {
        const v = maskColor!;
        streak = clamp(
          streak
            .mul(
              clamp(v.g.mul(1.5).add(v.b.mul(0.6)), 0, 1)
                .mul(0.75)
                .add(0.45)
            )
            .add(
              smoothstep(0.58, 0.98, v.g)
                .mul(vertical)
                .mul(
                  smoothstep(0.2, 0.7, sN.mul(0.6).add(sFine.mul(0.55)))
                    .mul(0.45)
                    .add(0.55)
                )
            ),
          0,
          1
        ).toVar();
      }
      // Vertex grime may seed runoff, but cannot enable rain on a dry material.
      streak = streak.mul(step(0.0001, weather.y)).toVar();
      const rust = clamp(step(0.86, run.random).mul(0.9).add(metalness.mul(0.5)), 0, 1).mul(
        float(1)
          .sub(smoothstep(0.1, 0.9, run.below))
          .mul(0.7)
          .add(0.3)
      );
      const runoffColor = mix(color.mul(0.72), tint(p.grimeColor), 0.26);
      color = mix(
        color,
        mix(runoffColor, mix(color.mul(0.94), tint(p.rustColor), 0.5), rust),
        streak
      ).toVar();
      roughness = clamp(roughness.add(streak.mul(0.09)), 0, 1).toVar();
      metalness = metalness.mul(float(1).sub(streak.mul(0.35))).toVar();
      const above = worldP.y;
      const band = smoothstep(0.02, 0.22, above).oneMinus();
      const spray = smoothstep(0.1, max(weather.z, 0.101), above).oneMinus();
      const splash = vertical
        .mul(max(band, spray.pow(2).mul(0.85)))
        .mul(step(0.0001, weather.z))
        .mul(
          smoothstep(0.25, 0.72, mac1.b.mul(0.7).add(mac2.g.mul(0.4)))
            .mul(0.45)
            .add(0.55)
        );
      color = mix(
        color.mul(float(1).sub(splash.mul(0.35))),
        mix(tint(p.grimeColor), tint(p.dustColor).mul(0.9), 0.35),
        splash.mul(0.42)
      ).toVar();
      // The damp ground band shares splash enablement, not cavity grime's weight.
      roughness = clamp(
        roughness
          .add(splash.mul(0.16))
          .sub(band.mul(vertical).mul(0.1).mul(step(0.0001, weather.z))),
        0,
        1
      ).toVar();
      occlusion = occlusion.mul(float(1).sub(splash.mul(0.18))).toVar();
      metalness = metalness.mul(float(1).sub(splash.mul(0.7))).toVar();
      const wedgeH = mac1.r.mul(0.6).add(mac2.b.mul(0.7)).mul(0.18).add(0.26);
      const wedge = vertical.mul(smoothstep(wedgeH.mul(0.25), wedgeH, above).oneMinus());
      const dustWedge = clamp(
        wedge.pow(2).mul(smoothstep(0.2, 0.8, mac2.g).mul(0.5).add(0.7)),
        0,
        1
      ).mul(step(0.0001, weather.z));
      color = mix(color, tint(p.dustColor), dustWedge.mul(0.46)).toVar();
      roughness = clamp(roughness.add(dustWedge.mul(0.07)), 0, 1).toVar();
      metalness = metalness.mul(float(1).sub(dustWedge.mul(0.9))).toVar();
    }
    const cav = float(1).sub(height);
    color = mix(color, tint(p.grimeColor), cav.pow(2).mul(weather.w)).toVar();
    occlusion = occlusion.mul(float(1).sub(cav.mul(weather.w).mul(0.5))).toVar();
    if (p.vertexMasks) {
      const v = maskColor!;
      const wearN = smoothstep(0.25, 0.85, mac1.b.mul(0.65).add(mac2.a.mul(0.55)));
      const wear = clamp(
        v.r
          .mul(p.wear[0])
          .mul(smoothstep(0.3, 0.8, height).mul(0.45).add(0.55))
          .mul(wearN.mul(1.15).add(0.25)),
        0,
        1
      );
      color = mix(color, tint(p.wearColor), wear.mul(p.wearMaterial[3])).toVar();
      roughness = mix(roughness, p.wearMaterial[0], wear).toVar();
      metalness = mix(metalness, p.wearMaterial[1], wear).toVar();
      const grime = v.g.mul(p.wear[1]).mul(cav.mul(0.65).add(0.35)).mul(mac2.g.mul(0.9).add(0.45));
      color = mix(color, tint(p.grimeColor), grime.mul(0.8)).toVar();
      roughness = clamp(roughness.add(grime.mul(0.22)), 0, 1).toVar();
      metalness = metalness.mul(float(1).sub(grime.mul(0.8))).toVar();
      occlusion = occlusion.mul(float(1).sub(v.b.mul(p.wear[2]))).toVar();
    }
    const fold = p.cloth[1];
    if (fold > 0 && projected && !p.localSpace) {
      const foldUV = vec2(
        worldP.x.add(worldP.z.mul(0.63)),
        worldP.y.mul(0.7).add(worldP.z.mul(0.4))
      ).mul(3.4);
      const f0 = sample(shared.macro, foldUV).b;
      const dx = sample(shared.macro, foldUV.add(vec2(0.05, 0))).b.sub(f0);
      const dy = sample(shared.macro, foldUV.add(vec2(0, 0.05))).b.sub(f0);
      nP = normalize(nP!.add(vec3(dx.negate(), dy.negate(), 0).mul(fold * 9))).toVar();
      color = color.mul(float(1).sub(f0.sub(0.5).mul(fold * 0.9))).toVar();
    }
    color = color.mul(uniform(new Color(p.tint)).toVec3()).toVar();
    const rough = clamp(
      roughness.mul(p.roughness[0]).add(p.roughness[1]),
      Math.max(p.roughness[2] ?? 0.06, 0.015),
      1
    );
    const ao = float(1).add(occlusion.sub(1).mul(p.aoStrength));
    const normal =
      p.uvMode === 'mesh'
        ? normalMap(nT!.mul(0.5).add(0.5))
        : p.localSpace
          ? normalize(transformNormalToView(nP!))
          : normalize(cameraViewMatrix.mul(vec4(nP!, 0)).xyz);
    return {
      color,
      opacity: alb.a,
      normal,
      rough,
      metal: clamp(metalness, 0, 1),
      ao,
    };
  })();
  // Three samples colorNode.a for shadow overrides. This RGB graph's implicit
  // alpha is one; don't pull its surface textures/uniforms into the caster.
  // Cutout coverage still comes from the independent maskShadowNode below.
  mat.colorNode = Fn((builder: NodeBuilder): Node<'vec3'> => {
    const { material } = builder;
    if ('isShadowPassMaterial' in material && material.isShadowPassMaterial === true)
      return vec3(1);
    return channels.color;
  })();
  if (p.alphaMask) {
    mat.opacityNode = channels.opacity;
    // Shadow passes replace the material; keep the cutout instead of the whole card.
    mat.maskShadowNode = channels.opacity.greaterThan(mat.alphaTest);
  }
  mat.normalNode = channels.normal;
  mat.roughnessNode = channels.rough.mul(materialRoughness);
  mat.metalnessNode = channels.metal.mul(materialMetalness);
  mat.aoNode = channels.ao;
  mat.name = `ow_${set.name ?? 'surface'}`;
  return mat;
}
