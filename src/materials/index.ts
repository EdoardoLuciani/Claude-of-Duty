import {
  CompressedTexture,
  DataTexture,
  MeshStandardMaterial,
  type Object3D,
  SRGBColorSpace,
} from 'three';

import type { EngineContext, SystemId } from '../core/context.ts';
import { loadGLTF } from '../core/gltf-loader.ts';
import { isSingleMaterialMesh } from '../core/three-guards.ts';
import { LIBRARY } from './library.ts';
import type { MaterialName } from './library.ts';
import { type SurfaceMaps, SurfaceMaterial, type SurfaceOptions } from './surface.ts';

export const SURFACES_URL = 'models/props/world-surfaces.runtime.glb';

const texel = (r: number, g: number, b: number, a: number): DataTexture => {
  const map = new DataTexture(new Uint8Array([r, g, b, a]), 1, 1);
  map.needsUpdate = true;
  return map;
};

/** World surface materials over the baked surface library. */
export class MaterialSystem {
  private readonly maps = new Map<string, SurfaceMaps>();
  private readonly materials = new Map<SurfaceOptions, SurfaceMaterial>();

  static readonly id = 'materials';
  static readonly deps: SystemId[] = ['render'];

  async init(ctx: Pick<EngineContext, 'get'>): Promise<void> {
    const clear = texel(255, 255, 255, 255);
    clear.colorSpace = SRGBColorSpace;
    this.addMaps('glass', { albedo: clear, relief: texel(128, 128, 20, 255), metres: 1 });

    const { scene } = await loadGLTF(ctx.get('render').renderer, SURFACES_URL);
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

  /** A library surface with a finish's own options; one finish always gets the same material. */
  get(name: MaterialName, opts: SurfaceOptions): SurfaceMaterial {
    return this.materials.getOrInsertComputed(opts, (): SurfaceMaterial => {
      const material = new SurfaceMaterial(this.maps.get(name)!, { ...LIBRARY[name], ...opts });
      material.name = name;
      return material;
    });
  }
}
