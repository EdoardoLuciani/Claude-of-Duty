import type { MaterialOptions } from '../materials/index.ts';
import type { MaterialName } from '../materials/library.ts';
import type { SurfaceName } from '../physics/surfaces.ts';
import { SCENE_LUX } from '../sky/atmosphere.ts';

interface Finish {
  /** Baked surface; the prop atlas and glass come from elsewhere. */
  name: MaterialName;
  /** Controls impacts; `ballisticSurface` describes the underlying structure. */
  surface: SurfaceName;
  ballisticSurface?: SurfaceName;
  /** Only this authorises single-sided sheets. */
  sheetThickness?: number;
  opts: MaterialOptions;
}

/** The atlas already carries paint, wear and grime; add only level dust and close-up tooth. */
const PROP_FINISH = {
  uvMode: 'mesh',
  detail: [52, 0.3, 0.18, 9],
  macro: [0.09, 0.3, 0.06, 0.3],
  weather: [0.22, 0, 0.3, 0],
} satisfies MaterialOptions;

/** Limewashed render over fired brick, blown off in patches and along the damp foot of a wall. */
const render = (tint: number, scale = 1, amount = 0.36, name: MaterialName = 'brick'): Finish => ({
  name: 'plaster',
  surface: 'plaster',
  ballisticSurface: 'concrete',
  opts: {
    vertexMasks: true,
    tint,
    scale,
    weather: [0.4, 0.5, 1.2, 0.12],
    under: {
      name,
      amount,
      by: [0.1, 0.12, 0.08],
      tint: 0xe2d8ca,
      foot: [0.13, 1.6],
      coat: [0.075, 0xb9a88c],
    },
  },
});
/** Plaster and boards that nobody has knocked about. */
const flat = (tint: number, opts: MaterialOptions): Finish => ({
  name: 'plaster',
  surface: 'plaster',
  opts: { tint, ...opts },
});
/** Enamel on steel, chipped back to rust. */
const enamel = (tint: number, amount: number): Finish => ({
  name: 'paint',
  surface: 'metal',
  opts: {
    vertexMasks: true,
    tint,
    roughness: [0.85, 0, 0.2],
    under: { name: 'rust', amount, by: [0.2, 0.3, 0.3], metalness: 0.35 },
  },
});
const timber = (tint: number, opts: MaterialOptions = {}): Finish => ({
  name: 'planks',
  surface: 'wood',
  opts: { vertexMasks: true, tint, ...opts },
});
/** Household gloss on softwood, worn through at the edges. */
const joinery = (tint: number, amount = 0.3): Finish => ({
  name: 'paint',
  surface: 'wood',
  opts: {
    vertexMasks: true,
    tint,
    under: { name: 'planks', amount, by: [0.3, 0.3, 0.25], tint: 0xb9ab98 },
  },
});
const cloth = (tint: number): Finish => ({
  name: 'canvas',
  surface: 'fabric',
  sheetThickness: 0.002,
  opts: { vertexMasks: true, tint, three: { side: 2 } },
});
/** Blown sand lying in the low spots of a pavement. */
const drift = (amount: number, height = 0.9): NonNullable<MaterialOptions['under']> => ({
  name: 'sand',
  amount,
  by: [height, 0, 0.35],
  soft: 0.12,
  tint: 0xeee4d4,
});

/** Hills seen from afar: their vertex masks and near-field dust are too coarse to read as dirt. */
const DISTANT = {
  macro: [0.004, 0.14, 0.1, 0.1],
  weather: [0, 0, 0, 0.1],
  wear: [0, 0, 0.3, 0],
} satisfies MaterialOptions;

/** Canonical world finishes; meshes sharing a key can batch together. Tint multiplies the
 * baked linear albedo.
 */
