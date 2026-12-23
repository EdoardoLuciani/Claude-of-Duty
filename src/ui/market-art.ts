import type { MarketSystem } from '../market/index.ts';
import type { WeaponId } from '../weapons/defs.ts';
import type { SupplyModelId } from '../weapons/index.ts';

export type MarketItemId = ReturnType<MarketSystem['getHudState']>['items'][number]['id'];
type ArtId = Exclude<MarketItemId, WeaponId | SupplyModelId>;

/** Bundled illustrations for the items without a 3D model. */
export const MARKET_ART: Record<ArtId, { src: string; alt: string }> = {
  armour: {
    src: 'images/market/armour.webp',
    alt: 'Painted standalone graphite ceramic armour insert with clipped shoulder corners.',
  },
  carpet: {
    src: 'images/market/carpet.webp',
    alt: 'Painted line of bomb explosions along an empty industrial avenue, with a twin-propeller bomber overhead.',
  },
};

export function hasArt(id: MarketItemId): id is ArtId {
  return id in MARKET_ART;
}
