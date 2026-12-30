import type { MarketItemId } from '../market/index.ts';
import type { WeaponId } from '../weapons/defs.ts';
import type { SupplyModelId } from '../weapons/index.ts';

type ArtId = Exclude<MarketItemId, WeaponId | SupplyModelId>;

/** Bundled illustrations for the items without a 3D model. */
export const MARKET_ART: Record<ArtId, { src: string; alt: string }> = {
  armour: {
    src: 'images/market/armour.webp',
    alt: 'Painted standalone graphite ceramic armour insert with clipped shoulder corners.',
  },
};