export const PALETTE = {
  // Every Blender-authored prop shares one atlas; each prototype names its own impact surface.
  prop: { name: 'prop_atlas', surface: 'wood', opts: PROP_FINISH },
  prop_leaf: {
    name: 'prop_atlas',
    surface: 'foliage',
    opts: { ...PROP_FINISH, transmittance: 0.12, three: { side: 2, physical: true } },
  },

  // architecture
  plaster_cream: render(0xf3e2c4),
  plaster_sand: render(0xdcc4a0, 0.92, 0.32),
  plaster_blue: render(0xa9bcc2, 1.05),
  plaster_pink: render(0xdfae93, 0.96),
  plaster_white: render(0xfbf6ea, 1, 0.3, 'ashlar'),
  brick_fine: {
    name: 'brick',
    surface: 'concrete',
    opts: { vertexMasks: true, tint: 0xf0e6d8, weather: [0.45, 0.5, 0.8, 0.15] },
  },
  /** Dressed limestone blocks: the gate, plinths and quoins. */
  ashlar: { name: 'ashlar', surface: 'concrete', opts: { vertexMasks: true, tint: 0xece0cc } },
  /** Smooth limestone for mouldings, sills and copings, which must not show joints. */
  limestone: {
    name: 'concrete',
    surface: 'concrete',
    opts: { vertexMasks: true, tint: 0xf6e3c2, scale: 0.6, parallax: 0 },
  },
  concrete: { name: 'concrete', surface: 'concrete', opts: { vertexMasks: true, tint: 0xf2ebdf } },
  concrete_prop: {
    name: 'concrete',
    surface: 'concrete',
    opts: { vertexMasks: true, tint: 0xe5e0d6, scale: 0.5, weather: [0.45, 0.5, 0.35, 0.15] },
  },
  concrete_dark: {
    name: 'concrete',
    surface: 'concrete',
    opts: { vertexMasks: true, tint: 0xb8b5ae, weather: [0.4, 0.6, 1.2, 0.15] },
  },
  /** Roof screed under blown sand: the biggest surface in any skyline. */
  roof_screed: {
    name: 'concrete',
    surface: 'concrete',
    opts: {
      vertexMasks: true,
      tint: 0xeee2ce,
      scale: 1.2,
      weather: [0.5, 0.2, 0.3, 0.1],
      under: drift(0.42, 0.3),
    },
  },
  floor_concrete: {
    name: 'tiles',
    surface: 'concrete',
    opts: { vertexMasks: true, tint: 0xf4ecdf, under: drift(0.3, 0.2) },
  },
  zellige: { name: 'zellige', surface: 'concrete', opts: { vertexMasks: true } },

  // ground
  /** The old street: worn setts with sand packed between them. */
  road_dust: {
    name: 'cobble',
    surface: 'dirt',
    opts: { vertexMasks: true, tint: 0xf5e8d2, wear: [0, 0.4, 0.4, 0], under: drift(0.43) },
  },
  paving: {
    name: 'paving',
    surface: 'concrete',
    opts: { vertexMasks: true, tint: 0xf4ead8, wear: [0.3, 0.4, 0.4, 0], under: drift(0.34) },
  },
  sand: { name: 'sand', surface: 'sand', opts: { vertexMasks: true, wear: [0, 0.3, 0.4, 0] } },
  dirt: {
    name: 'dirt',
    surface: 'dirt',
    opts: { vertexMasks: true, tint: 0xf5e9d6, wear: [0, 0.4, 0.4, 0], under: drift(0.36, 0.4) },
  },
  gravel: { name: 'gravel', surface: 'dirt', opts: { vertexMasks: true, wear: [0, 0.4, 0.4, 0] } },
  /** Contact grit (Assembler.dust) piled round the foot of a prop. */
  dust_skirt: {
    name: 'gravel',
    surface: 'dirt',
    opts: { vertexMasks: true, tint: 0xe8dcc4, parallax: 0, wear: [0, 0.7, 0.6, 0] },
  },

  /** The country between the last houses and the horizon, then the mountains round it. */
  desert: {
    name: 'sand',
    surface: 'sand',
    opts: {
      tint: 0xeee4d4,
      scale: 5,
      parallax: 0,
      normalStrength: 0.5,
      macro: [0.004, 0.45, 0.1, 0.4],
    },
  },
  massif: {
    name: 'cliff',
    surface: 'sand',
    opts: {
      vertexMasks: true,
      tint: 0xf2e6da,
      scale: 16,
      wear: [0, 0, 0.7, 0],
      under: { ...drift(0, 0.15), by: [0.15, 0, 1.6], scale: 5, soft: 0.3 },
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
  metal_blue: { ...enamel(0x4f7f92, 0.33), sheetThickness: 0.002 },
  metal_green: { ...enamel(0x5f7a5a, 0.33), sheetThickness: 0.002 },
  metal_dark: enamel(0x3d3b38, 0.27),
  steel: {
    name: 'paint',
    surface: 'metal',
    opts: { vertexMasks: true, tint: 0xc4c6c8, metalness: 0.95, roughness: [0.7, 0, 0.2] },
  },
  corrugated: {
    name: 'corrugated',
    surface: 'metal',
    sheetThickness: 0.002,
    opts: { vertexMasks: true },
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
  window_void: flat(0x474441, { vertexMasks: true, scale: 0.6, parallax: 0 }),
  /** Non-enterable interior, a stop above window_void for readable doors and breaches. */
  interior_shell: {
    ...flat(0x7a736a, { vertexMasks: true, weather: [0.25, 0.5, 0.3, 0.12] }),
    ballisticSurface: 'concrete',
  },
  /** Separate from bottle glass so low roughness and sky reflections remain controllable. */
  window_glass: {
    name: 'glass',
    surface: 'glass',
    sheetThickness: 0.006,
    opts: { roughness: [0.6, 0.06, 0.06], three: { opacity: 0.16, envMapIntensity: 2.1 } },
  },
  /** Plywood sheet nailed over a broken window. */
  plywood: { ...timber(0xb09470), sheetThickness: 0.018 },

  // Training Grounds: the warm cut bank gives way to cooler scrub in the distance.
  training_gravel: {
    name: 'gravel',
    surface: 'dirt',
    opts: { vertexMasks: true, tint: 0xccc8c6, wear: [0, 0.5, 0.45, 0] },
  },
  training_yard_asphalt: {
    name: 'asphalt',
    surface: 'asphalt',
    opts: { vertexMasks: true, tint: 0xd0dcec, weather: [0.19, 0.04, 0.1, 0.1] },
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
    opts: { vertexMasks: true, tint: 0xeae1d0, scale: 0.7, weather: [0.5, 0.6, 0.85, 0.15] },
  },
  training_earth_bank: {
    name: 'dirt',
    surface: 'dirt',
    opts: {
      vertexMasks: true,
      tint: 0xe0cfbe,
      macro: [0.012, 0.35, 0.1, 0.35],
      weather: [0.15, 0.4, 0.4, 0.1],
      wear: [0.2, 0.2, 0.3, 0],
    },
  },
  training_scrub: { name: 'scrub', surface: 'foliage', opts: { vertexMasks: true } },
  training_foothill: {
    name: 'dirt',
    surface: 'dirt',
    opts: { vertexMasks: true, tint: 0x9cb19c, scale: 3, parallax: 0, ...DISTANT },
  },
  training_ridgeline: {
    name: 'dirt',
    surface: 'dirt',
    opts: { vertexMasks: true, tint: 0x8fabc0, scale: 5, parallax: 0, ...DISTANT },
  },
  training_roof: {
    name: 'corrugated',
    surface: 'metal',
    opts: { vertexMasks: true, tint: 0x44685a, scale: 1.4, weather: [0, 0.4, 0, 0.2] },
  },
  training_board_range: { ...flat(0x3c7166, { normalStrength: 0.4 }), surface: 'metal' },
  training_board_yard: { ...flat(0xaa651e, { normalStrength: 0.4 }), surface: 'metal' },
  training_board_bay: { ...flat(0xa34534, { normalStrength: 0.4 }), surface: 'metal' },

  // training signage and markings
  training_white: { ...flat(0xfdf4d8, { normalStrength: 0.4 }), ballisticSurface: 'wood' },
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
      three: { emissive: 0xffd39a, emissiveIntensity: 10000 / SCENE_LUX, toneMapped: true },
    }),
    surface: 'glass',
  },
  /** Whole-room glow is dimmer than the bulb; just lift the opening above window_void. */
  window_glow: flat(0x6a5a45, {
    vertexMasks: true,
    three: { emissive: 0xffb066, emissiveIntensity: 1.5 / SCENE_LUX, toneMapped: true },
  }),
  /** Street-lamp diffuser. Emission is driven by time of day at runtime. */
  lamp_lens: {
    name: 'glass',
    surface: 'glass',
    opts: { three: { emissive: 0xffc47a, emissiveIntensity: 0, opacity: 0.5 } },
  },
} satisfies Record<string, Finish>;
