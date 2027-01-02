import type { Material, Texture } from 'three';

/** Blood that spreads over one first-person material; gameplay moves `amount` from 0 to 1. */
export interface Stain {
  kind: 'sleeve' | 'cotton' | 'wound';
  amount: number;
  /** A sleeve's pattern, and the texture layer of its cloth. */
  map?: Texture;
  layer?: number;
}

export const stains = new WeakMap<Material, Stain>();
