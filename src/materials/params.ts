import type { MeshStandardMaterialParameters, Texture } from 'three';

/** How a surface from the baked library is shaded. */
export interface SurfaceParams {
  /** Project along the dominant world axis, or use mesh UVs in metres. */
  uvMode: 'planar' | 'mesh';
  /** Times the baked tile size. */
  scale: number;
  tint: number;
  /** Colours that vertex masks blend in at worn edges and in settled dust. */
  wearColor: number;
  dustColor: number;
  /** Diffuse light let through a thin sheet. */
  transmittance: number;
  normalStrength: number;
  roughness: number;
  metalness: number;
  /** The baked occlusion channel holds metalness instead. */
  maskMetal: boolean;
  vertexMasks: boolean;
}
export const DEFAULT_PARAMS: SurfaceParams = {
  uvMode: 'planar',
  scale: 1,
  tint: 0xffffff,
  wearColor: 0x8d8b86,
  dustColor: 0x9c8760,
  transmittance: 0,
  normalStrength: 1,
  roughness: 1,
  metalness: 0,
  maskMetal: false,
  vertexMasks: false,
};
export interface MaterialOptions extends Partial<SurfaceParams> {
  three?: MeshStandardMaterialParameters;
}

interface TileMaps {
  /** Albedo, with height in alpha. */
  albedo: Texture;
  /** Tile size in metres. */
  metres: number;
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
