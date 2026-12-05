import type { BufferGeometry, Material } from 'three';
import { float, uniform, uv, vec3, vec4 } from 'three/tsl';
import { Color, MeshStandardNodeMaterial, Vector3, Vector4 } from 'three/webgpu';
import type { Renderer, Texture, Node } from 'three/webgpu';

import type { SystemId } from '../core/context.ts';
import { hasOwn } from '../core/guards.ts';
import { applyDefinedPatch } from '../core/patch.ts';
import { bakeDetail, bakeMacro, bakeSurface } from './forge-tsl.ts';
import type { SurfaceNode } from './forge-tsl.ts';
import { LIBRARY, resolveName } from './library.ts';
import type { BakeDefinition } from './library.ts';
import { bakeMasks } from './masks.ts';
import { DEFAULT_PARAMS } from './params.ts';
import type {
  SurfaceParams,
  SurfaceAuthoringParams,
  SurfaceMaterialOptions,
} from './shader-tsl.ts';
import { createSurfaceNodeMaterial } from './shader-tsl.ts';
import { isGeneratedSurface, SURFACES_TSL } from './surfaces-index-tsl.ts';

/** Strict-WebGPU material library. Requires an initialized renderer to bake shared
 * detail/macro maps; authored surfaces bake lazily into packed albedo+height,
 * ORM and normal render targets on first request.
 */
interface MaterialTextureSet {
  name: string;
  size: number;
  worldSize: number;
  albedo: Texture;
  normal: Texture;
  orm: Texture;
}
/** Shadow coverage `texture(uv * scale + offset).a > threshold`. */
export interface ShadowCutout {
  texture: Texture;
  scale: number;
  offset: readonly [number, number];
  threshold: number;
}
interface MaterialSharedData {
  detailNormal: Texture;
  detailAlbedo: Texture;
  macro: Texture;
  keyDir: Node<'vec3'> & { value: Vector3 };
  keyColor: Node<'vec3'> & { value: Vector3 };
}
interface MaterialContext {
  config?: { quality?: 'low' | 'medium' | 'high' | 'ultra'; q?: { anisotropy?: number } };
  peek?(id: 'render'): {
    renderer?: Renderer;
    sunDir?: Vector3;
    activeSun?: { color: Color; intensity: number };
  } | null;
  peek?(
    id: 'sky'
  ): { keyDirection?: Vector3; keyLight?: { color: Color; intensity: number } } | null;
}
export interface MaterialOptions extends Partial<SurfaceAuthoringParams> {
  bake?: Partial<BakeDefinition>;
  three?: SurfaceMaterialOptions;
}
interface MaterialChanges {
  scale?: number;
  tint?: number;
  parallax?: number;
  normalStrength?: number;
  weather?: [number, number, number, number];
  groundY?: number;
}
interface MaterialControls {
  tile: { value: number };
  tint: { value: Color };
  parallax: { value: number };
  normal: { value: number };
  ground: { value: number };
  weather: { value: Vector4 };
}

export class MaterialSystemNode {
  declare _injectedRenderer: Renderer | undefined;
  declare renderer: Renderer;
  declare ctx: MaterialContext;
  private readonly _controls = new WeakMap<
    Material,
    { params: SurfaceParams; controls: MaterialControls; set: MaterialTextureSet }
  >();
  declare _quality: number;
  declare _anisotropy: number;
  private readonly _missing = new Set<string>();

  static readonly id = 'materials';
  static readonly deps: SystemId[] = ['render'];

  _sets: Map<string, MaterialTextureSet> = new Map();
  _materials: Map<string, MeshStandardNodeMaterial> = new Map();
  _targets: Array<{ dispose(): void }> = [];
  _shared: MaterialSharedData | null = null;
  _groundY: number = 0;

  constructor({ renderer }: { renderer?: Renderer } = {}) {
    this._injectedRenderer = renderer;
  }

