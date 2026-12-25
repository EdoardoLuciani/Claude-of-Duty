import * as THREE from 'three';

import type { SurfaceMaterialOptions, SurfaceParams } from './shader-tsl.ts';

/**
 * How each surface baked in `tools/blender/world_surfaces/` renders. The bake owns relief,
 * colour and tile size; `mat` tunes the shader and `three` goes straight to the material.
 */
interface MaterialDefinition {
  mat: Partial<SurfaceParams>;
  three?: SurfaceMaterialOptions;
}

const MASONRY: Partial<SurfaceParams> = {
  macro: [0.085, 0.42, 0.16, 0.4],
  macroBig: [2.05, 0.11, 0.027, 0],
  weather: [0.42, 0.45, 0.6, 0.1],
};
const GROUND: Partial<SurfaceParams> = {
  parallax: 1,
  macro: [0.06, 0.4, 0.14, 0.3],
  weather: [0.2, 0, 0, 0.08],
};
const METAL: Partial<SurfaceParams> = {
  uvMode: 'mesh',
  detail: [10, 0.4, 0.22, 14],
  macro: [0.1, 0.26, 0.14, 0.35],
  weather: [0.3, 0.4, 0.4, 0.2],
};

export const LIBRARY = {
  plaster: { mat: { ...MASONRY, wearColor: 0xb0a692, dustColor: 0x9c8a6c } },
  brick: { mat: { ...MASONRY, parallax: 1, wearColor: 0xa08678 } },
  ashlar: { mat: { ...MASONRY, parallax: 1, wearColor: 0xc8b890, dustColor: 0x9c8a6c } },
  concrete: { mat: { ...MASONRY, wearColor: 0x9a978f, dustColor: 0x8b7f6a } },
  tiles: { mat: { ...MASONRY, detail: [10, 0.3, 0.2, 10], weather: [0.35, 0, 0, 0.1] } },
  zellige: { mat: { ...MASONRY, detail: [10, 0.15, 0.1, 8], weather: [0.2, 0.3, 0.4, 0.1] } },
  paving: { mat: { ...GROUND, dustColor: 0xa08c68 } },
  cobble: { mat: { ...GROUND, dustColor: 0xa08c68 } },
  cliff: {
    mat: { uvMode: 'mesh', macro: [0.004, 0.4, 0.1, 0.4], weather: [0.1, 0, 0, 0] },
  },
  asphalt: { mat: { ...GROUND, detile: 1, dustColor: 0x8b8071 } },
  sand: { mat: { ...GROUND, detile: 0.8 } },
  dirt: { mat: { ...GROUND, detile: 0.9 } },
  gravel: { mat: { ...GROUND, detile: 0.9 } },
  planks: {
    mat: {
      uvMode: 'mesh',
      detail: [10, 0.6, 0.34, 16],
      macro: [0.085, 0.3, 0.12, 0.45],
      weather: [0.3, 0.3, 0.4, 0.2],
      wearColor: 0xa88b62,
      wearMaterial: [0.6, 0, 0, 0.5],
    },
  },
  rust: { mat: { ...METAL, metalness: 0.35, wearColor: 0x8c8f93 } },
  paint: { mat: { ...METAL, metalness: 0 } },
  corrugated: { mat: { ...METAL, uvMode: 'planar', parallax: 1, maskMetal: true } },
  canvas: {
    mat: {
      uvMode: 'mesh',
      detail: [6, 0.3, 0.2, 10],
      macro: [0.12, 0.3, 0.1, 0.3],
      weather: [0.25, 0.2, 0.3, 0.15],
      // Diffuse transmission through the weave, not open holes.
      transmittance: 0.1,
    },
    three: { physical: true, sheen: 0.36, sheenRoughness: 0.9, sheenColor: 0x8a8272 },
  },
  rug: {
    mat: { uvMode: 'mesh', macro: [0.12, 0.2, 0.08, 0.2], weather: [0.2, 0, 0, 0.1] },
    three: { physical: true, sheen: 0.5, sheenRoughness: 0.85, sheenColor: 0x9a7d66 },
  },
  scrub: {
    mat: { uvMode: 'mesh', alphaMask: true, transmittance: 0.12, weather: [0.15, 0, 0, 0] },
    three: { side: THREE.DoubleSide, alphaTest: 0.45, physical: true },
  },
  glass: {
    mat: {
      uvMode: 'mesh',
      detail: [3, 0.06, 0.05, 6],
      macro: [0.05, 0.1, 0.06, 0.1],
      weather: [0.1, 0.3, 0.4, 0],
      roughness: [1, 0, 0.03],
    },
    three: {
      physical: true,
      transparent: true,
      opacity: 0.22,
      side: THREE.DoubleSide,
      envMapIntensity: 1.6,
      ior: 1.52,
      specularIntensity: 1,
      depthWrite: false,
    },
  },
  /** The baked prop atlas; it already carries paint, wear and grime. */
  prop_atlas: { mat: { uvMode: 'mesh' } },
} satisfies Record<string, MaterialDefinition>;

export type MaterialName = keyof typeof LIBRARY;
