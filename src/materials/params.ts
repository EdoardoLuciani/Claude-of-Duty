/** Shared authored material defaults for the surface library. */
import type { SurfaceParams } from './shader-tsl.ts';

export const DEFAULT_PARAMS: SurfaceParams = {
  uvMode: 'planar', // dominant world axis | mesh UV in metres
  scale: 1, // times the baked tile size
  offset: [0, 0],
  parallax: 0, // times the baked relief depth
  parallaxFade: [4, 9],
  parallaxLayers: 14,
  detail: [11, 0.4, 0.26, 16], // repeats, normal, albedo, fade metres
  detailWorld: 0.26, // metres per grain tile on planar surfaces
  macro: [0.045, 0.35, 0.1, 0.35], // world scale, albedo, roughness, hue
  macroBig: [1, 0, 0.03, 0], // contrast, amplitude, world scale, reserved
  transmittance: 0, // peak diffuse transmittance of a thin sheet
  detile: 0,
  under: null,
  weather: [0.35, 0.3, 0.55, 0.1], // dust, rain, splash, cavity
  wear: [0.5, 0.7, 0.5, 0], // vertex R/G/B, reserved
  // Non-metal substrates must never acquire a metallic wear layer by default.
  wearMaterial: [0.7, 0.0, 0, 0.35],
  wearColor: 0x8d8b86,
  dustColor: 0x9c8760,
  grimeColor: 0x2f2920,
  rustColor: 0x6d3a1c,
  tint: 0xffffff,
  normalStrength: 1,
  roughness: [1, 0, 0.06], // scale, offset, minimum
  metalness: 0,
  maskMetal: false,
  aoStrength: 1,
  alphaMask: false,
  vertexMasks: false,
};
