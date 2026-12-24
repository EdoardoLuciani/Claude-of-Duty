import type { SurfaceName } from '../../src/physics/surfaces.ts';
import type { Assembler, PrototypeSpec } from './builder.ts';
import { loadPropMeshes } from './prop-meshes.ts';

/** The shared atlas has no impact surface of its own, so its props must name one. */
type PropSpec = Omit<PrototypeSpec, 'geo' | 'key'> &
  ({ key: string } | { key?: undefined; surface: SurfaceName });

const WOOD = { surface: 'wood' } as const;
const METAL = { surface: 'metal' } as const;
const CONCRETE = { surface: 'concrete' } as const;
const RUBBER = { surface: 'rubber' } as const;
// The cloth is the impact finish; the filled volume, not fabric, stops rounds.
const SANDBAG = { surface: 'fabric', ballisticSurface: 'sand' } as const;
const CLOTH = { surface: 'fabric', sheetThickness: 0.002 } as const;
const LEAF = { key: 'prop_leaf', surface: 'foliage' } as const;
const FLAG = { key: 'prop_leaf', surface: 'fabric', sheetThickness: 0.002 } as const;
const SCATTER = { castShadow: false } as const;
// Each draw distance adds draws per map cell, so clutter keeps to these two.
const NEAR = 45;
const MID = 75;

/**
 * How each prop from tools/blender/world_props behaves in the level: impact surface, dust
 * skirt radius, draw distance and shadow. Shape and finish belong to the recipe. Props sample
 * the shared atlas unless `key` names a tiling world material.
 */
