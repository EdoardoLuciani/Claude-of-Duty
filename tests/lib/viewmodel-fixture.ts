import type { Viewmodel } from '../../src/weapons/viewmodel.ts';
import { fixture } from './fixture.ts';

/** Empty hands: no clip playing, and held props that do nothing. */
export function idleViewmodel(): Viewmodel {
  const held = { hold(): void {}, end(): void {} };
  return fixture<Viewmodel>({
    clipName: null,
    adsT: 0,
    active: null,
    play: (): number => 0,
    stopClip(): void {},
    heldGrenade: fixture<Viewmodel['heldGrenade']>(held),
    heldRadio: fixture<Viewmodel['heldRadio']>(held),
  });
}
