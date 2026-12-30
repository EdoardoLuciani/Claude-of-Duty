/** Shared authored material defaults for the surface library. */
import type { SurfaceParams } from './shader-tsl.ts';

export const DEFAULT_PARAMS: SurfaceParams = {
  uvMode: 'planar', // dominant world axis | mesh UV in metres
  scale: 1, // times the baked tile size
  parallax: 0, // times the baked relief depth
  detail: [11, 0.4, 0.26, 16], // repeats, normal, albedo, fade metres
  macro: [0.045, 0.35, 0.1, 0.35], // world scale, albedo, roughness, hue
  macroBig: [1, 0, 0.03], // contrast, amplitude, world scale
  transmittance: 0, // peak diffuse transmittance of a thin sheet
  detile: 0,
  under: null,
  weather: [0.35, 0.3, 0.55, 0.1], // dust, rain, splash, cavity
  wear: [0.5, 0.7, 0.5], // vertex R/G/B
  // Non-metal substrates must never acquire a metallic wear layer by default.
  wearMaterial: [0.7, 0, 0.35], // roughness, metalness, colour amount
  wearColor: 0x8d8b86,
  dustColor: 0x9c8760,
  tint: 0xffffff,
  normalStrength: 1,
  roughness: [1, 0, 0.06], // scale, offset, minimum
  metalness: 0,
  maskMetal: false,
  alphaMask: false,
  vertexMasks: false,
};