const PROPS: Record<string, PropSpec> = {
  // containers
  crate_a: { ...WOOD, skirt: 0.37 },
  crate_b: WOOD,
  crate_c: { ...WOOD, skirt: 0.45 },
  crate_flat: WOOD,
  box_card_a: WOOD,
  box_card_b: WOOD,
  barrel_rust: { ...METAL, skirt: 0.28 },
  barrel_blue: { ...METAL, skirt: 0.26 },
  barrel_wood: { ...WOOD, skirt: 0.28 },
  gas_bottle: { ...METAL, skirt: 0.18 },
  bucket: METAL,
  jerry_can: METAL,
  sack: { surface: 'fabric', ballisticSurface: 'dirt' },

  // cover
  sandbag_a: SANDBAG,
  sandbag_b: SANDBAG,
  sandbag_c: SANDBAG,
  jersey: { ...CONCRETE, skirt: 0.69 },
  industrial_barrier: CONCRETE,
  block_big: { ...CONCRETE, skirt: 0.63 },
  block_small: { ...CONCRETE, skirt: 0.31 },
  tyre: { ...RUBBER, skirt: 0.33 },
  tyre_small: RUBBER,
  pallet: { ...WOOD, skirt: 0.51 },
  wreck: METAL,
  wheel_flat: RUBBER,

  // furniture
  table: { ...WOOD, skirt: 0.57 },
  table_small: WOOD,
  stall: WOOD,
  shelf: { ...WOOD, skirt: 0.42 },
  mattress: CLOTH,
  chair: WOOD,
  stool: WOOD,
  cabinet: { ...WOOD, skirt: 0.42 },
  tray: WOOD,
  produce: { ...CLOTH, maxDist: MID },

  // fixtures
  manhole_cover: { ...METAL, ...SCATTER },
  gully_grate: { ...METAL, ...SCATTER },
  bulb_cord: { ...METAL, ...SCATTER },
  bulb_holder: { ...METAL, ...SCATTER },
  bulb_glass: { key: 'emissive_warm', ...SCATTER },
  work_light: { ...METAL, visualOnly: true },
  // Separate from the housing so the diffuser can glow.
  work_light_lens: { key: 'lamp_lens', castShadow: false, visualOnly: true },
  aerial_mast: METAL,
  aerial_head: METAL,
  insulator: METAL,
  wall_shelf: WOOD,
  workbench: WOOD,
  shop_counter: WOOD,
  sheet_tin: METAL,
  sheet_ply: WOOD,
  sheet_boards: WOOD,
  cushion_red: CLOTH,
  cushion_teal: CLOTH,
  cushion_cream: CLOTH,
  rug_red: { ...CLOTH, ...SCATTER },
  rug_teal: { ...CLOTH, ...SCATTER },
  rug_cream: { ...CLOTH, ...SCATTER },
  blanket: CLOTH,

  // services
  ac_unit: METAL,
  sat_dish: METAL,
  water_tank: { ...METAL, skirt: 0.48 },
  roof_vent: METAL,
  lamp_post: { ...METAL, skirt: 0.25 },
  // Separate from the post so the diffuser can glow.
  lamp_glass: { key: 'lamp_lens', castShadow: false },
  fan: METAL,
  conduit_box: { ...METAL, ...SCATTER, maxDist: NEAR },
  sign_board: METAL,
  sign_hang: METAL,

  // debris
  cinder: CONCRETE,
  brick_a: { ...CONCRETE, ...SCATTER },
  brick_b: { ...CONCRETE, ...SCATTER },
  rock_a: { ...CONCRETE, ...SCATTER, maxDist: MID },
  rock_b: { ...CONCRETE, ...SCATTER, maxDist: MID },
  rubble_block: CONCRETE,
  // Merged small pieces; pebble-sized, so nothing collides with them.
  gravel_a: { ...CONCRETE, ...SCATTER, maxDist: MID, visualOnly: true },
  gravel_b: { ...CONCRETE, ...SCATTER, maxDist: MID, visualOnly: true },
  clutter_a: { ...CONCRETE, ...SCATTER, maxDist: MID, visualOnly: true },
  clutter_b: { ...CONCRETE, ...SCATTER, maxDist: MID, visualOnly: true },
  slab_shard: { ...CONCRETE, ...SCATTER },
  rebar: METAL,
  plank_a: { ...WOOD, ...SCATTER, maxDist: MID },
  plank_b: { ...WOOD, ...SCATTER, maxDist: MID },
  litter: { ...WOOD, ...SCATTER, maxDist: NEAR, visualOnly: true },
  can: { ...METAL, ...SCATTER, maxDist: NEAR },
  bottle: { key: 'glass', ...SCATTER, maxDist: NEAR },
  glass_shards: { key: 'glass', ...SCATTER, maxDist: NEAR },
  /** Contact fillet dropped under grounded props with a skirt; a pixel wide past its range. */
  dust_skirt: { key: 'dust_skirt', ...SCATTER, maxDist: NEAR, visualOnly: true },
  /** Impact scar; callers scale its 3.2 cm radius by 0.5-1.5. */
  pock: { key: 'concrete_dark', ...SCATTER, maxDist: MID, visualOnly: true },

  // vegetation
  palm_trunk: { ...WOOD, skirt: 0.57 },
  palm_frond: LEAF,
  shrub: LEAF,
  weeds: { ...LEAF, maxDist: NEAR },
  planter: { ...CONCRETE, skirt: 0.33 },

  // Training Grounds
  training_tote: METAL,
  training_reel: WOOD,
  training_flag_stand: METAL,
  training_yard_flag: FLAG,
  training_bay_flag: FLAG,
  training_cone: RUBBER,
  training_counter: WOOD,
  training_bench: WOOD,
  training_target_face: { surface: 'plaster', ballisticSurface: 'wood' },
  training_target_backing: METAL,
  training_post: METAL,
  training_foot: CONCRETE,
};

/** Register every prop prototype. Called once, before the level is built. */
export function registerProps(A: Assembler): void {
  const meshes = loadPropMeshes();
  for (const [id, { key = 'prop', ...spec }] of Object.entries(PROPS)) {
    const geo = meshes.get(id);
    if (!geo) throw new Error(`[props] tools/blender/world_props has no "${id}"`);
    A.proto(id, { geo, key, ...spec });
  }
}