  async init(ctx: MaterialContext): Promise<void> {
    this.ctx = ctx;
    const renderer = this._injectedRenderer ?? ctx.peek?.('render')?.renderer;
    const backend = renderer?.backend;
    if (
      !renderer ||
      !backend ||
      !('isWebGPUBackend' in backend) ||
      backend.isWebGPUBackend !== true
    )
      throw new Error('[materials] WebGPU renderer required');
    this.renderer = renderer;
    const q = ctx.config?.q;
    const quality = ctx.config?.quality;
    this._quality = quality === 'low' ? 0.5 : quality === 'medium' ? 0.75 : 1;
    this._anisotropy = q?.anisotropy ?? 8;
    const detail = bakeDetail(this.renderer, this._size(1024));
    const macro = bakeMacro(this.renderer, 256);
    this._targets.push(detail.albedo, detail.normal, macro);
    this._shared = {
      detailNormal: detail.normal.texture,
      detailAlbedo: detail.albedo.texture,
      macro: macro.texture,
      keyDir: uniform(
        ctx.peek?.('sky')?.keyDirection ??
          ctx.peek?.('render')?.sunDir ??
          new Vector3(0.4, 0.8, 0.4).normalize()
      ),
      keyColor: uniform(new Vector3(1, 0.9, 0.8)),
    };
  }

  update(_dt: number, ctx: MaterialContext): void {
    const light = ctx.peek?.('sky')?.keyLight ?? ctx.peek?.('render')?.activeSun;
    if (!light || !this._shared) return;
    const direction = ctx.peek?.('sky')?.keyDirection ?? ctx.peek?.('render')?.sunDir;
    if (direction) this._shared.keyDir.value = direction;
    this._shared.keyColor.value
      .set(light.color.r, light.color.g, light.color.b)
      .multiplyScalar(light.intensity);
  }

  _size(base: number): number {
    const s = Math.max(128, Math.round((base * this._quality) / 128) * 128);
    return 1 << Math.round(Math.log2(s));
  }

  _resolve(name: string): keyof typeof SURFACES_TSL {
    const key = resolveName(name);
    if (hasOwn(SURFACES_TSL, key)) return key;
    if (!this._missing.has(name)) {
      this._missing.add(name);
      console.warn(`[materials] unknown surface "${name}" — falling back to concrete`);
    }
    return 'concrete';
  }

  getTextureSet(name: string, opts: MaterialOptions = {}): MaterialTextureSet {
    if (!this._shared) throw new Error('[materials] init before requesting textures');
    const key = this._resolve(name);
    const bake = { ...LIBRARY[key].bake };
    applyDefinedPatch(bake, opts.bake ?? {});
    bake.size = this._size(bake.size);
    const cacheKey = `${key}|${bake.size}|${bake.seed}|${bake.worldSize}|${bake.relief}|${bake.tintA ?? ''}|${bake.tintB ?? ''}|${(
      bake.param ?? []
    ).join('_')}`;
    return this._sets.getOrInsertComputed(cacheKey, (): MaterialTextureSet =>
      this.#bakeTextureSet(key, bake)
    );
  }

