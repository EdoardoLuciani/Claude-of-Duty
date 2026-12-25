import { MeshStandardMaterial } from 'three';
import type { Material } from 'three';
import { DataTexture, SRGBColorSpace } from 'three/webgpu';
import type { MeshStandardNodeMaterial, Renderer, Texture } from 'three/webgpu';

import type { EngineContext, SystemId } from '../core/context.ts';
import { loadGLTF } from '../core/gltf-loader.ts';
import { applyDefinedPatch } from '../core/patch.ts';
import { isSingleMaterialMesh } from '../core/three-guards.ts';
import { bakeShared } from './forge-tsl.ts';
import { LIBRARY } from './library.ts';
import type { MaterialName } from './library.ts';
import { DEFAULT_PARAMS } from './params.ts';
import type { SurfaceMaps, SurfaceMaterialOptions, SurfaceParams } from './shader-tsl.ts';
import { createSurfaceNodeMaterial } from './shader-tsl.ts';

const SURFACES_URL = 'models/props/world-surfaces.runtime.glb';

/** Shadow coverage `texture(uv * scale + offset).a > threshold`. */
export interface ShadowCutout {
  texture: Texture;
  scale: number;
  offset: readonly [number, number];
  threshold: number;
}
type MaterialContext = Pick<EngineContext, 'config' | 'get'>;
export interface MaterialOptions extends Partial<SurfaceParams> {
  three?: SurfaceMaterialOptions;
}

const texel = (r: number, g: number, b: number, a: number): DataTexture => {
  const map = new DataTexture(new Uint8Array([r, g, b, a]), 1, 1);
  map.needsUpdate = true;
  return map;
};

/** World surface materials over the baked surface library. Requires an initialized strict
 * WebGPU renderer, which also bakes the shared detail and macro map. */
export class MaterialSystem {
  private readonly injectedRenderer: Renderer | undefined;
  declare renderer: Renderer;
  declare private ctx: MaterialContext;
  private readonly surfaces = new WeakMap<Material, { params: SurfaceParams; maps: SurfaceMaps }>();
  private readonly maps = new Map<string, SurfaceMaps>();
  private readonly materials = new Map<string, MeshStandardNodeMaterial>();
  private readonly owned: Array<{ dispose(): void }> = [];
  declare private shared: Texture;

  static readonly id = 'materials';
  static readonly deps: SystemId[] = ['render'];

  constructor({ renderer }: { renderer?: Renderer } = {}) {
    this.injectedRenderer = renderer;
  }

  async init(ctx: MaterialContext): Promise<void> {
    this.ctx = ctx;
    const renderer = this.injectedRenderer ?? ctx.get('render').renderer;
    const { backend } = renderer;
    if (!('isWebGPUBackend' in backend) || backend.isWebGPUBackend !== true)
      throw new Error('[materials] WebGPU renderer required');
    this.renderer = renderer;
    const { quality } = ctx.config;
    const shared = bakeShared(renderer, quality === 'low' ? 512 : 1024);
    this.owned.push(shared);
    this.shared = shared.texture;

    const clear = texel(255, 255, 255, 255);
    clear.colorSpace = SRGBColorSpace;
    this.addMaps('glass', { albedo: clear, relief: texel(128, 128, 20, 255), metres: 1, depth: 0 });

    const { scene } = await loadGLTF(renderer, SURFACES_URL);
    scene.traverse((object): void => {
      if (!isSingleMaterialMesh(object)) return;
      // One carrier triangle per layer; only its material's maps and sizes matter.
      const { material, geometry } = object;
      if (!(material instanceof MeshStandardMaterial)) return;
      this.addMaps(material.name, {
        albedo: material.map!,
        relief: material.roughnessMap!,
        metres: Number(material.userData.metres),
        depth: Number(material.userData.relief),
      });
      material.dispose();
      geometry.dispose();
    });
  }

  /** Serve loaded maps under `name`. The material system owns the textures from here on. */
  addMaps(name: string, maps: SurfaceMaps): void {
    const textures =
      'relief' in maps ? [maps.albedo, maps.relief] : [maps.albedo, maps.normal, maps.orm];
    for (const map of textures) map.anisotropy = this.ctx.config.q.anisotropy;
    this.owned.push(...textures);
    this.maps.set(name, maps);
  }

  get(name: MaterialName, opts: MaterialOptions = {}): MeshStandardNodeMaterial {
    const key = `${name}|${JSON.stringify(opts)}`;
    return this.materials.getOrInsertComputed(key, (): MeshStandardNodeMaterial =>
      this.create(name, key, opts)
    );
  }

  private create(
    name: MaterialName,
    key: string,
    { three, ...surface }: MaterialOptions
  ): MeshStandardNodeMaterial {
    const def: { mat: Partial<SurfaceParams>; three?: SurfaceMaterialOptions } = LIBRARY[name];
    const params: SurfaceParams = { ...DEFAULT_PARAMS };
    applyDefinedPatch(params, def.mat);
    applyDefinedPatch(params, surface);
    const layerCap = { low: 8, medium: 12, high: 16, ultra: 32 }[this.ctx.config.quality];
    params.parallaxLayers = Math.min(params.parallaxLayers, layerCap);
    const maps = this.maps.get(name)!;
    const under = params.under && this.maps.get(params.under.name)!;
    const mat = createSurfaceNodeMaterial(maps, under, params, this.shared, {
      ...def.three,
      ...three,
    });
    mat.name = key;
    this.surfaces.set(mat, { params, maps });
    return mat;
  }

  /** Depth-only caster coverage of a surface material: `null` when solid, a
   * mesh-UV albedo-alpha cutout, or `undefined` for materials this system doesn't own. */
  shadowCutout(material: Material): ShadowCutout | null | undefined {
    const owned = this.surfaces.get(material);
    if (!owned) return undefined;
    const { params, maps } = owned;
    if (!params.alphaMask) return null;
    return {
      texture: maps.albedo,
      scale: 1 / (params.scale * ('metres' in maps ? maps.metres : 1)),
      offset: params.offset,
      threshold: material.alphaTest,
    };
  }

  dispose(): void {
    for (const material of this.materials.values()) material.dispose();
    for (const resource of this.owned) resource.dispose();
    this.materials.clear();
    this.maps.clear();
    this.owned.length = 0;
  }
}
