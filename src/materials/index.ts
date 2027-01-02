import {
  Color,
  CompressedTexture,
  DataTexture,
  type Material,
  MeshStandardMaterial,
  type Object3D,
  SRGBColorSpace,
} from 'three';
import type { Renderer } from 'three/webgpu';

import type { EngineContext, SystemId } from '../core/context.ts';
import { loadGLTF } from '../core/gltf-loader.ts';
import { isSingleMaterialMesh } from '../core/three-guards.ts';
import { LIBRARY } from './library.ts';
import type { MaterialName } from './library.ts';
import { DEFAULT_PARAMS } from './params.ts';
import type { MaterialOptions, SurfaceMaps, SurfaceParams } from './params.ts';

export const SURFACES_URL = 'models/props/world-surfaces.runtime.glb';

type MaterialContext = Pick<EngineContext, 'config' | 'get'>;
/** What the renderer needs to draw a world surface. */
interface Surface {
  params: SurfaceParams;
  maps: SurfaceMaps;
  tint: Color;
  wear: Color;
  dust: Color;
}

const texel = (r: number, g: number, b: number, a: number): DataTexture => {
  const map = new DataTexture(new Uint8Array([r, g, b, a]), 1, 1);
  map.needsUpdate = true;
  return map;
};

/** World surface materials over the baked surface library. The materials are plain data; the
 * renderer reads the rest from `surfaces`. */
export class MaterialSystem {
  declare renderer: Renderer;
  declare private ctx: MaterialContext;
  readonly surfaces = new WeakMap<Material, Surface>();
  private readonly maps = new Map<string, SurfaceMaps>();
  private readonly materials = new Map<string, MeshStandardMaterial>();

  static readonly id = 'materials';
  static readonly deps: SystemId[] = ['render'];

  async init(ctx: MaterialContext): Promise<void> {
    this.ctx = ctx;
    this.renderer = ctx.get('render').renderer;

    const clear = texel(255, 255, 255, 255);
    clear.colorSpace = SRGBColorSpace;
    this.addMaps('glass', { albedo: clear, relief: texel(128, 128, 20, 255), metres: 1 });

    const { scene } = await loadGLTF(this.renderer, SURFACES_URL);
    this.addCarriers(scene, (material): [string, SurfaceMaps] => [
      material.name,
      {
        albedo: material.map!,
        relief: material.roughnessMap!,
        metres: Number(material.userData.metres),
      },
    ]);
  }

  /** Serve the maps of a texture GLB: one carrier triangle per set, of which only the material
   * matters. */
  addCarriers(
    scene: Object3D,
    read: (material: MeshStandardMaterial) => [name: string, maps: SurfaceMaps]
  ): void {
    scene.traverse((object): void => {
      if (!isSingleMaterialMesh(object)) return;
      const { material } = object;
      if (!(material instanceof MeshStandardMaterial)) return;
      this.addMaps(...read(material));
    });
  }

  private addMaps(name: string, maps: SurfaceMaps): void {
    const textures =
      'relief' in maps ? [maps.albedo, maps.relief] : [maps.albedo, maps.normal, maps.orm];
    for (const map of textures) {
      if (!(map instanceof CompressedTexture)) continue;
      // The GPU copy is the only one used after upload.
      map.onUpdate = (): void => {
        for (const mip of map.mipmaps) mip.data = new Uint8Array();
      };
    }
    this.maps.set(name, maps);
  }

  get(name: MaterialName, opts: MaterialOptions): MeshStandardMaterial {
    const key = `${name}|${JSON.stringify(opts)}`;
    return this.materials.getOrInsertComputed(key, (): MeshStandardMaterial => {
      const base: MaterialOptions = LIBRARY[name];
      const params: SurfaceParams = { ...DEFAULT_PARAMS, ...base, ...opts };
      const material = new MeshStandardMaterial({ ...base.three, ...opts.three, name: key });
      this.surfaces.set(material, {
        params,
        maps: this.maps.get(name)!,
        tint: new Color(params.tint),
        wear: new Color(params.wearColor),
        dust: new Color(params.dustColor),
      });
      return material;
    });
  }
}
