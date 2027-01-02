import type { Material, Texture } from 'three';

/** Blood that spreads over one first-person material; gameplay moves `amount` from 0 to 1. */
export interface Stain {
  kind: 'arms' | 'cotton' | 'wound';
  amount: number;
  /** The pattern on the sleeves. */
  map?: Texture;
}

export const stains = new WeakMap<Material, Stain>();
