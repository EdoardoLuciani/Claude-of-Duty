import type {
  Material,
  MeshPhysicalMaterialParameters,
  MeshStandardMaterialParameters,
} from 'three';
import type { MeshPhysicalNodeMaterialNodeProperties } from 'three/src/materials/nodes/MeshPhysicalNodeMaterial.js';
import type TextureNode from 'three/src/nodes/accessors/TextureNode.js';
import type NodeBuilder from 'three/src/nodes/core/NodeBuilder.js';
import {
  abs,
  Break,
  cameraPosition,
  cameraViewMatrix,
  clamp,
  cross,
  dFdx,
  dFdy,
  diffuseColor,
  dot,
  float,
  Fn,
  fract,
  frontFacing,
  If,
  int,
  length,
  Loop,
  materialMetalness,
  materialRoughness,
  max,
  mix,
  normalize,
  normalMap,
  normalViewGeometry,
  normalWorldGeometry,
  positionWorld,
  smoothstep,
  step,
  texture,
  transformDirection,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
  vertexColor,
} from 'three/tsl';
import {
  Color,
  MeshPhysicalNodeMaterial,
  MeshStandardNodeMaterial,
  NodeMaterialObserver,
  UniformNode,
  Vector2,
  Vector3,
  Vector4,
} from 'three/webgpu';
import type {
  ConstNode,
  Node,
  NormalMapNode,
  PhysicalLightingModel,
  Texture,
  VarNode,
  VertexColorNode,
} from 'three/webgpu';

import { isRecord } from '../core/guards.ts';
import { DETAIL, DETAIL_NORMAL, MACRO } from './forge-tsl.ts';
import type { MaterialName } from './library.ts';
import { hash11 } from './noise-tsl.ts';

// Three adds shader-node fields to its base parameters; the surface system owns those inputs.
type MaterialGraphInputs = keyof MeshPhysicalNodeMaterialNodeProperties;

/** Physical-only values require the physical constructor; shader graphs are not authoring options. */
export type SurfaceMaterialOptions =
  | (Omit<MeshStandardMaterialParameters, MaterialGraphInputs> & { physical?: false })
  | (Omit<MeshPhysicalMaterialParameters, MaterialGraphInputs> & { physical: true });

export interface SurfaceParams {
  uvMode: 'planar' | 'mesh';
  scale: number;
  parallax: number;
  detail: [number, number, number, number];
  macro: [number, number, number, number];
  macroBig: [number, number, number];
  transmittance: number;
  detile: number;
  under: UnderLayer | null;
  weather: [number, number, number, number];
  wear: [number, number, number];
  wearMaterial: [number, number, number];
  wearColor: number;
  dustColor: number;
  tint: number;
  normalStrength: number;
  roughness: [number, number, number];
  metalness: number;
  maskMetal: boolean;
  alphaMask: boolean;
  vertexMasks: boolean;
}
/** A second surface that takes over from the low spots of the first: brick where render has
 * fallen, rust where paint has chipped, sand lying in paving joints. */
interface UnderLayer {
  name: MaterialName;
  /** Rough share of the area it covers where the vertex masks are zero. */
  amount: number;
  /** How strongly the first surface's height, vertex wear and vertex grime move the edge. */
  by: [height: number, wear: number, grime: number];
  scale?: number;
  tint?: number;
  metalness?: number;
  /** Edge softness; loose sand blends, broken render does not. */
  soft?: number;
  /** Extra reach at the foot of a wall, where rising damp blows render off, and the height in
   * metres at which it ends. */
  foot?: [reach: number, height: number];
  /** Bare render round each hole, where only the paint has gone: extra reach, then colour. */
  coat?: [reach: number, tint: number];
}
interface TileMaps {
  /** Albedo, with height in alpha. */
  albedo: Texture;
  /** Tile size and peak-to-trough relief, in metres. */
  metres: number;
  depth: number;
}
/** One layer of the baked surface library. */
interface LayerMaps extends TileMaps {
  /** Normal x and y, roughness, occlusion (or metal). */
  relief: Texture;
}
interface AtlasMaps extends TileMaps {
  normal: Texture;
  orm: Texture;
}
export type SurfaceMaps = LayerMaps | AtlasMaps;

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
/**
 * Three refreshes every draw of a node material, in case a node changed a per-object value.
 * Surface nodes hold constants and world meshes never move, so Three's ordinary comparison
 * (matrix, material properties, target size, lights) is enough; per-pass uniforms still update.
 */
