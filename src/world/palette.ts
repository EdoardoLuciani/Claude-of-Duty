import type { MaterialName } from '../materials/library.ts';
import type { MaterialOptions } from '../materials/params.ts';
import type { SurfaceName } from '../physics/surfaces.ts';
import { SCENE_LUX } from '../sky/atmosphere.ts';

export interface Finish {
  /** Baked surface; the prop atlas and glass come from elsewhere. */
  name: MaterialName;
  /** Controls impacts; `ballisticSurface` describes the underlying structure. */
  surface: SurfaceName;
  ballisticSurface?: SurfaceName;
  /** Only this authorises single-sided sheets. */
  sheetThickness?: number;
  opts: MaterialOptions;
}

/** Limewashed render. */
const render = (tint: number, scale = 1): Finish => ({
  name: 'plaster',
  surface: 'plaster',
  ballisticSurface: 'concrete',
  opts: { vertexMasks: true, tint, scale },
});
/** Plaster and boards that nobody has knocked about. */
const flat = (tint: number, opts: MaterialOptions): Finish => ({
  name: 'plaster',
  surface: 'plaster',
  opts: { tint, ...opts },
});
/** Enamel on steel. */
const enamel = (tint: number): Finish => ({
  name: 'paint',
  surface: 'metal',
  opts: { vertexMasks: true, tint, roughness: 0.85 },
});
const timber = (tint: number, opts: MaterialOptions = {}): Finish => ({
  name: 'planks',
  surface: 'wood',
  opts: { vertexMasks: true, tint, ...opts },
});
/** Household gloss on softwood. */
const joinery = (tint: number): Finish => ({
  name: 'paint',
  surface: 'wood',
  opts: { vertexMasks: true, tint },
});
const cloth = (tint: number): Finish => ({
  name: 'canvas',
  surface: 'fabric',
  sheetThickness: 0.002,
  opts: { vertexMasks: true, tint, three: { side: 2 } },
});
/** Canonical world finishes; meshes sharing a key can batch together. Tint multiplies the
 * baked linear albedo.
 */
