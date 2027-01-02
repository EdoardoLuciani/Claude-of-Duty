import type { SurfaceOptions } from './surface.ts';

/** How each surface baked in `tools/blender/world_surfaces/` renders. The bake owns relief,
 * colour and tile size. */
export const LIBRARY = {
  plaster: { wearColor: 0xb0a692, dustColor: 0x9c8a6c },
  brick: { wearColor: 0xa08678 },
  ashlar: { wearColor: 0xc8b890, dustColor: 0x9c8a6c },
  concrete: { wearColor: 0x9a978f, dustColor: 0x8b7f6a },
  slab: { dustColor: 0x8b7f6a },
  tiles: {},
  zellige: {},
  paving: { dustColor: 0xa08c68 },
  cobble: { dustColor: 0xa08c68 },
  cliff: { uvMode: 'mesh' },
  asphalt: { dustColor: 0x8b8071 },
  sand: {},
  dirt: {},
  gravel: {},
  planks: { uvMode: 'mesh', wearColor: 0xa88b62 },
  rust: { uvMode: 'mesh', metalness: 0.35, wearColor: 0x8c8f93 },
  paint: { uvMode: 'mesh' },
  corrugated: { maskMetal: true },
  // Light passes through the weave; there are no open holes.
  canvas: { uvMode: 'mesh', transmittance: 0.1 },
  scrub: { uvMode: 'mesh', transmittance: 0.12, twoSided: true, cutoff: 0.45 },
  glass: {
    uvMode: 'mesh',
    tint: 0x303030, // clear glass reflects, and scatters next to nothing
    roughness: 0.08,
    opacity: 0.22,
    twoSided: true,
  },
  /** The baked prop atlas; it already carries paint, wear and grime. */
  prop_atlas: { uvMode: 'mesh', metalness: 1 },
} satisfies Record<string, SurfaceOptions>;

export type MaterialName = keyof typeof LIBRARY;
