import type { Material, Texture } from 'three';

/** Blood that spreads over one first-person material; gameplay moves `amount` from 0 to 1. */
export interface Stain {
  kind: 'arms' | 'cotton' | 'wound';
  amount: number;
  /** The pattern on the sleeves. */
  map?: Texture;
}

/** When blood reaches cloth that never touches the wound; the shader scales colours by this. */
export const DRY = 9;

export const stains = new WeakMap<Material, Stain>();
