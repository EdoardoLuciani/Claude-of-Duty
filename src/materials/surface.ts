import { Color, DoubleSide, FrontSide, MeshStandardMaterial, type Texture } from 'three';

/** How a finish of the baked surface library looks. */
export interface SurfaceOptions {
  /** Project along the dominant world axis, or use mesh UVs in metres. */
  uvMode?: 'planar' | 'mesh';
  /** Times the baked tile size. */
  scale?: number;
  tint?: number;
  /** Colours that vertex masks blend in at worn edges and in settled dust. */
  wearColor?: number;
  dustColor?: number;
  vertexMasks?: boolean;
  /** Diffuse light let through a thin sheet. */
  transmittance?: number;
  normalStrength?: number;
  roughness?: number;
  metalness?: number;
  /** The baked occlusion channel holds metalness instead. */
  maskMetal?: boolean;
  twoSided?: boolean;
  /** Below 1 the surface blends with what is behind it. */
  opacity?: number;
  /** Cut holes where the map's alpha is lower. */
  cutoff?: number;
  emissive?: number;
  emissiveIntensity?: number;
}

interface TileMaps {
  /** Albedo, with height in alpha; white without one. */
  albedo: Texture | null;
  /** Tile size in metres. */
  metres: number;
}
/** One layer of the baked surface library. */
interface LayerMaps extends TileMaps {
  /** Normal x and y, roughness, occlusion (or metal); flat and fully rough without one. */
  relief: Texture | null;
}
interface AtlasMaps extends TileMaps {
  normal: Texture;
  orm: Texture;
}
export type SurfaceMaps = LayerMaps | AtlasMaps;

/** A standard material plus what world finishes need beyond it. Plain data: the renderer copies it
 * into its material table. */
export class SurfaceMaterial extends MeshStandardMaterial {
  readonly planar: boolean;
  /** Texture repeats per metre. */
  readonly repeat: number;
  readonly wear: Color;
  readonly dust: Color;
  readonly vertexMasks: boolean;
  readonly transmittance: number;
  readonly normalStrength: number;
  readonly maskMetal: boolean;

  constructor(
    readonly maps: SurfaceMaps,
    {
      uvMode = 'planar',
      scale = 1,
      tint = 0xffffff,
      wearColor = 0x8d8b86,
      dustColor = 0x9c8760,
      vertexMasks = false,
      transmittance = 0,
      normalStrength = 1,
      roughness = 1,
      metalness = 0,
      maskMetal = false,
      twoSided = false,
      opacity = 1,
      cutoff = 0,
      emissive = 0,
      emissiveIntensity = 1,
    }: SurfaceOptions
  ) {
    super({
      color: tint,
      roughness,
      metalness,
      side: twoSided ? DoubleSide : FrontSide,
      opacity,
      transparent: opacity < 1,
      alphaTest: cutoff,
      emissive,
      emissiveIntensity,
    });
    this.planar = uvMode === 'planar';
    this.repeat = 1 / (scale * maps.metres);
    this.wear = new Color(wearColor);
    this.dust = new Color(dustColor);
    this.vertexMasks = vertexMasks;
    this.transmittance = transmittance;
    this.normalStrength = normalStrength;
    this.maskMetal = maskMetal;
  }
}