export const PALETTE = {
  // Every Blender-authored prop shares one atlas; each prototype names its own impact surface.
  prop: { name: 'prop_atlas', surface: 'wood', opts: {} },
  prop_leaf: {
    name: 'prop_atlas',
    surface: 'foliage',
    opts: { transmittance: 0.12, three: { side: 2 } },
  },

  // architecture
  plaster_cream: render(0xf3e2c4),
  plaster_sand: render(0xdcc4a0, 0.92),
  plaster_blue: render(0xa9bcc2, 1.05),
  plaster_pink: render(0xdfae93, 0.96),
  plaster_white: render(0xfbf6ea),
  brick_fine: {
    name: 'brick',
    surface: 'concrete',
    opts: { vertexMasks: true, tint: 0xf0e6d8 },
  },
  /** Dressed limestone blocks: the gate, plinths and quoins. */
  ashlar: {
    name: 'ashlar',
    surface: 'concrete',
    opts: { vertexMasks: true, tint: 0xece0cc },
  },
  /** Smooth limestone for mouldings, sills and copings, which must not show joints. */
  limestone: {
    name: 'concrete',
    surface: 'concrete',
    opts: { vertexMasks: true, tint: 0xf6e3c2, scale: 0.6 },
  },
  concrete: {
    name: 'concrete',
    surface: 'concrete',
    opts: { vertexMasks: true, tint: 0xf2ebdf },
  },
  concrete_prop: {
    name: 'concrete',
    surface: 'concrete',
    opts: { vertexMasks: true, tint: 0xe5e0d6, scale: 0.5 },
  },
  concrete_dark: {
    name: 'concrete',
    surface: 'concrete',
    opts: { vertexMasks: true, tint: 0xb8b5ae },
  },
  /** Roof screed under blown sand: the biggest surface in any skyline. */
  roof_screed: {
    name: 'concrete',
    surface: 'concrete',
    opts: {
      vertexMasks: true,
      tint: 0xeee2ce,
      scale: 1.2,
    },
  },
  floor_concrete: {
    name: 'tiles',
    surface: 'concrete',
    opts: { vertexMasks: true, tint: 0xf4ecdf },
  },
  zellige: {
    name: 'zellige',
    surface: 'concrete',
    opts: { vertexMasks: true },
  },

  // ground
  /** The old street: worn setts with sand packed between them. */
  road_dust: {
    name: 'cobble',
    surface: 'dirt',
    opts: { vertexMasks: true, tint: 0xf5e8d2 },
  },
  paving: {
    name: 'paving',
    surface: 'concrete',
    opts: { vertexMasks: true, tint: 0xf4ead8 },
  },
  dirt: {
    name: 'dirt',
    surface: 'dirt',
    opts: { vertexMasks: true, tint: 0xf5e9d6 },
  },
  /** Contact grit (Assembler.dust) piled round the foot of a prop. */
  dust_skirt: {
    name: 'gravel',
    surface: 'dirt',
    opts: { vertexMasks: true, tint: 0xe8dcc4 },
  },

  /** The country between the last houses and the horizon, then the mountains round it. */
  desert: {
    name: 'sand',
    surface: 'sand',
    opts: {
      tint: 0xeee4d4,
      scale: 5,

      normalStrength: 0.5,
    },
  },
  massif: {
    name: 'cliff',
    surface: 'sand',
    opts: {
      vertexMasks: true,
      tint: 0xf2e6da,
      scale: 16,
    },
  },

  // metal
  // Roller shutters collide as one open sheet in any of these three.
  metal_rust: {
    name: 'rust',
    surface: 'metal',
    sheetThickness: 0.002,
    opts: { vertexMasks: true },
  },
  metal_blue: { ...enamel(0x4f7f92), sheetThickness: 0.002 },
  metal_green: { ...enamel(0x5f7a5a), sheetThickness: 0.002 },
  metal_dark: enamel(0x3d3b38),
  steel: {
    name: 'paint',
    surface: 'metal',
    opts: {
      vertexMasks: true,
      tint: 0xc4c6c8,
      metalness: 0.95,
      roughness: 0.7,
    },
  },

  // organic
  wood: timber(0xe8dccb),
  /** Sawn timber at prop scale. */
  wood_prop: timber(0xe0c49c, { scale: 0.6 }),
  wood_prop_dark: timber(0xa58a68, { scale: 0.6 }),
  wood_dark: timber(0x8f6c50),
  joinery_teal: joinery(0x3f8288),
  joinery_green: joinery(0x55755c),
  joinery_blue: joinery(0x3d6590),
  fabric_red: cloth(0xb5523f),
  fabric_teal: cloth(0x4d8f92),
  fabric_cream: cloth(0xf2e3c4),
  glass: { name: 'glass', surface: 'glass', opts: {} },

  // apertures
  /** Dark plaster backing 15-25 cm behind glass provides reveal shadows and parallax. */
  window_void: flat(0x474441, { vertexMasks: true, scale: 0.6 }),
  /** Non-enterable interior, a stop above window_void for readable doors and breaches. */
  interior_shell: {
    ...flat(0x7a736a, { vertexMasks: true }),
    ballisticSurface: 'concrete',
  },
  /** Separate from bottle glass so low roughness and sky reflections remain controllable. */
  window_glass: {
    name: 'glass',
    surface: 'glass',
    sheetThickness: 0.006,
    opts: { roughness: 0.6, three: { opacity: 0.16 } },
  },
  /** Plywood sheet nailed over a broken window. */
  plywood: { ...timber(0xb09470), sheetThickness: 0.018 },

  // Training Grounds: the warm cut bank gives way to cooler scrub in the distance.
  training_gravel: {
    name: 'gravel',
    surface: 'dirt',
    opts: { vertexMasks: true, tint: 0xccc8c6 },
  },
  training_yard_asphalt: {
    name: 'asphalt',
    surface: 'asphalt',
    opts: { vertexMasks: true, tint: 0xd0dcec },
  },
  training_hardstand: {
    name: 'slab',
    surface: 'concrete',
    opts: { vertexMasks: true, tint: 0xf6f2ec },
  },
  /** Stained softwood for the fences and the pavilion frame. */
  training_timber: timber(0xc8a07c),
  training_masonry: {
    name: 'concrete',
    surface: 'concrete',
    opts: { vertexMasks: true, tint: 0xeae1d0, scale: 0.7 },
  },
  training_earth_bank: {
    name: 'dirt',
    surface: 'dirt',
    opts: {
      vertexMasks: true,
      tint: 0xe0cfbe,
    },
  },
  training_scrub: {
    name: 'scrub',
    surface: 'foliage',
    opts: { vertexMasks: true },
  },
  training_foothill: {
    name: 'dirt',
    surface: 'dirt',
    opts: { tint: 0x9cb19c, scale: 3 },
  },
  training_ridgeline: {
    name: 'dirt',
    surface: 'dirt',
    opts: { tint: 0x8fabc0, scale: 5 },
  },
  training_roof: {
    name: 'corrugated',
    surface: 'metal',
    opts: { vertexMasks: true, tint: 0x44685a, scale: 1.4 },
  },
  training_board_range: {
    ...flat(0x3c7166, { normalStrength: 0.4 }),
    surface: 'metal',
  },
  training_board_yard: {
    ...flat(0xaa651e, { normalStrength: 0.4 }),
    surface: 'metal',
  },
  training_board_bay: {
    ...flat(0xa34534, { normalStrength: 0.4 }),
    surface: 'metal',
  },

  // training signage and markings
  training_white: {
    ...flat(0xfdf4d8, { normalStrength: 0.4 }),
    ballisticSurface: 'wood',
  },
  training_ink: flat(0x222c2f, { normalStrength: 0.4 }),
  training_letter: flat(0xfff6dd, {
    normalStrength: 0.2,
    three: { emissive: 0xdfebeb, emissiveIntensity: 1.5 / SCENE_LUX },
  }),
  training_yellow: flat(0xefbd58, { normalStrength: 0.4 }),
  training_red: flat(0xe0624a, { normalStrength: 0.4 }),

  // emissive
  /** Bare interior bulb. Tiny surface, so it needs real radiance to read. */
  emissive_warm: {
    ...flat(0xfff0d8, {
      three: { emissive: 0xffd39a, emissiveIntensity: 10000 / SCENE_LUX },
    }),
    surface: 'glass',
  },
  /** Whole-room glow is dimmer than the bulb; just lift the opening above window_void. */
  window_glow: flat(0x6a5a45, {
    vertexMasks: true,
    three: { emissive: 0xffb066, emissiveIntensity: 1.5 / SCENE_LUX },
  }),
  /** Street-lamp diffuser. Emission is driven by time of day at runtime. */
  lamp_lens: {
    name: 'glass',
    surface: 'glass',
    opts: { three: { emissive: 0xffc47a, emissiveIntensity: 0, opacity: 0.5 } },
  },
} satisfies Record<string, Finish>;