class StaticSurfaceObserver extends NodeMaterialObserver {
  override containsNode(): boolean {
    return false;
  }
  override needsVelocity(): boolean {
    return false;
  }
}
/** Distances between which parallax fades out, and metres per grain tile on planar surfaces. */
const PARALLAX_FADE = [4, 9] as const;
const DETAIL_METRES = 0.26;
const GRIME = 0x2f2920;
const RUST = 0x6d3a1c;

const tint = (hex: number): Node<'vec3'> => uniform(new Color(hex)).toVec3();
// Keep the display texture & anisotropic footprint when temporal reconstruction
// shades fewer world pixels. No sampler change in the view or no-AA path.
const worldFootprint = (context: NodeBuilder['context']): Node<'float'> | null =>
  isRecord(context) && context.worldFootprint instanceof UniformNode
    ? context.worldFootprint.toFloat()
    : null;
function sample(map: Texture | TextureNode, coords: Node<'vec2'>, layer?: number): Node<'vec4'> {
  const tap = texture(map, coords);
  const source = layer === undefined ? tap : tap.depth(int(layer));
  return Fn(({ context }: NodeBuilder): TextureNode => {
    const foot = worldFootprint(context);
    return foot ? source.grad(dFdx(coords).mul(foot), dFdy(coords).mul(foot)) : source;
  })();
}
/** `sample`, read only where `weight` is positive and zero elsewhere. */
function sampleWhere(
  weight: Node<'float'>,
  map: Texture,
  coords: Node<'vec2'>,
  layer?: number
): Node<'vec4'> {
  return Fn(({ context }: NodeBuilder): Node<'vec4'> => {
    const foot = worldFootprint(context) ?? float(1);
    const out = vec4(0).toVar();
    // Assigned out here: derivatives are undefined inside the branch.
    const at = vec2(0).toVar(),
      dx = vec2(0).toVar(),
      dy = vec2(0).toVar();
    at.assign(coords);
    dx.assign(dFdx(coords).mul(foot));
    dy.assign(dFdy(coords).mul(foot));
    If(weight.greaterThan(0), (): void => {
      const tap = texture(map, at);
      out.assign((layer === undefined ? tap : tap.depth(int(layer))).grad(dx, dy));
    });
    return out;
  })().toVar();
}
// Geometry-based frame, independent of the sampled normal and the derivative
// of the fragment UV. World projection works on GLBs with no useful UVs.
function axisFrame(
  p: Node<'vec3'>,
  n: Node<'vec3'>,
  axis: 0 | 1 | 2,
  scale: Node<'float'>
): { uv: Node<'vec2'>; sign: Node<'float'> } {
  const component = axis === 0 ? n.x : axis === 1 ? n.y : n.z;
  const s = step(0, component).mul(2).sub(1);
  const coords =
    axis === 0
      ? vec2(p.z.negate().mul(s), p.y)
      : axis === 1
        ? vec2(p.x, p.z.negate().mul(s))
        : vec2(p.x.mul(s), p.y);
  return { uv: coords.mul(scale), sign: s };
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
  const footprint = Fn(
    ({ context }: NodeBuilder): Node<'float'> => worldFootprint(context) ?? float(1)
  )();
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
    const budget = max(mix(maxLayers, 8, clamp(abs(vt.z), 0, 1)).mul(fade), 4);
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

/** What one surface contributes at a texel; `normal` is in tangent space. */
interface Texel {
  color: Node<'vec3'>;
  height: Node<'float'>;
  normal: Node<'vec3'>;
  rough: Node<'float'>;
  ao: Node<'float'>;
  metal: Node<'float'>;
}

const blend = (a: Texel, b: Texel, t: Node<'float'>): Texel => ({
  color: mix(a.color, b.color, t).toVar(),
  height: mix(a.height, b.height, t).toVar(),
  normal: mix(a.normal, b.normal, t).toVar(),
  rough: mix(a.rough, b.rough, t).toVar(),
  ao: mix(a.ao, b.ao, t).toVar(),
  metal: mix(a.metal, b.metal, t).toVar(),
});

/**
 * Strict-WebGPU node material over a baked surface. `p` is the merged library/variant
 * parameter record; `shared` is the array from `bakeShared`. Owns neither the
 * input textures nor the geometry. `parallaxLayers` caps the relief march. Vertex RGB is
 * wear/grime/AO, never albedo.
 */
export function createSurfaceNodeMaterial(
  maps: SurfaceMaps,
  underMaps: SurfaceMaps | null,
  p: SurfaceParams,
  shared: Texture,
  parallaxLayers: number,
  threeProps: SurfaceMaterialOptions
): MeshStandardNodeMaterial {
  const { physical, ...props } = threeProps;
  const options = { color: 0xffffff, roughness: 1, metalness: 1, ...props };
  let mat: MeshStandardNodeMaterial;
  if (p.transmittance > 0) {
    const thin = new ThinSheetMaterial(options);
    thin.diffuseTransmittance.value = p.transmittance;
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
    const planar = p.uvMode === 'planar';
    const metres = p.scale * maps.metres;
    // Keep authored values uniform so materials share compiled shaders; constants specialize
    // pipelines. Only a value that adds or removes shader code may stay a JS branch.
    const scale = uniform(1 / metres);
    const normalAmp = uniform(p.normalStrength);
    const weather = uniform(new Vector4(...p.weather));
    const detailTiles =
      planar && metres >= 0.3 ? Math.max(1.2, metres / DETAIL_METRES) : p.detail[0];
    const detail = uniform(new Vector4(detailTiles, p.detail[1], p.detail[2], p.detail[3]));
    const macroParams = uniform(new Vector4(...p.macro));
    const macroBig = uniform(new Vector3(...p.macroBig));
    const roughRemap = uniform(new Vector3(...p.roughness));
    const dustColor = tint(p.dustColor),
      grimeColor = tint(GRIME);
    const worldP = positionWorld,
      geometricN = normalize(normalWorldGeometry);
    const worldN = frontFacing.select(geometricN, geometricN.negate());
    const masks = p.vertexMasks
      ? Fn((builder: NodeBuilder): ConstNode<'vec4', Vector4> | VertexColorNode =>
          builder.hasGeometryAttribute('color') ? vertexColor() : vec4(0)
        )()
      : vec4(0);
    const dist = length(cameraPosition.sub(worldP));

    const fx = axisFrame(worldP, worldN, 0, scale);
    const fy = axisFrame(worldP, worldN, 1, scale);
    const fz = axisFrame(worldP, worldN, 2, scale);
    const facing = abs(worldN);
    const alongX = facing.x.greaterThan(facing.y).and(facing.x.greaterThan(facing.z));
    const alongY = facing.y.greaterThan(facing.z);
    // Unlike the projection axis, the lighting frame must follow the real interpolated
    // normal: re-anchor the dominant tangent to it.
    const axisT = planar
      ? alongX.select(
          vec3(0, 0, fx.sign.negate()),
          alongY.select(vec3(1, 0, 0), vec3(fz.sign, 0, 0))
        )
      : null;
    const tangent = axisT ? normalize(axisT.sub(worldN.mul(dot(axisT, worldN)))).toVar() : null;
    const bitangent = tangent ? cross(worldN, tangent).toVar() : null;
    const baseUV = planar ? alongX.select(fx.uv, alongY.select(fy.uv, fz.uv)) : uv().mul(scale);
    let coords = baseUV;
    // Occlusion march follows the authored albedo height, with layers scaled to the
    // on-screen relief offset and a distance fade.
    if (p.parallax > 0 && tangent && bitangent) {
      const view = normalize(cameraPosition.sub(worldP));
      const vt = normalize(vec3(dot(view, tangent), dot(view, bitangent), dot(view, worldN)));
      const fade = smoothstep(...PARALLAX_FADE, dist).oneMinus();
      const parallaxMetres = uniform(p.parallax * p.scale * maps.depth);
      const depth = parallaxMetres.mul(scale);
      const pom = Fn((): VarNode<'vec3', Node<'vec3'>> =>
        parallaxUV(maps.albedo, baseUV, vt, depth, parallaxMetres, fade, parallaxLayers)
      )().toVar();
      coords = pom.xy;
      parallaxRayOffsets.set(mat, pom.z);
    }

    const unpack = (xy: Node<'vec2'>): Node<'vec3'> => {
      const n = xy.mul(2).sub(1);
      return vec3(n.mul(normalAmp), n.dot(n).oneMinus().max(0.01).sqrt());
    };
    const read = (
      from: SurfaceMaps,
      at: Node<'vec2'>,
      metalness: number,
      maskMetal: boolean,
      tap: (map: Texture, at: Node<'vec2'>) => Node<'vec4'> = sample
    ): Texel => {
      const alb = tap(from.albedo, at);
      if ('orm' in from) {
        const orm = tap(from.orm, at);
        const normal = unpack(tap(from.normal, at).xy);
        return { color: alb.rgb, height: alb.a, normal, rough: orm.g, ao: orm.r, metal: orm.b };
      }
      const relief = tap(from.relief, at);
      return {
        color: alb.rgb,
        height: alb.a,
        normal: unpack(relief.xy),
        rough: relief.z,
        ao: maskMetal ? float(1) : relief.w,
        metal: maskMetal ? relief.w : uniform(metalness),
      };
    };
    // Broad finish variation. Weather below uses world height and orientation.
    const macroUV = step(0.62, facing.y)
      .greaterThan(0.5)
      .select(worldP.xz, vec2(worldP.x.add(worldP.z.mul(0.63)), worldP.y));
    const mac1 = sample(shared, macroUV.mul(macroParams.x), MACRO).toVar();
    const mac2 = sample(shared, macroUV.mul(macroParams.x.mul(0.211)).add(0.37), MACRO).toVar();

    let base = read(maps, coords, p.metalness, p.maskMetal);
    const opacity = base.height;
    if (p.detile > 0) {
      // A second look at the tile, turned and rescaled, taking over in broad patches.
      const cos = 0.803,
        sin = 0.596;
      const turned = vec2(
        coords.x.mul(cos).sub(coords.y.mul(sin)),
        coords.x.mul(sin).add(coords.y.mul(cos))
      );
      const other = read(maps, turned.mul(0.617).add(vec2(0.37, 0.71)), p.metalness, p.maskMetal);
      const n = other.normal;
      other.normal = vec3(n.x.mul(cos).add(n.y.mul(sin)), n.y.mul(cos).sub(n.x.mul(sin)), n.z);
      const lead = sample(shared, worldP.xz.mul(macroParams.x.mul(5)).add(0.21), MACRO)
        .g.sub(0.5)
        .mul(2)
        .add(other.height.sub(base.height).mul(0.8));
      base = blend(base, other, smoothstep(-0.2, 0.2, lead).mul(uniform(p.detile)));
    }
    const unpainted = base.color;
    base.color = base.color.mul(tint(p.tint)).toVar();
    if (p.under && underMaps) {
      const { under } = p;
      const ratio = uniform(metres / (underMaps.metres * (under.scale ?? 1)));
      const by = uniform(new Vector3(...under.by));
      const soft = uniform(under.soft ?? 0.04);
      // World noise from 9 m down to 30 cm: loss gathers in places and leaves the rest whole.
      let reach = mac2.g
        .mul(0.4)
        .add(mac1.r.mul(0.2))
        .add(mac1.b.mul(0.25))
        .add(mac1.a.mul(0.15))
        .add(base.height.sub(0.5).mul(by.x).negate())
        .add(masks.r.mul(by.y))
        .add(masks.g.mul(by.z))
        .sub(uniform(1 - under.amount));
      if (under.foot) {
        const foot = uniform(new Vector2(...under.foot));
        const low = smoothstep(0, foot.y, worldP.y).oneMinus();
        reach = reach.add(low.mul(foot.x).mul(smoothstep(0.34, 0.72, facing.y).oneMinus()));
      }
      const cover = smoothstep(soft.negate(), soft, reach).toVar();
      if (under.coat) {
        const [margin, bare] = under.coat;
        const worn = smoothstep(-0.012, 0.012, reach.add(uniform(margin)));
        base.color = mix(base.color, unpainted.mul(tint(bare)), worn.mul(0.9)).toVar();
        base.rough = base.rough.add(worn.mul(0.05)).toVar();
      }
      const below = read(
        underMaps,
        coords.mul(ratio),
        under.metalness ?? 0,
        false,
        (map, at): Node<'vec4'> => sampleWhere(cover, map, at)
      );
      below.color = below.color.mul(tint(under.tint ?? 0xffffff));
      base = blend(base, below, cover);
      // The broken edge shades the layer it uncovers.
      base.ao = base.ao.mul(cover.mul(cover.oneMinus()).mul(1.2).oneMinus()).toVar();
    }

    let { color, height, rough: roughness, metal: metalness, ao: occlusion } = base;
    // An atlas may be wider than tall; keep its close-up grain square.
    const aspect = uniform(maps.albedo.height / maps.albedo.width);
    const detUV = coords.mul(vec2(detail.x, detail.x.mul(aspect)));
    const detFade = smoothstep(detail.w.mul(0.45), detail.w, dist).oneMinus().toVar();
    const micro = sampleWhere(detFade, shared, detUV, DETAIL);
    const tooth = micro.a.sub(0.5).mul(2);
    const dn = sampleWhere(detFade, shared, detUV, DETAIL_NORMAL).rgb.mul(2).sub(1);
    color = color
      .mul(float(1).add(tooth.mul(0.95).add(micro.r.sub(0.5).mul(1.25)).mul(detail.z).mul(detFade)))
      .toVar();
    height = clamp(height.add(tooth.mul(0.12).mul(detFade)), 0, 1).toVar();
    const normalT = normalize(
      vec3(base.normal.xy.add(dn.xy.mul(detail.y).mul(detFade)), base.normal.z)
    );

    const macro = clamp(
      mac1.r.mul(0.55).add(mac2.b.mul(0.45)).sub(0.5).mul(macroBig.x).add(0.5),
      0,
      1
    );
    color = color.mul(mix(1, macro.mul(0.92).add(0.55), macroParams.y)).toVar();
    if (p.macroBig[1] > 0) {
      const big = clamp(sample(shared, macroUV.mul(macroBig.z), MACRO).r.sub(0.5).mul(2.3), -1, 1);
      color = color.mul(big.mul(macroBig.y).add(1)).toVar();
    }
    color = color
      .mul(mix(vec3(1), vec3(1.05, 1, 0.93), mac2.r.sub(0.5).mul(macroParams.w)))
      .toVar();
    roughness = clamp(
      roughness.add(mac1.g.sub(0.5).mul(macroParams.z)).sub(tooth.mul(0.07).mul(detFade)),
      0,
      1
    ).toVar();

    if (p.weather.some((x): boolean => x > 0)) {
      const vertical = smoothstep(0.34, 0.72, facing.y).oneMinus().toVar();
      const sAxis = worldP.z.mul(worldN.x).sub(worldP.x.mul(worldN.z));
      const dust = clamp(worldN.y, 0, 1)
        .pow(2)
        .mul(weather.x)
        .mul(smoothstep(0.3, 0.8, mac1.b.mul(0.7).add(mac2.g.mul(0.5))));
      color = mix(color, dustColor, dust.mul(0.75)).toVar();
      roughness = clamp(roughness.add(dust.mul(0.3)), 0, 1).toVar();
      metalness = metalness.mul(float(1).sub(dust.mul(0.85))).toVar();
      // Vertex grime may seed runoff, but cannot enable rain on a dry material.
      const wet = vertical.mul(step(0.0001, weather.y)).toVar();
      const sN = sampleWhere(wet, shared, vec2(sAxis.mul(0.46), worldP.y.mul(0.155)), MACRO).a;
      const sFine = sampleWhere(
        wet,
        shared,
        vec2(sAxis.mul(1.35).add(0.4), worldP.y.mul(0.42)),
        MACRO
      ).g;
      const run = runoff(sAxis, worldP.y, sN.sub(0.5));
      let streak = clamp(
        wet
          .mul(run.amount)
          .mul(clamp(weather.y.mul(2.2), 0, 1.15))
          .mul(smoothstep(0.3, 0.66, sN.mul(0.72).add(sFine.mul(0.38)))),
        0,
        1
      ).toVar();
      if (p.vertexMasks) {
        streak = clamp(
          streak
            .mul(
              clamp(masks.g.mul(1.5).add(masks.b.mul(0.6)), 0, 1)
                .mul(0.75)
                .add(0.45)
            )
            .add(
              smoothstep(0.58, 0.98, masks.g)
                .mul(wet)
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
      const rust = clamp(step(0.86, run.random).mul(0.9).add(metalness.mul(0.5)), 0, 1).mul(
        float(1)
          .sub(smoothstep(0.1, 0.9, run.below))
          .mul(0.7)
          .add(0.3)
      );
      const runoffColor = mix(color.mul(0.72), grimeColor, 0.26);
      color = mix(
        color,
        mix(runoffColor, mix(color.mul(0.94), tint(RUST), 0.5), rust),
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
        mix(grimeColor, dustColor.mul(0.9), 0.35),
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
      color = mix(color, dustColor, dustWedge.mul(0.46)).toVar();
      roughness = clamp(roughness.add(dustWedge.mul(0.07)), 0, 1).toVar();
      metalness = metalness.mul(float(1).sub(dustWedge.mul(0.9))).toVar();
    }
    const cav = float(1).sub(height);
    color = mix(color, grimeColor, cav.pow(2).mul(weather.w)).toVar();
    occlusion = occlusion.mul(float(1).sub(cav.mul(weather.w).mul(0.5))).toVar();
    if (p.vertexMasks) {
      const wearMasks = uniform(new Vector3(...p.wear));
      const wearMaterial = uniform(new Vector3(...p.wearMaterial));
      const wearN = smoothstep(0.25, 0.85, mac1.b.mul(0.65).add(mac2.a.mul(0.55)));
      const wear = clamp(
        masks.r
          .mul(wearMasks.x)
          .mul(smoothstep(0.3, 0.8, height).mul(0.45).add(0.55))
          .mul(wearN.mul(1.15).add(0.25)),
        0,
        1
      );
      color = mix(color, tint(p.wearColor), wear.mul(wearMaterial.z)).toVar();
      roughness = mix(roughness, wearMaterial.x, wear).toVar();
      metalness = mix(metalness, wearMaterial.y, wear).toVar();
      const grime = masks.g
        .mul(wearMasks.y)
        .mul(cav.mul(0.65).add(0.35))
        .mul(mac2.g.mul(0.9).add(0.45));
      color = mix(color, grimeColor, grime.mul(0.8)).toVar();
      roughness = clamp(roughness.add(grime.mul(0.22)), 0, 1).toVar();
      metalness = metalness.mul(float(1).sub(grime.mul(0.8))).toVar();
      occlusion = occlusion.mul(float(1).sub(masks.b.mul(wearMasks.z))).toVar();
    }
    const rough = clamp(roughness.mul(roughRemap.x).add(roughRemap.y), roughRemap.z, 1);
    const normal =
      tangent && bitangent
        ? transformDirection(
            cameraViewMatrix,
            normalize(
              tangent.mul(normalT.x).add(bitangent.mul(normalT.y)).add(worldN.mul(normalT.z))
            )
          )
        : normalMap(normalT.mul(0.5).add(0.5));
    return { color, opacity, normal, rough, metal: clamp(metalness, 0, 1), ao: occlusion };
  })();
  // Three samples colorNode.a for the shadow overrides of materials that use alpha. This RGB graph's implicit
  // alpha is one; don't pull its surface textures/uniforms into the caster.
  // Cutout coverage still comes from the independent maskShadowNode below.
  mat.colorNode = Fn((builder: NodeBuilder): Node<'vec3'> => {
    const { material } = builder;
    if (material && 'isShadowPassMaterial' in material && material.isShadowPassMaterial === true)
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
  mat.setupObserver = (builder): NodeMaterialObserver => new StaticSurfaceObserver(builder);
  return mat;
}