  #bakeTextureSet(key: keyof typeof LIBRARY, bake: BakeDefinition): MaterialTextureSet {
    const tintA = new Color(bake.tintA ?? 0xffffff);
    const tintB = new Color(bake.tintB ?? 0xffffff);
    const coords = uv(),
      seed = float(bake.seed);
    let surface: SurfaceNode;
    if (isGeneratedSurface(key)) {
      const p = bake.param ?? [0, 0, 0, 0];
      surface = SURFACES_TSL[key](
        coords,
        seed,
        vec3(tintA.r, tintA.g, tintA.b),
        vec3(tintB.r, tintB.g, tintB.b),
        vec4(p[0], p[1], p[2], p[3])
      );
    } else surface = SURFACES_TSL[key](coords, seed);
    const targets = bakeSurface(this.renderer, {
      size: bake.size,
      worldSize: bake.worldSize,
      relief: bake.relief,
      surface,
    });
    for (const target of Object.values(targets)) {
      target.texture.anisotropy = this._anisotropy;
      this._targets.push(target);
    }
    return {
      name: key,
      size: bake.size,
      worldSize: bake.worldSize,
      albedo: targets.albedo.texture,
      normal: targets.normal.texture,
      orm: targets.orm.texture,
    };
  }

  get(name: string, opts: MaterialOptions = {}): MeshStandardNodeMaterial {
    const key = this._resolve(name);
    const matKey =
      key +
      '|' +
      Object.entries(opts)
        .sort(([a], [b]): number => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, value]): string => `${k}=${JSON.stringify(value)}`)
        .join(',');
    return this._materials.getOrInsertComputed(matKey, (name): MeshStandardNodeMaterial =>
      this.#createMaterial(key, name, opts)
    );
  }

  #createMaterial(
    key: keyof typeof LIBRARY,
    matKey: string,
    opts: MaterialOptions
  ): MeshStandardNodeMaterial {
    const def = LIBRARY[key];
    if (def.three?.physical && opts.three?.physical === false)
      throw new Error(`[materials] "${key}" requires its authored physical material`);
    const set = this.getTextureSet(key, opts);
    const { bake, three, ...surface } = opts;
    const p: SurfaceParams = { ...DEFAULT_PARAMS };
    applyDefinedPatch(p, def.mat);
    applyDefinedPatch(p, surface);
    p.groundY = opts.groundY ?? this._groundY;
    const layerCap =
      this.ctx.config?.quality === 'low'
        ? 8
        : this.ctx.config?.quality === 'medium'
          ? 12
          : this.ctx.config?.quality === 'ultra'
            ? 32
            : 16;
    p.parallaxLayers = Math.min(p.parallaxLayers ?? 22, layerCap);
    const tileScale = p.uvMode === 'mesh' ? p.scale : 1 / p.scale;
    const controls = {
      tile: uniform(tileScale),
      tint: uniform(new Color(p.tint)),
      parallax: uniform(p.parallax),
      normal: uniform(p.normalStrength),
      ground: uniform(p.groundY),
      weather: uniform(new Vector4(...p.weather)),
    };
    p.tileNode = controls.tile;
    p.tintNode = controls.tint.toVec3();
    p.parallaxNode = controls.parallax;
    p.normalAmpNode = controls.normal;
    p.groundNode = controls.ground;
    p.weatherNode = controls.weather;
    const shared = this._shared;
    if (!shared) throw new Error('[materials] init before requesting materials');
    const mat = createSurfaceNodeMaterial(set, p, shared, { ...def.three, ...three });
    mat.name = matKey;
    mat.userData.owParams = p;
    mat.userData.owControls = controls;
    this._controls.set(mat, { params: p, controls, set });
    return mat;
  }

  /** Depth-only caster coverage of a surface material: `null` when solid, a
   * mesh-UV albedo-alpha cutout, or `undefined` when only its node graph can
   * reproduce the mask (unknown materials, projected or detiled cutouts). */
  shadowCutout(material: Material): ShadowCutout | null | undefined {
    const owned = this._controls.get(material);
    if (!owned) return undefined;
    const p = owned.params;
    if (!p.alphaMask) return null;
    if (p.uvMode !== 'mesh' || p.detile > 0) return undefined;
    return {
      texture: owned.set.albedo,
      scale: p.scale,
      offset: p.offset,
      threshold: material.alphaTest,
    };
  }

  bakeMasks(
    geometry: BufferGeometry,
    opts: Parameters<typeof bakeMasks>[1]
  ): ReturnType<typeof bakeMasks> {
    return bakeMasks(geometry, opts);
  }
  tune(
    material: MeshStandardNodeMaterial,
    changes: MaterialChanges = {}
  ): MeshStandardNodeMaterial {
    const owned = this._controls.get(material);
    if (!owned) return material;
    const { controls: c, params: p } = owned;
    if (changes.scale !== undefined) {
      c.tile.value = p.uvMode === 'mesh' ? changes.scale : 1 / changes.scale;
      p.scale = changes.scale;
    }
    if (changes.tint !== undefined) c.tint.value.set(changes.tint);
    if (changes.parallax !== undefined) c.parallax.value = changes.parallax;
    if (changes.normalStrength !== undefined) c.normal.value = changes.normalStrength;
    if (changes.weather !== undefined) c.weather.value.fromArray(changes.weather);
    if (changes.groundY !== undefined) c.ground.value = changes.groundY;
    return material;
  }

  setGroundLevel(y: number): void {
    this._groundY = y;
    for (const material of this._materials.values()) this.tune(material, { groundY: y });
  }

  dispose(): void {
    for (const material of this._materials.values()) material.dispose();
    for (const target of this._targets) target.dispose();
    this._materials.clear();
    this._sets.clear();
    this._targets.length = 0;
    this._shared = null;
  }
}

export { MaterialSystemNode as MaterialSystem };
